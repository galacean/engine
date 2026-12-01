import { Color, MathUtil, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { ShaderProperty } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureUtils, TextureWrapMode } from "../texture";
import { BloomDownScaleMode, BloomEffect, LensFlareEffect, TonemappingEffect } from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private static readonly _lensFlareThresholdProp = ShaderProperty.getByName("material_LensFlareThreshold");
  private static readonly _lensFlareWeightsProp = ShaderProperty.getByName("material_LensFlareWeights");
  private static readonly _lensFlareShapeProp = ShaderProperty.getByName("material_LensFlareShape");
  private static readonly _lensFlareHaloProp = ShaderProperty.getByName("material_LensFlareHalo");
  private static readonly _lensFlareStreakStepProp = ShaderProperty.getByName("material_LensFlareStreakStep");
  private static readonly _lensFlareStreakTextureProp = ShaderProperty.getByName("material_LensFlareStreakTexture");

  private _uberMaterial: Material;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];

  private _lensFlareMaterial: Material | null = null;

  constructor(engine: Engine) {
    super(engine);
    this.event = PostProcessPassEvent.AfterUber - 1;

    // Uber Material
    const uberMaterial = new Material(engine, Engine._builtinShaders.uber);
    uberMaterial.isGCIgnored = true;
    this._uberMaterial = uberMaterial;

    // Bloom Material
    const bloomMaterial = new Material(engine, Engine._builtinShaders.bloom);
    bloomMaterial.isGCIgnored = true;
    this._bloomMaterial = bloomMaterial;

    // ShaderData initialization
    const bloomShaderData = bloomMaterial.shaderData;
    const uberShaderData = uberMaterial.shaderData;
    bloomShaderData.setVector4(BloomEffect._bloomParams, new Vector4());
    uberShaderData.setVector4(BloomEffect._bloomTexelSizeProp, new Vector4());
    uberShaderData.setVector4(BloomEffect._bloomIntensityParams, new Vector4());
    uberShaderData.setVector4(BloomEffect._dirtTilingOffsetProp, new Vector4());
    uberShaderData.setColor(BloomEffect._tintProp, new Color());
  }

  /** @inheritdoc */
  override isValid(postProcessManager: PostProcessManager): boolean {
    if (!this.isActive) {
      return false;
    }

    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const flareBlend = postProcessManager.getBlendEffect(LensFlareEffect);
    return bloomBlend?.isValid() || tonemappingBlend?.isValid() || !!flareBlend?.isValid();
  }

  /**
   * @inheritdoc
   */
  onRender(camera: Camera, srcTexture: Texture2D, destTarget: RenderTarget): void {
    const postProcessManager = camera.scene!.postProcessManager;
    const uberShaderData = this._uberMaterial.shaderData;
    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const flareBlend = postProcessManager.getBlendEffect(LensFlareEffect);

    if (bloomBlend?.isValid()) {
      this._setupBloom(bloomBlend, camera, srcTexture);
      uberShaderData.enableMacro(BloomEffect._enableMacro);
    } else {
      uberShaderData.disableMacro(BloomEffect._enableMacro);
      uberShaderData.setTexture(BloomEffect._bloomTextureProp, null);
      this._releaseBloomRenderTargets(0);
    }

    if (tonemappingBlend?.isValid()) {
      uberShaderData.enableMacro("TONEMAPPING_MODE", tonemappingBlend.mode.value.toString());
      uberShaderData.enableMacro(TonemappingEffect._enableMacro);
    } else {
      uberShaderData.disableMacro(TonemappingEffect._enableMacro);
    }

    let flareTarget: RenderTarget | null = null;
    if (flareBlend?.isValid()) {
      flareTarget = this._setupLensFlare(flareBlend, srcTexture);
      uberShaderData.enableMacro(LensFlareEffect._enableMacro);
    }

    const viewport = destTarget === camera.renderTarget ? camera.viewport : undefined;
    Blitter.blitTexture(camera.engine, srcTexture, destTarget, 0, viewport, this._uberMaterial, undefined);
    // Clear transient user texture so _uberMaterial (isGCIgnored) never pins dirtTexture across gc()
    uberShaderData.setTexture(BloomEffect._dirtTextureProp, null);
    if (flareTarget) {
      uberShaderData.disableMacro(LensFlareEffect._enableMacro);
      uberShaderData.setTexture(LensFlareEffect._textureProp, null);
      this.engine._renderTargetPool.freeRenderTarget(flareTarget);
    }
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onDestroy() {
    super._onDestroy();
    this._releaseBloomRenderTargets(0);
    this._uberMaterial.destroy();
    this._bloomMaterial.destroy();
    this._lensFlareMaterial?.destroy();
  }

  private _setupBloom(bloomBlend: BloomEffect, camera: Camera, srcTexture: Texture2D) {
    const engine = camera.engine;
    const bloomMaterial = this._bloomMaterial;
    const bloomShaderData = bloomMaterial.shaderData;
    const uberMaterial = this._uberMaterial;
    const uberShaderData = uberMaterial.shaderData;
    const {
      downScale,
      maxIterations,
      threshold,
      scatter,
      intensity,
      tint,
      highQualityFiltering,
      dirtTexture,
      dirtIntensity
    } = bloomBlend;

    // Update shaderData
    const downRes = downScale.value === BloomDownScaleMode.Half ? 1 : 2;
    const thresholdLinear = threshold.value;
    const thresholdKnee = thresholdLinear * 0.5; // Hardcoded soft knee
    const bloomParams = bloomShaderData.getVector4(BloomEffect._bloomParams);
    const scatterLerp = MathUtil.lerp(0.05, 0.95, scatter.value);
    bloomParams.set(thresholdLinear, thresholdKnee, scatterLerp, downRes);
    const bloomIntensityParams = uberShaderData.getVector4(BloomEffect._bloomIntensityParams);
    bloomIntensityParams.x = intensity.value;
    bloomIntensityParams.y = dirtIntensity.value;
    const tintParam = uberShaderData.getColor(BloomEffect._tintProp);
    tintParam.copyFrom(tint.value);
    if (highQualityFiltering.value) {
      bloomShaderData.enableMacro(BloomEffect._hqMacro);
      uberShaderData.enableMacro(BloomEffect._hqMacro);
    } else {
      bloomShaderData.disableMacro(BloomEffect._hqMacro);
      uberShaderData.disableMacro(BloomEffect._hqMacro);
    }
    uberShaderData.setTexture(BloomEffect._dirtTextureProp, dirtTexture.value);
    if (dirtTexture.value) {
      uberShaderData.enableMacro(BloomEffect._dirtMacro);
    } else {
      uberShaderData.disableMacro(BloomEffect._dirtMacro);
    }

    // Determine the iteration count
    const pixelViewport = camera.pixelViewport;
    const tw = Math.max(1, pixelViewport.width >> downRes);
    const th = Math.max(1, pixelViewport.height >> downRes);
    const maxSize = Math.max(tw, th);
    const iterations = Math.floor(Math.log2(maxSize) - 1);
    const maxMipCount = Math.max(1, Math.round(maxIterations.value) || 6);
    const mipCount = Math.min(Math.max(iterations, 1), maxMipCount);

    // Allocate mip pyramid (single RT per level; upsample blends in-place)
    const isHDR = camera._isInternalFormatHDR();
    // Bloom only composites RGB, so prefer R11G11B10_UFloat even when scene HDR needs alpha
    const bloomColorFormat =
      isHDR && engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
        ? TextureFormat.R11G11B10_UFloat
        : camera._getInternalColorTextureFormat();
    const isSRGB = !isHDR;
    const mipRT = this._mipRT;
    let mipWidth = tw;
    let mipHeight = th;
    for (let i = 0; i < mipCount; i++) {
      mipRT[i] = PipelineUtils.recreateRenderTargetIfNeeded(
        engine,
        mipRT[i],
        mipWidth,
        mipHeight,
        bloomColorFormat,
        null,
        false,
        false,
        isSRGB,
        1,
        TextureWrapMode.Clamp,
        TextureFilterMode.Bilinear
      );
      mipWidth = Math.max(1, mipWidth >> 1);
      mipHeight = Math.max(1, mipHeight >> 1);
    }
    if (mipRT.length > mipCount) {
      this._releaseBloomRenderTargets(mipCount);
    }

    // Prefilter
    Blitter.blitTexture(engine, srcTexture, mipRT[0], undefined, undefined, bloomMaterial, 0);

    // Progressive single-pass 5x5 9-tap downsample pyramid (Castaño 2013)
    for (let i = 1; i < mipCount; i++) {
      Blitter.blitTexture(
        engine,
        <Texture2D>mipRT[i - 1].getColorTexture(0),
        mipRT[i],
        undefined,
        undefined,
        bloomMaterial,
        1
      );
    }

    // Progressive in-place upsample (4-tap 3x3 tent by default, bicubic with HQ filtering)
    for (let i = mipCount - 2; i >= 0; i--) {
      Blitter.blitTexture(
        engine,
        <Texture2D>mipRT[i + 1].getColorTexture(0),
        mipRT[i],
        undefined,
        undefined,
        bloomMaterial,
        2
      );
    }

    // Setup bloom on uber
    if (dirtTexture.value) {
      const dirtTilingOffset = uberShaderData.getVector4(BloomEffect._dirtTilingOffsetProp);
      const dirtRatio = dirtTexture.value.width / dirtTexture.value.height;
      const screenRatio = camera.aspectRatio;
      if (dirtRatio > screenRatio) {
        dirtTilingOffset.set(screenRatio / dirtRatio, 1, (1 - dirtTilingOffset.x) * 0.5, 0);
      } else if (dirtRatio < screenRatio) {
        dirtTilingOffset.set(1, dirtRatio / screenRatio, 0, (1 - dirtTilingOffset.y) * 0.5);
      } else {
        dirtTilingOffset.set(1, 1, 0, 0);
      }
    }
    const mip0 = mipRT[0];
    uberShaderData.setTexture(BloomEffect._bloomTextureProp, mip0.getColorTexture(0));
    if (highQualityFiltering.value) {
      uberShaderData
        .getVector4(BloomEffect._bloomTexelSizeProp)
        .set(1 / mip0.width, 1 / mip0.height, mip0.width, mip0.height);
    }
  }

  private _releaseBloomRenderTargets(fromIndex: number): void {
    const pool = this.engine._renderTargetPool;
    const mipRT = this._mipRT;
    for (let i = fromIndex, n = mipRT.length; i < n; i++) {
      const rt = mipRT[i];
      if (rt) {
        pool.freeRenderTarget(rt);
      }
    }
    mipRT.length = fromIndex;
  }

  private _setupLensFlare(flareBlend: LensFlareEffect, srcTexture: Texture2D): RenderTarget {
    const engine = this.engine;
    let flareMaterial = this._lensFlareMaterial;
    if (!flareMaterial) {
      flareMaterial = this._lensFlareMaterial = new Material(engine, Engine._builtinShaders.lensFlare);
      flareMaterial.isGCIgnored = true;
      const shaderData = flareMaterial.shaderData;
      shaderData.setVector3(PostProcessUberPass._lensFlareWeightsProp, new Vector3());
      shaderData.setVector4(PostProcessUberPass._lensFlareShapeProp, new Vector4());
      shaderData.setVector2(PostProcessUberPass._lensFlareHaloProp, new Vector2());
    }

    const flareShaderData = flareMaterial.shaderData;
    const ghosts = flareBlend.ghostIntensity.value;
    const halo = flareBlend._haloWeight;
    const streaks = flareBlend._streakWeight;
    const total = ghosts + halo + streaks;
    // Keep the mix within the source range and apply the overall gain in Uber.
    flareShaderData
      .getVector3(PostProcessUberPass._lensFlareWeightsProp)
      .set(ghosts / total, halo / total, streaks / total);
    const aspect = srcTexture.width / srcTexture.height;
    flareShaderData
      .getVector4(PostProcessUberPass._lensFlareShapeProp)
      .set(
        aspect,
        flareBlend.ghostSpacing.value || 1,
        flareBlend.chromaticAberration.value,
        flareBlend.starburstIntensity.value
      );
    flareShaderData
      .getVector2(PostProcessUberPass._lensFlareHaloProp)
      .set(flareBlend.haloRadius.value, flareBlend.haloThickness.value);
    flareShaderData.setFloat(PostProcessUberPass._lensFlareThresholdProp, flareBlend.threshold.value);

    const pool = engine._renderTargetPool;
    const width = Math.max(1, Math.ceil(srcTexture.width / 4));
    const height = Math.max(1, Math.ceil(srcTexture.height / 4));
    const sourceFormat = srcTexture.format;
    // The flare contributes only RGB, so use the packed HDR format when available.
    const format =
      TextureUtils.isHDRFormat(sourceFormat) &&
      engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
        ? TextureFormat.R11G11B10_UFloat
        : sourceFormat;
    const isSRGB = srcTexture.isSRGBColorSpace;
    const target = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
    const highlights = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
    Blitter.blitTexture(engine, srcTexture, highlights, 0, undefined, flareMaterial, 0);

    const highlightTexture = highlights.getColorTexture(0) as Texture2D;
    const working = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
    let synthesized = working;
    let streakTarget: RenderTarget | null = null;
    if (streaks > 0) {
      const radius = Math.min(flareBlend.streakLength.value / aspect, 1);
      // A five-tap pass extends the support by twice its stride. Growing strides by five
      // lets the previous pass cover the next stride, with no gaps between the taps.
      const passes = Math.ceil(Math.log1p(2 * radius * width) / Math.log(5));
      let step = (2 * radius) / (5 ** passes - 1);
      streakTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
      let input = highlightTexture;
      let output = streakTarget;
      for (let i = 0; i < passes; i++) {
        flareShaderData.setFloat(PostProcessUberPass._lensFlareStreakStepProp, step);
        Blitter.blitTexture(engine, input, output, 0, undefined, flareMaterial, 1);
        input = output.getColorTexture(0) as Texture2D;
        output = output === streakTarget ? working : streakTarget;
        step *= 5;
      }
      flareShaderData.setTexture(PostProcessUberPass._lensFlareStreakTextureProp, input);
      synthesized = output;
    }
    Blitter.blitTexture(engine, highlightTexture, synthesized, 0, undefined, flareMaterial, 2);
    Blitter.blitTexture(engine, synthesized.getColorTexture(0) as Texture2D, target, 0, undefined, flareMaterial, 3);

    flareShaderData.setTexture(PostProcessUberPass._lensFlareStreakTextureProp, null);
    pool.freeRenderTarget(highlights);
    pool.freeRenderTarget(working);
    if (streakTarget) {
      pool.freeRenderTarget(streakTarget);
    }

    const uberShaderData = this._uberMaterial.shaderData;
    uberShaderData.setFloat(LensFlareEffect._intensityProp, flareBlend.intensity.value * total);
    uberShaderData.setTexture(LensFlareEffect._textureProp, target.getColorTexture(0));
    return target;
  }

  private _allocateLensFlareRenderTarget(
    width: number,
    height: number,
    format: TextureFormat,
    isSRGB: boolean
  ): RenderTarget {
    return this.engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      format,
      null,
      false,
      false,
      isSRGB,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
  }
}
