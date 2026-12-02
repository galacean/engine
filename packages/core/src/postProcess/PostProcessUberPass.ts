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

const enum LensFlarePass {
  KarisDownsample,
  StreakDownsample,
  StreakBlur,
  LensFlare,
  SoftLensFlare
}

const STREAK_TAP_RADIUS = 10;
const MAX_STREAK_STEP_IN_TEXELS = 1.1;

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
    lensFlareShaderData.setVector2(LensFlareEffect._shapeProp, new Vector2());
    lensFlareShaderData.setVector2(LensFlareEffect._streakStepProp, new Vector2());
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
      uberShaderData.disableMacro(LensFlareEffect._enableMacro);
    }

    const viewport = destTarget === camera.renderTarget ? camera.viewport : undefined;
    Blitter.blitTexture(camera.engine, srcTexture, destTarget, 0, viewport, this._uberMaterial, undefined);
    this._releaseLensFlareRenderTargets();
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
    // Return any targets from an interrupted render before borrowing new ones.
    this._releaseLensFlareRenderTargets();

    const engine = this.engine;
    const flareMaterial = this._lensFlareMaterial;
    const flareShaderData = flareMaterial.shaderData;
    const ghosts = flareBlend.ghostWeight.value;
    const halo = flareBlend.haloWeight.value;
    const streaks = flareBlend._streakWeight;
    const total = ghosts + halo + streaks;
    // Keep the mix within the source range and apply the overall gain in Uber.
    flareShaderData.getVector3(LensFlareEffect._weightsProp).set(ghosts / total, halo / total, streaks / total);
    const aspect = srcTexture.width / srcTexture.height;
    flareShaderData.getVector2(LensFlareEffect._shapeProp).set(aspect, flareBlend.chromaticAberration.value);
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
    const halfHighlights = this._allocateLensFlareRenderTarget(halfWidth, halfHeight, format, isSRGB);
    this._lensFlareHalfTarget = halfHighlights;
    Blitter.blitTexture(engine, srcTexture, halfHighlights, 0, undefined, flareMaterial, LensFlarePass.KarisDownsample);

    let highlights = halfHighlights;
    if (flareBlend.resolution.value !== LensFlareResolution.Half) {
      highlights = this._allocateLensFlareRenderTarget(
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
        Blitter.blitTexture(engine, halfTexture, highlights, 0, undefined, flareMaterial, LensFlarePass.SoftLensFlare);
      }
      pool.freeRenderTarget(halfHighlights);
      this._lensFlareHalfTarget = null;
    }

    const { width, height } = highlights;
    const highlightTexture = highlights.getColorTexture(0) as Texture2D;
    const working = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
    this._lensFlareWorkingTarget = working;
    if (streaks > 0) {
      const blurStep = Math.min(flareBlend.streakLength.value / aspect, 1) / STREAK_TAP_RADIUS;
      const streakStep = flareShaderData.getVector2(LensFlareEffect._streakStepProp);
      const halfTexelY = 0.5 / height;
      let streakInput = highlightTexture;
      let inputTarget: RenderTarget | null = null;
      let downsampleTarget: RenderTarget | null = null;
      let downsampleCount = 0;

      try {
        while (blurStep * streakInput.width > MAX_STREAK_STEP_IN_TEXELS) {
          const halfWidth = Math.ceil(streakInput.width / 2);
          const targetWidth =
            blurStep * halfWidth > MAX_STREAK_STEP_IN_TEXELS ? Math.ceil(streakInput.width / 4) : halfWidth;
          downsampleTarget = this._allocateLensFlareRenderTarget(targetWidth, height, format, isSRGB);
          // Opposite half-texel shifts across the first two passes apply a centered vertical tent.
          const offsetY = downsampleCount === 0 ? halfTexelY : downsampleCount === 1 ? -halfTexelY : 0;
          streakStep.set(0.25 / targetWidth, offsetY);
          Blitter.blitTexture(
            engine,
            streakInput,
            downsampleTarget,
            0,
            undefined,
            flareMaterial,
            LensFlarePass.StreakDownsample
          );
          pool.freeRenderTarget(inputTarget);
          inputTarget = downsampleTarget;
          downsampleTarget = null;
          streakInput = inputTarget.getColorTexture(0) as Texture2D;
          downsampleCount++;
        }

        const streakTarget = this._allocateLensFlareRenderTarget(streakInput.width, height, format, isSRGB);
        this._lensFlareStreakTarget = streakTarget;
        streakStep.set(blurStep, downsampleCount === 1 ? -halfTexelY : 0);
        Blitter.blitTexture(engine, streakInput, streakTarget, 0, undefined, flareMaterial, LensFlarePass.StreakBlur);
        flareShaderData.setTexture(LensFlareEffect._streakTextureProp, streakTarget.getColorTexture(0));
      } finally {
        pool.freeRenderTarget(downsampleTarget);
        pool.freeRenderTarget(inputTarget);
      }
    }
    Blitter.blitTexture(engine, highlightTexture, working, 0, undefined, flareMaterial, LensFlarePass.LensFlare);
    const combinedFlareTexture = working.getColorTexture(0) as Texture2D;
    Blitter.blitTexture(
      engine,
      combinedFlareTexture,
      highlights,
      0,
      undefined,
      flareMaterial,
      LensFlarePass.SoftLensFlare
    );

    const uberShaderData = this._uberMaterial.shaderData;
    uberShaderData.setFloat(LensFlareEffect._intensityProp, flareBlend.intensity.value * total);
    uberShaderData.setTexture(LensFlareEffect._textureProp, highlightTexture);
  }

  private _releaseLensFlareRenderTargets(): void {
    if (!this._lensFlareHalfTarget && !this._lensFlareQuarterTarget) {
      return;
    }

    const uberShaderData = this._uberMaterial.shaderData;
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
