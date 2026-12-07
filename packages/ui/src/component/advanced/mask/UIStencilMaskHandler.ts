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
  StencilOperation
} from "@galacean/engine";
import type { MaskDrawState, ModelMesh, RenderStateElementMap, StencilMask } from "@galacean/engine";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { ResolvedUIMask } from "./ResolvedUIMask";

type RenderContext = Engine["_renderContext"];

export class UIStencilMaskHandler implements StencilMask {
  private static readonly _instances = new WeakMap<Engine, UIStencilMaskHandler>();
  private static readonly _spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
  private static readonly _readStates = new Map<number, RenderStateElementMap>();
  private static readonly _writeStates = new Map<number, RenderStateElementMap>();

  static get(engine: Engine): UIStencilMaskHandler {
    let mask = this._instances.get(engine);
    if (!mask) this._instances.set(engine, (mask = new UIStencilMaskHandler(engine)));
    return mask;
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
      } as RenderStateElementMap;
      this._readStates.set(bits, states);
    }
    return states;
  }

  private static _getWriteStates(bits: number, reference: number): RenderStateElementMap {
    const key = (bits << 8) | reference;
    let states = this._writeStates.get(key);
    if (!states) {
      states = {
        [Key.StencilStateEnabled]: true,
        [Key.StencilStateMask]: 0xff,
        [Key.StencilStateWriteMask]: bits,
        [Key.StencilStateReferenceValue]: reference,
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
      } as RenderStateElementMap;
      this._writeStates.set(key, states);
    }
    return states;
  }

  overlayViewProjection: Matrix | null = null;
  readonly material: Material;
  private _quad?: ModelMesh;

  get quad(): ModelMesh {
    return (this._quad ??= this._engine._basicResources._createBlitMesh(
      this._engine,
      new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0])
    ));
  }

  private readonly _state: MaskDrawState = {};
  private readonly _uiMasks: ResolvedUIMask[] = [];
  private _activeUIBits = 0;
  private readonly _uiData = new ShaderData(ShaderDataGroup.RenderElement);
  private readonly _compileMacros = new ShaderMacroCollection();
  private readonly _maskMVP = new Matrix();
  private _warnedAttachment = false;

  private constructor(private readonly _engine: Engine) {
    this.material = new Material(_engine, Engine._builtinShaders.uiMaskStencil);
    this.material.isGCIgnored = true;
  }

  /** A set bit means the sample passes that ancestor. Retain the common prefix across draws. */
  prepare(context: RenderContext, planes: readonly ResolvedUIMask[]): MaskDrawState | false {
    if (!context.hasStencil) {
      if (!this._warnedAttachment) {
        Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
        this._warnedAttachment = true;
      }
      return false;
    }

    const previous = this._uiMasks;
    const count = planes.length;
    let common = 0;
    while (common < previous.length && common < count && previous[common] === planes[common]) common++;
    const prefix = (1 << common) - 1;
    const bits = (1 << count) - 1;
    let outsideBits = 0;
    for (let i = common; i < count; i++) {
      if (planes[i].outside) outsideBits |= 1 << i;
    }
    const suffix = (this._activeUIBits | bits) & ~prefix;
    if (suffix) this._drawUIBits(context, suffix, outsideBits);
    for (let i = common; i < count; i++) {
      const plane = (previous[i] = planes[i]);
      const bit = 1 << i;
      this._drawUIBits(context, bit, plane.outside ? 0 : bit, plane);
    }
    previous.length = count;
    this._activeUIBits = bits;
    this._state.renderStates = UIStencilMaskHandler._getReadStates(bits);
    return this._state;
  }

  reset(): void {
    this._uiMasks.length = 0;
    this._activeUIBits = 0;
  }

  clear(context: RenderContext): void {
    if (this._activeUIBits) {
      this._drawUIBits(context, this._activeUIBits, 0);
      this.reset();
    }
  }

  /** Draw either the mask's effective quad or a fullscreen triangle initializing the suffix bits. */
  private _drawUIBits(context: RenderContext, bits: number, reference: number, plane?: ResolvedUIMask): void {
    const engine = context.camera.engine;
    const resources = engine._basicResources;
    const material = this.material;
    const pass = material.shader.subShaders[0].passes[plane ? 0 : 1];
    const data = this._uiData;
    const macros = this._compileMacros;
    ShaderMacroCollection.unionCollection(material.shaderData._macroCollection, engine._macroCollection, macros);
    if (plane) {
      Matrix.multiply(this.overlayViewProjection ?? context.viewProjectionMatrix, plane.world, this._maskMVP);
      data.setMatrix("renderElement_MaskMVP", this._maskMVP);
      switch (plane.shape) {
        case UIMaskShape.Rect:
          break;
        case UIMaskShape.Sprite: {
          const sprite = plane.sprite!;
          macros.enable(UIStencilMaskHandler._spriteMacro);
          data.setVector4("renderElement_MaskUV", sprite.uv);
          data.setVector4("renderElement_MaskSampling", sprite.sampling);
          data.setTexture("renderElement_MaskTexture", sprite.texture);
          break;
        }
        default: {
          const unreachable: never = plane.shape;
          return unreachable;
        }
      }
    }
    const program = pass._getShaderProgram(engine, macros);
    if (!program.isValid) {
      if (plane?.shape === UIMaskShape.Sprite) data.setTexture("renderElement_MaskTexture", null);
      return;
    }
    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.renderElementUniformBlock, data);
    program.uploadMultiGroupUniforms(undefined, undefined, undefined, material.shaderData, data);
    pass._renderState._applyStates(
      engine,
      false,
      pass._renderStateDataMap,
      material.shaderData,
      UIStencilMaskHandler._getWriteStates(bits, reference),
      data
    );
    const mesh = plane ? this.quad : resources.blitMesh;
    engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
    if (plane?.shape === UIMaskShape.Sprite) data.setTexture("renderElement_MaskTexture", null);
  }
}
