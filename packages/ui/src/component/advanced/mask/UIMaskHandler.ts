import {
  CameraClearFlags,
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
import type { MaskDrawState, ModelMesh, RenderElement, RenderStateElementMap, ShaderPass } from "@galacean/engine";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskClipMode, type UIMaskDraw, type UIMaskRenderData } from "./UIMaskClipMode";

type RenderContext = Engine["_renderContext"];

const rectProperties = ["renderElement_UIMaskRect0", "renderElement_UIMaskRect1", "renderElement_UIMaskRect2"];

/** Per-chain reusable Shader uniform storage for UI mask clipping. */
export interface UIShaderMaskCache {
  readonly shaderData: ShaderData;
  readonly rectInverses: Matrix[];
  spriteInverse?: Matrix;
  readonly directions: Vector4;
  uploadedRectCount: number;
}

const baseWriteStates: Partial<RenderStateElementMap> = {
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
export class UIMaskHandler {
  private static readonly _instances = new WeakMap<Engine, UIMaskHandler>();
  private static readonly _shaderMacro = ShaderMacro.getByName("RENDERER_UI_MASK");
  private static readonly _overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
  private static readonly _fragCoord = new Vector4();
  private static readonly _unfoldedIndices: number[] = [];

  private static readonly _spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
  private static readonly _readStates = new Map<number, RenderStateElementMap>();
  private static readonly _writeStates = new Map<number, RenderStateElementMap>();

  static get(engine: Engine): UIMaskHandler {
    let mask = this._instances.get(engine);
    if (!mask) this._instances.set(engine, (mask = new UIMaskHandler(engine)));
    return mask;
  }

  private static _clearRenderData(renderData: UIMaskRenderData): void {
    renderData.shaderCache?.shaderData.setTexture("renderElement_UIMaskTexture", null);
    renderData.shaderData = null;
  }

  /** Build or update the Shader clip data for `renderData.planes`, clearing on overflow. */
  // 【Mask】 step 04a · 轴对齐 Inside 矩形直接 AABB 求交折叠成 1 槽；Shader 最多用 3 个矩形 + 1 个 Sprite 槽，超限时清空交 Stencil。
  static updateShaderData(renderData: UIMaskRenderData, bounds: Vector4, vp: Matrix | null): void {
    const planes = renderData.planes;
    if (!planes.length || bounds.x > bounds.z || bounds.y > bounds.w) {
      this._clearRenderData(renderData);
      return;
    }

    let sprite: ResolvedUIMask | null = null;
    let hasFolded = false;
    let foldL = -Infinity,
      foldB = -Infinity,
      foldR = Infinity,
      foldT = Infinity;
    const unfolded = this._unfoldedIndices;
    unfolded.length = 0;

    for (let i = 0; i < planes.length; i++) {
      const plane = planes[i];
      if (plane.shape === UIMaskShape.Sprite) {
        if (sprite) {
          this._clearRenderData(renderData);
          return;
        }
        sprite = plane;
      } else if (plane.axisAligned && !plane.outside) {
        const b = plane.bounds;
        foldL = Math.max(foldL, b.x);
        foldB = Math.max(foldB, b.y);
        foldR = Math.min(foldR, b.z);
        foldT = Math.min(foldT, b.w);
        if (foldL >= foldR || foldB >= foldT) {
          bounds.set(Infinity, Infinity, -Infinity, -Infinity);
          this._clearRenderData(renderData);
          return;
        }
        hasFolded = true;
      } else {
        unfolded.push(i);
      }
    }

    const rectCount = (hasFolded ? 1 : 0) + unfolded.length;
    if (rectCount > 3) {
      this._clearRenderData(renderData);
      return;
    }
    const spriteInverse = sprite ? sprite.getInverse(vp) : null;
    if (sprite && !spriteInverse) {
      this._clearRenderData(renderData);
      return;
    }
    for (let i = 0; i < unfolded.length; i++) {
      if (!planes[unfolded[i]].getInverse(vp)) {
        this._clearRenderData(renderData);
        return;
      }
    }

    const cache = (renderData.shaderCache ??= {
      shaderData: new ShaderData(ShaderDataGroup.RenderElement),
      rectInverses: [],
      directions: new Vector4(),
      uploadedRectCount: 0
    });
    const data = cache.shaderData;
    const dirs = cache.directions.set(0, 0, 0, sprite ? (sprite.outside ? -1 : 1) : 0);
    let slot = 0;
    if (hasFolded) {
      const invW = 1 / (foldR - foldL),
        invH = 1 / (foldT - foldB);
      const m = (cache.rectInverses[slot] ??= new Matrix());
      // prettier-ignore
      m.set(invW, 0, 0, 0, 0, invH, 0, 0, -foldL * invW, -foldB * invH, 1, 0, 0, 0, 0, 0);
      data.setMatrix(rectProperties[slot], m);
      dirs.x = 1;
      slot = 1;
    }
    for (let i = 0; i < unfolded.length; i++) {
      const plane = planes[unfolded[i]];
      const m = (cache.rectInverses[slot] ??= new Matrix());
      m.copyFrom(plane.getInverse(vp)!);
      data.setMatrix(rectProperties[slot], m);
      const dir = plane.outside ? -1 : 1;
      if (slot === 0) dirs.x = dir;
      else if (slot === 1) dirs.y = dir;
      else dirs.z = dir;
      slot++;
    }
    for (let i = slot; i < cache.uploadedRectCount; i++) {
      data.setMatrix(rectProperties[i], null!);
    }
    cache.uploadedRectCount = slot;
    if (sprite) {
      const spriteData = sprite.sprite!;
      const inv = (cache.spriteInverse ??= new Matrix());
      inv.copyFrom(spriteInverse!);
      data.setMatrix("renderElement_UIMaskSprite", inv);
      data.setVector4("renderElement_UIMaskUV", spriteData.uv);
      data.setVector4("renderElement_UIMaskSampling", spriteData.sampling);
    }
    data.setTexture("renderElement_UIMaskTexture", sprite?.sprite?.texture ?? null);
    data.setVector4("renderElement_UIMaskDirections", dirs);
    renderData.shaderData = data;
  }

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
        ...baseWriteStates,
        [Key.StencilStateWriteMask]: bits,
        [Key.StencilStateReferenceValue]: reference
      } as RenderStateElementMap;
      this._writeStates.set(key, states);
    }
    return states;
  }

  private readonly _shaderState: MaskDrawState = { shaderMacro: UIMaskHandler._shaderMacro };
  private _combinedElementData?: ShaderData;
  private _combinedClipData?: ShaderData;
  private readonly _combinedElementKeys: string[] = [];

  overlayViewProjection: Matrix | null = null;
  readonly clearBeforeMaterialStencil = true;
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
  };

  private constructor(private readonly _engine: Engine) {}

  get quad(): ModelMesh {
    return (this._quad ??= this._engine._basicResources._createBlitMesh(
      this._engine,
      new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0])
    ));
  }

  /** Prepare clipping for the pass already selected by RenderQueue. */
  prepare(
    context: RenderContext,
    stage: string,
    element: RenderElement,
    pass: ShaderPass,
    passIndex: number
  ): MaskDrawState | false | undefined {
    const mask = element._mask as UIMaskDraw;
    const mode = mask.passModes ? mask.passModes[passIndex] : mask.forwardMode;
    switch (mode) {
      case UIMaskClipMode.Shader:
        context.camera.scene!._maskManager._prepareMaterialStencil(context, stage, pass, element.material.shaderData);
        return this.prepareShader(context, mask.clip.shaderData!, element.shaderData);
      case UIMaskClipMode.Stencil:
        return this.prepareStencil(context, stage, mask.clip.planes);
      case UIMaskClipMode.Skip:
        return false;
    }
  }

  // 【Mask】 step 10a · Shader 路径按实际视口计算坐标参数，合并/复用单份 ShaderData 并返回 RENDERER_UI_MASK 宏。
  prepareShader(context: RenderContext, clip: ShaderData, elementData?: ShaderData): MaskDrawState {
    const state = this._shaderState;
    const overlay = context.camera._globalShaderMacro.isEnable(UIMaskHandler._overlayMacro);
    clip.setVector4(
      "renderElement_UIFragCoordToNDC",
      UIMaskHandler._getFragCoord(context, overlay, UIMaskHandler._fragCoord)
    );
    state.shaderData = elementData ? this._combineElementShaderData(clip, elementData) : clip;
    state.releaseShaderData = this._clearShaderData;
    return state;
  }

  /** Reuse the clip values across draws in this view and update only the element properties. */
  private _combineElementShaderData(clipData: ShaderData, elementData: ShaderData): ShaderData {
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

  private readonly _clearShaderData = (): void => {
    this._shaderState.shaderData = undefined;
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

  /** A set bit means the sample passes that ancestor. Retain the common prefix across draws. */
  prepareStencil(context: RenderContext, stage: string, planes: readonly ResolvedUIMask[]): MaskDrawState | false {
    if (!context.hasStencil) {
      if (!this._warnedAttachment) {
        Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
        this._warnedAttachment = true;
      }
      return false;
    }
    context.camera.scene!._maskManager._prepareElementStencil(context, stage, this);

    // 【Mask】 step 10c · Stencil 路径在同一模板附件上复用共同祖先的位，只清理并重绘变化的后缀。
    // 【Mask】 Stencil 导读 06 · A 写第一位，B 写第二位。下一笔的外层仍是 A 时可以保留第一位。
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
    // 【Mask】 step 10e · 返回接收者的模板读取状态（对应祖先位全为 1 才通过测试）。
    this._stencilState.renderStates = UIMaskHandler._getReadStates(bits);
    return this._stencilState;
  }

  reset(): void {
    this._uiMasks.length = 0;
    this._activeUIBits = 0;
  }

  clear(context: RenderContext): void {
    if (!this._activeUIBits) return;

    const { stencilAttachment, screenStencil } = context;
    // The main framebuffer can contain stencil values written outside the engine.
    if (stencilAttachment === screenStencil || stencilAttachment._hasStencilWritten) {
      this._drawUIBits(context, this._activeUIBits, 0);
    } else {
      const engine = context.camera.engine;
      engine._hardwareRenderer.clearRenderTarget(engine, CameraClearFlags.Stencil, null);
    }
    this.reset();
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
        maskMVP: new Matrix()
      };
    }
    const { material, shaderData: data, compileMacros: macros, maskMVP } = stencilDraw;
    const pass = material.shader.subShaders[0].passes[plane ? 0 : 1];
    ShaderMacroCollection.unionCollection(material.shaderData._macroCollection, engine._macroCollection, macros);
    const isSprite = plane?.shape === UIMaskShape.Sprite;
    if (plane) {
      Matrix.multiply(this.overlayViewProjection ?? context.viewProjectionMatrix, plane.world, maskMVP);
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
