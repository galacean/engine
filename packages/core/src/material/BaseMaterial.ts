import { Engine } from "../Engine";
import { BlendFactor, CullMode, Shader, ShaderProperty } from "../shader";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { ShaderMacro } from "../shader/ShaderMacro";
import { BlendMode } from "./enums/BlendMode";
import { RenderFace } from "./enums/RenderFace";
import { Material } from "./Material";

export class BaseMaterial extends Material {
  /** @internal */
  static _shadowCasterRenderQueueProp = ShaderProperty.getByName("material_ShadowCasterRenderQueue");

  protected static _baseTextureMacro: ShaderMacro = ShaderMacro.getByName("MATERIAL_HAS_BASETEXTURE");
  protected static _normalTextureMacro: ShaderMacro = ShaderMacro.getByName("MATERIAL_HAS_NORMALTEXTURE");
  protected static _emissiveTextureMacro: ShaderMacro = ShaderMacro.getByName("MATERIAL_HAS_EMISSIVETEXTURE");
  protected static _transparentMacro: ShaderMacro = ShaderMacro.getByName("MATERIAL_IS_TRANSPARENT");

  protected static _baseColorProp: ShaderProperty = ShaderProperty.getByName("material_BaseColor");
  protected static _baseTextureProp: ShaderProperty = ShaderProperty.getByName("material_BaseTexture");
  protected static _tilingOffsetProp: ShaderProperty = ShaderProperty.getByName("material_TilingOffset");
  protected static _normalTextureProp: ShaderProperty = ShaderProperty.getByName("material_NormalTexture");
  protected static _normalIntensityProp: ShaderProperty = ShaderProperty.getByName("material_NormalIntensity");
  protected static _emissiveColorProp: ShaderProperty = ShaderProperty.getByName("material_EmissiveColor");
  protected static _emissiveTextureProp: ShaderProperty = ShaderProperty.getByName("material_EmissiveTexture");

  protected static _alphaCutoffProp: ShaderProperty = ShaderProperty.getByName("material_AlphaCutoff");
  private static _alphaCutoffMacro: ShaderMacro = ShaderMacro.getByName("MATERIAL_IS_ALPHA_CUTOFF");

  private static _blendEnabledProp: ShaderProperty = ShaderProperty.getByName("blendEnabled");
  private static _depthWriteEnabledProp: ShaderProperty = ShaderProperty.getByName("depthWriteEnabled");
  private static _renderQueueTypeProp: ShaderProperty = ShaderProperty.getByName("renderQueueType");
  private static _sourceColorBlendFactorProp: ShaderProperty = ShaderProperty.getByName("sourceColorBlendFactor");
  private static _destinationColorBlendFactorProp: ShaderProperty =
    ShaderProperty.getByName("destinationColorBlendFactor");
  private static _sourceAlphaBlendFactorProp: ShaderProperty = ShaderProperty.getByName("sourceAlphaBlendFactor");
  private static _destinationAlphaBlendFactorProp: ShaderProperty =
    ShaderProperty.getByName("destinationAlphaBlendFactor");
  private static _rasterStateCullModeProp: ShaderProperty = ShaderProperty.getByName("rasterStateCullMode");

  private _renderFace: RenderFace = RenderFace.Front;
  protected _isTransparent: boolean = false;
  private _blendMode: BlendMode = BlendMode.Normal;

  /**
   * Whether alpha blending is enabled.
   */
  get isTransparent(): boolean {
    return this._isTransparent;
  }

  set isTransparent(value: boolean) {
    this.setIsTransparent(value);
  }

  /**
   * Blend mode of first shader pass render state.
   * @remarks Only take effect when `isTransparent` is `true`.
   */
  get blendMode(): BlendMode {
    return this._blendMode;
  }

  set blendMode(value: BlendMode) {
    if (value !== this._blendMode) {
      this.setBlendMode(value);
      this._blendMode = value;
    }
  }

  /**
   * Alpha cutoff value.
   * @remarks
   * Fragments with alpha channel lower than cutoff value will be discarded.
   * `0` means no fragment will be discarded.
   */
  get alphaCutoff(): number {
    return this.shaderData.getFloat(BaseMaterial._alphaCutoffProp);
  }

  set alphaCutoff(value: number) {
    this._setAlphaCutoff(value);
  }

  /**
   * Face for render of first shader pass render state.
   */
  get renderFace(): RenderFace {
    return this._renderFace;
  }

  set renderFace(value: RenderFace) {
    if (value !== this._renderFace) {
      this.setRenderFace(value);
      this._renderFace = value;
    }
  }

  /**
   * Create a BaseMaterial instance.
   * @param engine - Engine to which the material belongs
   * @param shader - Shader used by the material
   */
  constructor(engine: Engine, shader: Shader) {
    super(engine, shader);

    this.shaderData.setFloat(BaseMaterial._alphaCutoffProp, 0);
    this._seIsTransparent(false);
    this.setRenderFace(RenderFace.Front);
    this.setBlendMode(BlendMode.Normal);
  }

  /**
   * Set whether alpha blending is enabled.
   * @param isTransparent - Whether to enable alpha blending
   */
  setIsTransparent(isTransparent: boolean): void {
    if (isTransparent !== this._isTransparent) {
      this._seIsTransparent(isTransparent);
    }
  }

  /**
   * Set the blend mode of shader pass render state.
   * @param blendMode - Blend mode
   */
  setBlendMode(blendMode: BlendMode): void {
    const { shaderData } = this;

    switch (blendMode) {
      case BlendMode.Normal:
        shaderData.setInt(BaseMaterial._sourceColorBlendFactorProp, BlendFactor.SourceAlpha);
        shaderData.setInt(BaseMaterial._destinationColorBlendFactorProp, BlendFactor.OneMinusSourceAlpha);
        shaderData.setInt(BaseMaterial._sourceAlphaBlendFactorProp, BlendFactor.One);
        shaderData.setInt(BaseMaterial._destinationAlphaBlendFactorProp, BlendFactor.OneMinusSourceAlpha);
        break;
      case BlendMode.Additive:
        shaderData.setInt(BaseMaterial._sourceColorBlendFactorProp, BlendFactor.SourceAlpha);
        shaderData.setInt(BaseMaterial._destinationColorBlendFactorProp, BlendFactor.One);
        shaderData.setInt(BaseMaterial._sourceAlphaBlendFactorProp, BlendFactor.Zero);
        shaderData.setInt(BaseMaterial._destinationAlphaBlendFactorProp, BlendFactor.One);
        break;
    }
  }

  /**
   * Set the render face of shader pass render state.
   * @param renderFace - Render face
   */
  setRenderFace(renderFace: RenderFace): void {
    const { shaderData } = this;

    switch (renderFace) {
      case RenderFace.Front:
        shaderData.setInt(BaseMaterial._rasterStateCullModeProp, CullMode.Back);
        break;
      case RenderFace.Back:
        shaderData.setInt(BaseMaterial._rasterStateCullModeProp, CullMode.Front);
        break;
      case RenderFace.Double:
        shaderData.setInt(BaseMaterial._rasterStateCullModeProp, CullMode.Off);
        break;
    }
  }

  /**
   * Clone and return the instance.
   */
  override clone(): BaseMaterial {
    const dest = new BaseMaterial(this._engine, this.shader);
    this._cloneToAndModifyName(dest);
    return dest;
  }

  /**
   * Clone to the target material.
   * @param target - target material
   */
  override cloneTo(target: BaseMaterial): void {
    super.cloneTo(target);
    target._renderFace = this._renderFace;
    target._isTransparent = this._isTransparent;
    target._blendMode = this._blendMode;
  }

  protected _seIsTransparent(value: boolean): void {
    this._isTransparent = value;
    const { shaderData } = this;
    shaderData.setInt(BaseMaterial._blendEnabledProp, value ? 1 : 0);
    shaderData.setInt(BaseMaterial._depthWriteEnabledProp, value ? 0 : 1);
    if (value) {
      shaderData.enableMacro(BaseMaterial._transparentMacro);
    } else {
      shaderData.disableMacro(BaseMaterial._transparentMacro);
    }
    this._updateRenderQueues();
  }

  protected _setAlphaCutoff(value: number): void {
    const { shaderData } = this;
    const previous = shaderData.getFloat(BaseMaterial._alphaCutoffProp);
    if (previous === value) return;
    shaderData.setFloat(BaseMaterial._alphaCutoffProp, value);
    if (!!previous !== !!value) {
      if (value) {
        shaderData.enableMacro(BaseMaterial._alphaCutoffMacro);
      } else {
        shaderData.disableMacro(BaseMaterial._alphaCutoffMacro);
      }
      this._updateRenderQueues();
    }
  }

  /**
   * @internal
   */
  protected _shouldUseTransparentQueue(): boolean {
    // The BaseMaterial constructor calls this before subclass fields are initialized, so overrides must not read them.
    return this._isTransparent;
  }

  /**
   * @internal
   */
  protected _updateRenderQueues(): void {
    const { shaderData } = this;
    const baseQueue = shaderData.getFloat(BaseMaterial._alphaCutoffProp)
      ? RenderQueueType.AlphaTest
      : RenderQueueType.Opaque;
    const renderQueue = this._shouldUseTransparentQueue() ? RenderQueueType.Transparent : baseQueue;
    // Alpha-blended surfaces cast dithered shadows in the alpha-test queue.
    const shadowQueue = this._isTransparent ? RenderQueueType.AlphaTest : baseQueue;
    shaderData.setInt(BaseMaterial._renderQueueTypeProp, renderQueue);
    shaderData.setFloat(BaseMaterial._shadowCasterRenderQueueProp, shadowQueue);
  }
}
