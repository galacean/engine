import { Matrix, ShaderData, ShaderDataGroup, ShaderMacro, Vector4 } from "@galacean/engine";
import type { Engine, MaskDrawState, RenderElement } from "@galacean/engine";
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
    const p = plane.corners;
    const projectX = (i: number) => (m[0] * p[i].x + m[4] * p[i].y + m[8] * p[i].w) / (m[10] * p[i].w);
    const projectY = (i: number) => (m[1] * p[i].x + m[5] * p[i].y + m[9] * p[i].w) / (m[10] * p[i].w);
    const x = projectX(0),
      y = projectY(0);
    const dx = projectX(1) - x,
      dy = projectY(1) - y,
      ex = projectX(2) - x,
      ey = projectY(2) - y;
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
  readonly rectInverses = [new Matrix(), new Matrix(), new Matrix()];
  readonly spriteInverse = new Matrix();
  readonly directions = new Vector4();
  uploadedRectCount = 0;
}

export class UIShaderMaskHandler {
  private static readonly _instances = new WeakMap<Engine, UIShaderMaskHandler>();
  private static readonly _macro = ShaderMacro.getByName("RENDERER_UI_MASK");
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

  /**
   * Build or update the Shader clip data for `renderData.planes`.
   * Continues checking rotated Inside rectangle intersections even when Shader capacity is exceeded.
   * Returns the plane index that folded empty (for early culling), or -1.
   */
  static updateRenderData(renderData: UIMaskRenderData, bounds: Vector4): number {
    const planes = renderData.planes;
    if (!planes.length || bounds.x > bounds.z || bounds.y > bounds.w) {
      this._clearRenderData(renderData);
      return -1;
    }

    let sprite: ResolvedUIMask | null = null;
    let fitsShader = true;
    let rectCount = 0;
    const slots = this._scratchSlots;
    for (let i = 0; i < planes.length; i++) {
      const plane = planes[i];
      if (plane.texture) {
        if (sprite) fitsShader = false;
        else sprite = plane;
        continue;
      }
      const canFold = plane.rectangular && !plane.outside;
      let folded = false;
      if (canFold) {
        for (let s = 0; s < rectCount; s++) {
          const result = slots[s].fold(plane);
          if (result === FoldResult.Empty) {
            bounds.set(Infinity, Infinity, -Infinity, -Infinity);
            this._clearRenderData(renderData);
            return i;
          }
          if (result === FoldResult.Folded) {
            folded = true;
            break;
          }
        }
      }
      if (!folded) {
        if (rectCount >= 3) fitsShader = false;
        // Skip inverse work when Shader is already exceeded and this plane cannot participate in folding.
        if (!fitsShader && !canFold) continue;
        const inverse = plane.getInverse();
        if (!inverse) {
          fitsShader = false;
          continue;
        }
        const slot = slots[rectCount++];
        slot.inverse.copyFrom(inverse);
        slot.outside = plane.outside;
        slot.foldable = canFold;
      }
    }

    const spriteInverse = fitsShader && sprite ? sprite.getInverse() : null;
    if (!fitsShader || (sprite && !spriteInverse)) {
      this._clearRenderData(renderData);
      return -1;
    }

    const cache = (renderData.shaderCache ??= new UIShaderMaskCache());
    const data = (renderData.shaderData = cache.shaderData);
    const direction = (index: number) => (index < rectCount ? (slots[index].outside ? -1 : 1) : 0);
    cache.directions.set(direction(0), direction(1), direction(2), sprite ? (sprite.outside ? -1 : 1) : 0);
    for (let i = 0; i < rectCount; i++) {
      cache.rectInverses[i].copyFrom(slots[i].inverse);
      data.setMatrix(rectProperties[i], cache.rectInverses[i]);
    }
    for (let i = rectCount; i < cache.uploadedRectCount; i++) {
      data.setMatrix(rectProperties[i], null!);
    }
    cache.uploadedRectCount = rectCount;
    if (sprite) {
      cache.spriteInverse.copyFrom(spriteInverse!);
      data.setMatrix("renderElement_UIMaskSprite", cache.spriteInverse);
      data.setVector4("renderElement_UIMaskUV", sprite.uv);
      data.setVector4("renderElement_UIMaskSampling", sprite.sampling);
    }
    data.setTexture("renderElement_UIMaskTexture", sprite?.texture ?? null);
    data.setVector4("renderElement_UIMaskDirections", cache.directions);
    return -1;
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

  prepare(context: RenderContext, element: RenderElement, clip: ShaderData, overlay: boolean): MaskDrawState {
    const state = this._state;
    const elementData = element.shaderData;
    clip.setVector4(
      "renderElement_UIFragCoordToNDC",
      UIShaderMaskHandler.getFragCoord(context, overlay, UIShaderMaskHandler._fragCoord)
    );
    state.renderStateData = elementData ?? clip;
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
    this._state.shaderData = this._state.renderStateData = undefined;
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
