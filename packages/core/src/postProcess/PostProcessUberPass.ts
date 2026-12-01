import { Color, MathUtil, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureUtils, TextureWrapMode } from "../texture";
import { BloomDownScaleMode, BloomEffect, LensFlareEffect, LensFlareResolution, TonemappingEffect } from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private _uberMaterial: Material;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];

  private _lensFlareMaterial: Material;
  private _lensFlareHalfTarget: RenderTarget | null = null;
  private _lensFlareQuarterTarget: RenderTarget | null = null;
  private _lensFlareWorkingTarget: RenderTarget | null = null;
  private _lensFlareStreakTarget: RenderTarget | null = null;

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

    // Lens Flare Material
    const lensFlareMaterial = new Material(engine, Engine._builtinShaders.lensFlare);
    lensFlareMaterial.isGCIgnored = true;
    this._lensFlareMaterial = lensFlareMaterial;
    const lensFlareShaderData = lensFlareMaterial.shaderData;
    lensFlareShaderData.setVector3(LensFlareEffect._weightsProp, new Vector3());
    lensFlareShaderData.setVector4(LensFlareEffect._shapeProp, new Vector4());
    lensFlareShaderData.setVector2(LensFlareEffect._haloProp, new Vector2());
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

    if (flareBlend?.isValid()) {
      this._setupLensFlare(flareBlend, srcTexture);
      uberShaderData.enableMacro(LensFlareEffect._enableMacro);
    } else {
      this._releaseLensFlareRenderTargets();
    }

    const viewport = destTarget === camera.renderTarget ? camera.viewport : undefined;
    Blitter.blitTexture(camera.engine, srcTexture, destTarget, 0, viewport, this._uberMaterial, undefined);
    // Clear transient user texture so _uberMaterial (isGCIgnored) never pins dirtTexture across gc()
    uberShaderData.setTexture(BloomEffect._dirtTextureProp, null);
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onDestroy() {
    super._onDestroy();
    this._releaseBloomRenderTargets(0);
    this._releaseLensFlareRenderTargets();
    this._uberMaterial.destroy();
    this._bloomMaterial.destroy();
    this._lensFlareMaterial.destroy();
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

  private _setupLensFlare(flareBlend: LensFlareEffect, srcTexture: Texture2D): void {
    const engine = this.engine;
    const flareMaterial = this._lensFlareMaterial;
    const flareShaderData = flareMaterial.shaderData;
    const ghosts = flareBlend.ghostIntensity.value;
    const halo = flareBlend._haloWeight;
    const streaks = flareBlend._streakWeight;
    const total = ghosts + halo + streaks;
    // Keep the mix within the source range and apply the overall gain in Uber.
    flareShaderData.getVector3(LensFlareEffect._weightsProp).set(ghosts / total, halo / total, streaks / total);
    const aspect = srcTexture.width / srcTexture.height;
    flareShaderData
      .getVector4(LensFlareEffect._shapeProp)
      .set(
        aspect,
        flareBlend.ghostSpacing.value || 1,
        flareBlend.chromaticAberration.value,
        flareBlend.starburstIntensity.value
      );
    flareShaderData
      .getVector2(LensFlareEffect._haloProp)
      .set(flareBlend.haloRadius.value, flareBlend.haloThickness.value);

    flareShaderData.setFloat(LensFlareEffect._thresholdProp, flareBlend.threshold.value);

    const pool = engine._renderTargetPool;
    const sourceFormat = srcTexture.format;
    const isSRGB = srcTexture.isSRGBColorSpace;
    // The flare contributes only RGB, so use the packed HDR format when available.
    const format =
      TextureUtils.isHDRFormat(sourceFormat) &&
      engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
        ? TextureFormat.R11G11B10_UFloat
        : sourceFormat;
    const halfWidth = Math.ceil(srcTexture.width / 2);
    const halfHeight = Math.ceil(srcTexture.height / 2);
    const halfHighlights = this._recreateLensFlareRenderTarget(
      this._lensFlareHalfTarget,
      halfWidth,
      halfHeight,
      format,
      isSRGB
    );
    this._lensFlareHalfTarget = halfHighlights;
    Blitter.blitTexture(engine, srcTexture, halfHighlights, 0, undefined, flareMaterial, 0);

    let highlights = halfHighlights;
    if (flareBlend.resolution.value !== LensFlareResolution.Half) {
      highlights = this._recreateLensFlareRenderTarget(
        this._lensFlareQuarterTarget,
        Math.ceil(halfWidth / 2),
        Math.ceil(halfHeight / 2),
        format,
        isSRGB
      );
      this._lensFlareQuarterTarget = highlights;
      const halfTexture = halfHighlights.getColorTexture(0) as Texture2D;
      if (halfWidth % 2 === 0 && halfHeight % 2 === 0) {
        Blitter.blitTexture(engine, halfTexture, highlights);
      } else {
        // Keep the four-tap footprint when 2x2 blocks do not align at odd sizes.
        Blitter.blitTexture(engine, halfTexture, highlights, 0, undefined, flareMaterial, 3);
      }
    } else if (this._lensFlareQuarterTarget) {
      pool.freeRenderTarget(this._lensFlareQuarterTarget);
      this._lensFlareQuarterTarget = null;
    }

    const { width, height } = highlights;
    const highlightTexture = highlights.getColorTexture(0) as Texture2D;
    const working = this._recreateLensFlareRenderTarget(this._lensFlareWorkingTarget, width, height, format, isSRGB);
    this._lensFlareWorkingTarget = working;
    let combinedFlareTarget = working;
    if (streaks > 0) {
      let remainingRadiusInPixels = Math.min(flareBlend.streakLength.value / aspect, 1) * width;
      // The five taps are two three-tap box filters. Tripling the stride preserves the tent profile.
      let strideInPixels = 1;
      const streakTarget = this._recreateLensFlareRenderTarget(
        this._lensFlareStreakTarget,
        width,
        height,
        format,
        isSRGB
      );
      this._lensFlareStreakTarget = streakTarget;
      let input = highlightTexture;
      let output = streakTarget;
      do {
        const passRadiusInPixels = Math.min(2 * strideInPixels, remainingRadiusInPixels);
        flareShaderData.setFloat(LensFlareEffect._streakStepProp, passRadiusInPixels / (2 * width));
        Blitter.blitTexture(engine, input, output, 0, undefined, flareMaterial, 1);
        input = output.getColorTexture(0) as Texture2D;
        output = output === streakTarget ? working : streakTarget;
        remainingRadiusInPixels -= passRadiusInPixels;
        strideInPixels *= 3;
      } while (remainingRadiusInPixels > 0);
      flareShaderData.setTexture(LensFlareEffect._streakTextureProp, input);
      combinedFlareTarget = output;
    } else if (this._lensFlareStreakTarget) {
      flareShaderData.setTexture(LensFlareEffect._streakTextureProp, null);
      pool.freeRenderTarget(this._lensFlareStreakTarget);
      this._lensFlareStreakTarget = null;
    }
    Blitter.blitTexture(engine, highlightTexture, combinedFlareTarget, 0, undefined, flareMaterial, 2);
    const combinedFlareTexture = combinedFlareTarget.getColorTexture(0) as Texture2D;
    Blitter.blitTexture(engine, combinedFlareTexture, highlights, 0, undefined, flareMaterial, 3);

    const uberShaderData = this._uberMaterial.shaderData;
    uberShaderData.setFloat(LensFlareEffect._intensityProp, flareBlend.intensity.value * total);
    uberShaderData.setTexture(LensFlareEffect._textureProp, highlightTexture);
  }

  private _releaseLensFlareRenderTargets(): void {
    if (!this._lensFlareHalfTarget) {
      return;
    }

    const uberShaderData = this._uberMaterial.shaderData;
    uberShaderData.disableMacro(LensFlareEffect._enableMacro);
    uberShaderData.setTexture(LensFlareEffect._textureProp, null);
    this._lensFlareMaterial.shaderData.setTexture(LensFlareEffect._streakTextureProp, null);

    const pool = this.engine._renderTargetPool;
    pool.freeRenderTarget(this._lensFlareHalfTarget);
    pool.freeRenderTarget(this._lensFlareQuarterTarget);
    pool.freeRenderTarget(this._lensFlareWorkingTarget);
    pool.freeRenderTarget(this._lensFlareStreakTarget);
    this._lensFlareHalfTarget = null;
    this._lensFlareQuarterTarget = null;
    this._lensFlareWorkingTarget = null;
    this._lensFlareStreakTarget = null;
  }

  private _recreateLensFlareRenderTarget(
    current: RenderTarget | null,
    width: number,
    height: number,
    format: TextureFormat,
    isSRGB: boolean
  ): RenderTarget {
    return PipelineUtils.recreateRenderTargetIfNeeded(
      this.engine,
      current,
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
