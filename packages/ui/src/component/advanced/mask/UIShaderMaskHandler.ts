import { ShaderData, ShaderDataGroup, ShaderMacro, Vector4 } from "@galacean/engine";
import type { Engine, MaskDrawState, RenderElement } from "@galacean/engine";

type RenderContext = Engine["_renderContext"];

export class UIShaderMaskHandler {
  private static readonly _instances = new WeakMap<Engine, UIShaderMaskHandler>();
  private static readonly _macro = ShaderMacro.getByName("RENDERER_UI_MASK");
  private static readonly _fragCoord = new Vector4();

  static get(engine: Engine): UIShaderMaskHandler {
    let mask = this._instances.get(engine);
    if (!mask) this._instances.set(engine, (mask = new UIShaderMaskHandler()));
    return mask;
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
