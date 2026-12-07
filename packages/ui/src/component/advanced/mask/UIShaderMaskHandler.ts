import { Matrix, ShaderData, ShaderDataGroup, ShaderMacro, Vector4 } from "@galacean/engine";
import type { Engine, MaskDrawState, RenderElement } from "@galacean/engine";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { ResolvedUIMask } from "./ResolvedUIMask";
import type { UIMaskRenderData } from "./UIMaskClipMode";

type RenderContext = Engine["_renderContext"];

const rectProperties = ["renderElement_UIMaskRect0", "renderElement_UIMaskRect1", "renderElement_UIMaskRect2"];

const enum FoldResult {
  No,
  Folded,
  Empty
}

/** A shader slot maps the screen sample to the unit square of an effective mask rectangle. */
class RectSlot {
  readonly inverse = new Matrix();
  foldable = false;
  outside = false;

  /** Intersect in this slot's axes only if both projected rectangles have matching edge directions. */
  fold(plane: ResolvedUIMask): FoldResult {
    if (!this.foldable || !plane.rectangular || plane.outside) return FoldResult.No;
    const m = this.inverse.elements;
    const q = plane.projected.elements;
    // plane.rectangular guarantees q[3] === 0 and q[7] === 0, so all projected corners share w = q[15].
    const invW = 1 / (m[10] * q[15]);
    const x = (m[0] * q[12] + m[4] * q[13] + m[8] * q[15]) * invW;
    const y = (m[1] * q[12] + m[5] * q[13] + m[9] * q[15]) * invW;
    const dx = (m[0] * q[0] + m[4] * q[1]) * invW;
    const dy = (m[1] * q[0] + m[5] * q[1]) * invW;
    const ex = (m[0] * q[4] + m[4] * q[5]) * invW;
    const ey = (m[1] * q[4] + m[5] * q[5]) * invW;
    // Compare residuals relative to each coordinate's scale (the two slot axes can differ in length).
    if (
      !(Math.abs(dx) <= 1e-7 * Math.abs(ex) && Math.abs(ey) <= 1e-7 * Math.abs(dy)) &&
      !(Math.abs(ex) <= 1e-7 * Math.abs(dx) && Math.abs(dy) <= 1e-7 * Math.abs(ey))
    )
      return FoldResult.No;
    const left = Math.max(0, x + Math.min(dx, 0) + Math.min(ex, 0));
    const right = Math.min(1, x + Math.max(dx, 0) + Math.max(ex, 0));
    const bottom = Math.max(0, y + Math.min(dy, 0) + Math.min(ey, 0));
    const top = Math.min(1, y + Math.max(dy, 0) + Math.max(ey, 0));
    if (left >= right || bottom >= top) return FoldResult.Empty;
    for (let i = 0; i < 12; i += 4) {
      m[i] = (m[i] - left * m[i + 2]) / (right - left);
      m[i + 1] = (m[i + 1] - bottom * m[i + 2]) / (top - bottom);
    }
    return FoldResult.Folded;
  }
}

/** Per-chain reusable Shader uniform storage owned by UIShaderMaskHandler. */
export class UIShaderMaskCache {
  readonly shaderData = new ShaderData(ShaderDataGroup.RenderElement);
  readonly rectInverses: Matrix[] = [];
  spriteInverse?: Matrix;
  readonly directions = new Vector4();
  uploadedRectCount = 0;
}

export class UIShaderMaskHandler {
  private static readonly _instances = new WeakMap<Engine, UIShaderMaskHandler>();
  private static readonly _macro = ShaderMacro.getByName("RENDERER_UI_MASK");
  private static readonly _overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
  private static readonly _fragCoord = new Vector4();
  private static readonly _scratchSlots = Array.from({ length: 8 }, () => new RectSlot());

  static get(engine: Engine): UIShaderMaskHandler {
    let mask = this._instances.get(engine);
    if (!mask) this._instances.set(engine, (mask = new UIShaderMaskHandler()));
    return mask;
  }

  private static _clearRenderData(renderData: UIMaskRenderData): void {
    renderData.shaderCache?.shaderData.setTexture("renderElement_UIMaskTexture", null);
    renderData.shaderData = null;
  }

  /** Build or update the Shader clip data for `renderData.planes`, clearing on overflow. */
  static updateRenderData(renderData: UIMaskRenderData, bounds: Vector4): void {
    const planes = renderData.planes;
    if (!planes.length || bounds.x > bounds.z || bounds.y > bounds.w) {
      this._clearRenderData(renderData);
      return;
    }

    let sprite: ResolvedUIMask | null = null;
    let rectCount = 0;
    const slots = this._scratchSlots;
    for (let i = 0; i < planes.length; i++) {
      const plane = planes[i];
      switch (plane.shape) {
        case UIMaskShape.Sprite:
          if (sprite) {
            this._clearRenderData(renderData);
            return;
          }
          sprite = plane;
          continue;
        case UIMaskShape.Rect: {
          const canFold = plane.rectangular && !plane.outside;
          let folded = false;
          if (canFold) {
            for (let s = 0; s < rectCount; s++) {
              const result = slots[s].fold(plane);
              if (result === FoldResult.Empty) {
                bounds.set(Infinity, Infinity, -Infinity, -Infinity);
                this._clearRenderData(renderData);
                return;
              }
              if (result === FoldResult.Folded) {
                folded = true;
                break;
              }
            }
          }
          if (!folded) {
            if (rectCount >= 3) {
              this._clearRenderData(renderData);
              return;
            }
            const inverse = plane.getInverse();
            if (!inverse) {
              this._clearRenderData(renderData);
              return;
            }
            const slot = slots[rectCount++];
            slot.inverse.copyFrom(inverse);
            slot.outside = plane.outside;
            slot.foldable = canFold;
          }
          break;
        }
        default: {
          const unreachable: never = plane.shape;
          void unreachable;
          this._clearRenderData(renderData);
          return;
        }
      }
    }

    const spriteInverse = sprite ? sprite.getInverse() : null;
    if (sprite && !spriteInverse) {
      this._clearRenderData(renderData);
      return;
    }

    const cache = (renderData.shaderCache ??= new UIShaderMaskCache());
    const data = (renderData.shaderData = cache.shaderData);
    const direction = (index: number) => (index < rectCount ? (slots[index].outside ? -1 : 1) : 0);
    cache.directions.set(direction(0), direction(1), direction(2), sprite ? (sprite.outside ? -1 : 1) : 0);
    for (let i = 0; i < rectCount; i++) {
      const rectInverse = (cache.rectInverses[i] ??= new Matrix());
      rectInverse.copyFrom(slots[i].inverse);
      data.setMatrix(rectProperties[i], rectInverse);
    }
    for (let i = rectCount; i < cache.uploadedRectCount; i++) {
      data.setMatrix(rectProperties[i], null!);
    }
    cache.uploadedRectCount = rectCount;
    if (sprite) {
      const spriteData = sprite.sprite!;
      const inv = (cache.spriteInverse ??= new Matrix());
      inv.copyFrom(spriteInverse!);
      data.setMatrix("renderElement_UIMaskSprite", inv);
      data.setVector4("renderElement_UIMaskUV", spriteData.uv);
      data.setVector4("renderElement_UIMaskSampling", spriteData.sampling);
    }
    data.setTexture("renderElement_UIMaskTexture", sprite?.sprite?.texture ?? null);
    data.setVector4("renderElement_UIMaskDirections", cache.directions);
  }

  static getFragCoord(context: RenderContext, overlay: boolean, out: Vector4): Vector4 {
    const vp = context.pixelViewport;
    if (overlay) {
      const { canvas } = context.camera.engine;
      return out.set(canvas.width / vp.z, canvas.height / vp.w, 0, 0);
    }
    const sign = context.flipProjection ? -1 : 1;
    const sx = 2 / Math.max(1, vp.z);
    const sy = (2 * sign) / Math.max(1, vp.w);
    return out.set(sx, sy, -1 - vp.x * sx, -sign - vp.y * sy);
  }

  private readonly _state: MaskDrawState = { shaderMacro: UIShaderMaskHandler._macro };
  private _combinedElementData?: ShaderData;
  private _combinedClipData?: ShaderData;
  private readonly _combinedElementKeys: string[] = [];

  prepare(context: RenderContext, element: RenderElement, clip: ShaderData): MaskDrawState {
    const state = this._state;
    const elementData = element.shaderData;
    const overlay = context.camera._globalShaderMacro.isEnable(UIShaderMaskHandler._overlayMacro);
    clip.setVector4(
      "renderElement_UIFragCoordToNDC",
      UIShaderMaskHandler.getFragCoord(context, overlay, UIShaderMaskHandler._fragCoord)
    );
    state.shaderData = elementData ? this.combineElementShaderData(clip, elementData) : clip;
    state.releaseShaderData = this.clear;
    return state;
  }

  /** Reuse the clip values across draws in this view and update only the element properties. */
  combineElementShaderData(clipData: ShaderData, elementData: ShaderData): ShaderData {
    const combined = (this._combinedElementData ??= new ShaderData(ShaderDataGroup.RenderElement));
    const combinedValues = combined._propertyValueMap;
    const clipValues = clipData._propertyValueMap;
    const elementValues = elementData._propertyValueMap;
    const elementKeys = this._combinedElementKeys;
    if (this._combinedClipData !== clipData) {
      this._clearCombinedElementData();
      Object.assign(combinedValues, clipValues);
      this._combinedClipData = clipData;
    } else {
      for (const key of elementKeys) {
        if (elementValues[key] == null) combinedValues[key] = clipValues[key];
      }
      elementKeys.length = 0;
    }
    for (const key in elementValues) {
      const value = elementValues[key];
      if (value != null) {
        if (combinedValues[key] !== value) combinedValues[key] = value;
        elementKeys.push(key);
      }
    }
    return combined;
  }

  readonly clear = (): void => {
    this._state.shaderData = undefined;
    this._clearCombinedElementData();
  };

  private _clearCombinedElementData(): void {
    if (this._combinedElementData) {
      const values = this._combinedElementData._propertyValueMap;
      for (const key in values) delete values[key];
      this._combinedElementKeys.length = 0;
      this._combinedClipData = undefined;
    }
  }
}
