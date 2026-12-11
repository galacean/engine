import {
  ColorWriteMask,
  CompareFunction,
  CullMode,
  Engine,
  Logger,
  Material,
  Matrix,
  RenderStateElementKey as Key,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderMacroCollection,
  StencilOperation,
  Vector4
} from "@galacean/engine";
import type { MaskDrawState, MaskHandler, ModelMesh, RenderElement, RenderStateElementMap } from "@galacean/engine";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskPassPlan, type UIMaskDraw } from "./UIMaskPassPlan";
import { UIMaskExtendedShaderData } from "./UIMaskExtendedShader";

type RenderContext = Engine["_renderContext"];

const baseWriteStates: RenderStateElementMap = {
  [Key.StencilStateEnabled]: true,
  [Key.StencilStateMask]: 0xff,
  [Key.StencilStateCompareFunctionFront]: CompareFunction.Always,
  [Key.StencilStateCompareFunctionBack]: CompareFunction.Always,
  [Key.StencilStateFailOperationFront]: StencilOperation.Keep,
  [Key.StencilStateFailOperationBack]: StencilOperation.Keep,
  [Key.StencilStateZFailOperationFront]: StencilOperation.Keep,
  [Key.StencilStateZFailOperationBack]: StencilOperation.Keep,
  [Key.StencilStatePassOperationFront]: StencilOperation.Replace,
  [Key.StencilStatePassOperationBack]: StencilOperation.Replace,
  [Key.BlendStateColorWriteMask0]: ColorWriteMask.None,
  [Key.DepthStateEnabled]: false,
  [Key.RasterStateCullMode]: CullMode.Off
};

/** @internal Prepares both rendering paths for UI masks. */
export class UIMaskHandler implements MaskHandler {
  private static readonly _shaderMacro = ShaderMacro.getByName("RENDERER_UI_MASK");
  private static readonly _extendedMacro = ShaderMacro.getByName("RENDERER_UI_MASK_EXTENDED");
  private static readonly _overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
  private static readonly _fragCoord = new Vector4();

  private static readonly _spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
  private static readonly _readStates = new Map<number, RenderStateElementMap>();
  private static readonly _writeStates = new Map<number, RenderStateElementMap>();

  private static _getFragCoord(context: RenderContext, overlay: boolean, out: Vector4): Vector4 {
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

  private static _getReadStates(bits: number): RenderStateElementMap {
    let states = this._readStates.get(bits);
    if (!states) {
      states = {
        [Key.StencilStateEnabled]: true,
        [Key.StencilStateWriteMask]: 0,
        [Key.StencilStateMask]: bits,
        [Key.StencilStateReferenceValue]: bits,
        [Key.StencilStateCompareFunctionFront]: CompareFunction.Equal,
        [Key.StencilStateCompareFunctionBack]: CompareFunction.Equal
      };
      this._readStates.set(bits, states);
    }
    return states;
  }

  private static _getWriteStates(bits: number, reference: number): RenderStateElementMap {
    const key = (bits << 8) | reference;
    let states = this._writeStates.get(key);
    if (!states) {
      states = {
        ...baseWriteStates,
        [Key.StencilStateWriteMask]: bits,
        [Key.StencilStateReferenceValue]: reference
      };
      this._writeStates.set(key, states);
    }
    return states;
  }

  private readonly _shaderState: MaskDrawState = {};
  private _combinedElementData?: ShaderData;
  private _combinedClip?: ShaderData;
  private readonly _elementKeys: string[] = [];
  private _extended?: UIMaskExtendedShaderData;

  private _quad?: ModelMesh;
  private readonly _stencilState: MaskDrawState = {};
  private readonly _uiMasks: ResolvedUIMask[] = [];
  private _activeUIBits = 0;
  private _warnedAttachment = false;
  private _stencilDraw?: {
    material: Material;
    shaderData: ShaderData;
    compileMacros: ShaderMacroCollection;
    maskMVP: Matrix;
    overlayVP: Matrix;
  };

  constructor(private readonly _engine: Engine) {}

  get quad(): ModelMesh {
    return (this._quad ??= this._engine._basicResources._createBlitMesh(
      this._engine,
      new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0])
    ));
  }

  /** Read the plan captured at canvas submission before the manager grants stencil ownership. */
  prepare(
    context: RenderContext,
    element: RenderElement,
    passIndex: number,
    availableStencilBits: number
  ): MaskDrawState | false | undefined {
    const mask = element._mask as UIMaskDraw | undefined;
    if (!mask) return;
    const mode = mask.passPlans?.[passIndex] ?? mask.forwardPlan;
    switch (mode) {
      case UIMaskPassPlan.Shader:
        return this._prepareShader(context, mask.clip.shaderData!, element.shaderData, UIMaskHandler._shaderMacro);
      case UIMaskPassPlan.PreferStencil: {
        if (!context.hasStencil) {
          if (!this._warnedAttachment) {
            Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
            this._warnedAttachment = true;
          }
          return false;
        }
        // Assign bits in a stable order so sibling draws can retain their shared ancestors.
        let available = availableStencilBits;
        let bits = 0;
        for (let i = 0; i < mask.clip.planes.length; i++) {
          if (!available) {
            const overlay = context.camera._globalShaderMacro.isEnable(UIMaskHandler._overlayMacro);
            const extended = (this._extended ??= new UIMaskExtendedShaderData());
            const data = extended.prepare(mask.clip, overlay ? null : context.virtualCamera.viewProjectionMatrix);
            return this._prepareShader(context, data, element.shaderData, UIMaskHandler._extendedMacro);
          }
          const bit = available & -available;
          bits |= bit;
          available ^= bit;
        }
        this._stencilState.stencilBits = bits;
        this._stencilState.renderStates = UIMaskHandler._getReadStates(bits);
        return this._stencilState;
      }
      case UIMaskPassPlan.Skip:
        return false;
    }
  }

  private _prepareShader(
    context: RenderContext,
    clip: ShaderData,
    elementData: ShaderData | undefined,
    macro: ShaderMacro
  ): MaskDrawState {
    const state = this._shaderState;
    const overlay = context.camera._globalShaderMacro.isEnable(UIMaskHandler._overlayMacro);
    clip.setVector4(
      "renderElement_UIFragCoordToNDC",
      UIMaskHandler._getFragCoord(context, overlay, UIMaskHandler._fragCoord)
    );
    state.shaderMacro = macro;
    state.shaderData = elementData ? this._combineElementShaderData(clip, elementData) : clip;
    return state;
  }

  /** Only this draw borrows the clip and element values. Neither source ShaderData is modified. */
  private _combineElementShaderData(clip: ShaderData, element: ShaderData): ShaderData {
    const combined = (this._combinedElementData ??= new ShaderData(ShaderDataGroup.RenderElement));
    const values = combined._propertyValueMap;
    const elementValues = element._propertyValueMap;
    const clipValues = clip._propertyValueMap;
    // Compact clip values are stable throughout submission. Extended uniforms are repacked per draw.
    if (clip !== this._combinedClip || clip === this._extended) {
      for (const key in values) {
        if (!(key in clipValues) && elementValues[key] == null) delete values[key];
      }
      Object.assign(values, clipValues);
      this._combinedClip = clip;
    } else {
      for (const key of this._elementKeys) {
        if (elementValues[key] == null) {
          if (key in clipValues) values[key] = clipValues[key];
          else delete values[key];
        }
      }
    }
    const keys = this._elementKeys;
    keys.length = 0;
    for (const key in elementValues) {
      const value = elementValues[key];
      if (value != null) {
        if (values[key] !== value) values[key] = value;
        keys.push(key);
      }
    }
    return combined;
  }

  endView(): void {
    this._shaderState.shaderData = undefined;
    this._combinedClip = undefined;
    this._elementKeys.length = 0;
    this._extended?.clearTextures();
    if (this._combinedElementData) {
      const values = this._combinedElementData._propertyValueMap;
      for (const key in values) delete values[key];
    }
  }

  /** A set bit means the sample passes that ancestor. Retain a prefix only while its planes and physical bits match. */
  drawStencil(context: RenderContext, _stage: string, element: RenderElement, bits: number): void {
    const planes = (element._mask as UIMaskDraw).clip.planes;
    const previous = this._uiMasks;
    const count = planes.length;
    let currentBits = bits;
    let previousBits = this._activeUIBits;
    let common = 0;
    while (common < previous.length && common < count && previous[common] === planes[common]) {
      const bit = currentBits & -currentBits;
      if (bit !== (previousBits & -previousBits)) break;
      currentBits ^= bit;
      previousBits ^= bit;
      common++;
    }
    const suffix = currentBits | previousBits;
    if (suffix) {
      let outsideBits = 0;
      let remaining = currentBits;
      for (let i = common; i < count; i++) {
        const bit = remaining & -remaining;
        if (planes[i].outside) outsideBits |= bit;
        remaining ^= bit;
      }
      this._drawUIBits(context, suffix, outsideBits);
    }
    for (let i = common; i < count; i++) {
      const plane = (previous[i] = planes[i]);
      const bit = currentBits & -currentBits;
      this._drawUIBits(context, bit, plane.outside ? 0 : bit, plane);
      currentBits ^= bit;
    }
    previous.length = count;
    this._activeUIBits = bits;
  }

  resetStencil(): void {
    this._uiMasks.length = 0;
    this._activeUIBits = 0;
  }

  clearStencil(context: RenderContext): void {
    if (!this._activeUIBits) return;
    this._drawUIBits(context, this._activeUIBits, 0);
    this.resetStencil();
  }

  destroy(): void {
    this.resetStencil();
    this.endView();
    this._stencilDraw?.material.destroy(true);
    if (this._quad) {
      const vertexBuffer = this._quad.vertexBufferBindings[0]!.buffer;
      this._quad.destroy(true);
      vertexBuffer.destroy(true);
    }
  }

  // 【Mask】 step 10d · 有平面时画遮罩形状（Sprite 按 alpha 阈值裁剪），初始化/清理时画全屏三角形。
  /** Draw either the mask's effective quad or a fullscreen triangle initializing the suffix bits. */
  private _drawUIBits(context: RenderContext, bits: number, reference: number, plane?: ResolvedUIMask): void {
    const engine = context.camera.engine;
    let stencilDraw = this._stencilDraw;
    if (!stencilDraw) {
      const material = new Material(engine, Engine._builtinShaders.uiMaskStencil);
      material.isGCIgnored = true;
      this._stencilDraw = stencilDraw = {
        material,
        shaderData: new ShaderData(ShaderDataGroup.RenderElement),
        compileMacros: new ShaderMacroCollection(),
        maskMVP: new Matrix(),
        overlayVP: new Matrix()
      };
    }
    const { material, shaderData: data, compileMacros: macros, maskMVP } = stencilDraw;
    const pass = material.shader.subShaders[0].passes[plane ? 0 : 1];
    ShaderMacroCollection.unionCollection(material.shaderData._macroCollection, engine._macroCollection, macros);
    const isSprite = plane?.shape === UIMaskShape.Sprite;
    if (plane) {
      let vp = context.viewProjectionMatrix;
      if (context.camera._globalShaderMacro.isEnable(UIMaskHandler._overlayMacro)) {
        // Overlay planes are already relative to the lower-left corner of their canvas.
        vp = stencilDraw.overlayVP;
        vp.copyFrom(context.projectionMatrix);
        vp.elements[12] = vp.elements[13] = -1;
      }
      Matrix.multiply(vp, plane.world, maskMVP);
      data.setMatrix("renderElement_MaskMVP", maskMVP);
      if (isSprite) {
        const sprite = plane.sprite!;
        macros.enable(UIMaskHandler._spriteMacro);
        data.setVector4("renderElement_MaskUV", sprite.uv);
        data.setVector4("renderElement_MaskSampling", sprite.sampling);
        data.setTexture("renderElement_MaskTexture", sprite.texture);
      }
    }
    const program = pass._getShaderProgram(engine, macros);
    if (program.isValid) {
      program.bind();
      program.regroupUniformBlocks();
      program.uploadAll(program.renderElementUniformBlock, data);
      program.uploadMultiGroupUniforms(undefined, undefined, undefined, material.shaderData, data);
      pass._renderState._applyStates(
        engine,
        false,
        pass._renderStateDataMap,
        material.shaderData,
        UIMaskHandler._getWriteStates(bits, reference),
        data
      );
      const mesh = plane ? this.quad : engine._basicResources.blitMesh;
      engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
    }
    if (isSprite) data.setTexture("renderElement_MaskTexture", null);
  }
}
