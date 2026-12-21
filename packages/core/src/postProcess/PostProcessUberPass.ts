import { Color, MathUtil, Matrix, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import type { ShaderData, ShaderMacro } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureUtils, TextureWrapMode } from "../texture";
import {
  BloomDownScaleMode,
  BloomEffect,
  ColorGradingEffect,
  LensFlareEffect,
  LensFlareResolution,
  TonemappingEffect
} from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private static readonly _lensFlareMaxGhostHeight = 160;
  private static readonly _lensFlareMaxChromaticAberration = 0.05;
  private static readonly _lensFlareMaxStreakLength = 0.25;
  private static readonly _lensFlareStreakTapRadius = 10;
  private static readonly _lensFlareMaxStreakStepInTexels = 1.1;

  private _uberMaterial: Material;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];

  // Lens Flare
  private _lensFlareMaterial: Material;
  private _lensFlareRenderTarget: RenderTarget | null = null;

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
    uberShaderData.setVector3(ColorGradingEffect._gradingParams, new Vector3());
    uberShaderData.setVector3(ColorGradingEffect._shadowDeltaProp, new Vector3());
    uberShaderData.setVector3(ColorGradingEffect._midtoneGainProp, new Vector3());
    uberShaderData.setVector3(ColorGradingEffect._highlightDeltaProp, new Vector3());
    uberShaderData.setVector4(ColorGradingEffect._contrastParams, new Vector4());
    uberShaderData.setVector2(ColorGradingEffect._lookupWeightsProp, new Vector2());
    uberShaderData.setMatrix(ColorGradingEffect._whiteBalanceMatrixProp, new Matrix());

    // Lens Flare Material
    const lensFlareMaterial = new Material(engine, Engine._builtinShaders.lensFlare);
    lensFlareMaterial.isGCIgnored = true;
    this._lensFlareMaterial = lensFlareMaterial;
    const lensFlareShaderData = lensFlareMaterial.shaderData;
    lensFlareShaderData.setVector3(LensFlareEffect._weightsProp, new Vector3());
    lensFlareShaderData.setVector2(LensFlareEffect._shapeProp, new Vector2());
    lensFlareShaderData.setVector2(LensFlareEffect._ghostStepProp, new Vector2());
  }

  /** @inheritdoc */
  override isValid(postProcessManager: PostProcessManager): boolean {
    if (!this.isActive) {
      return false;
    }

    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const colorGradingBlend = postProcessManager.getBlendEffect(ColorGradingEffect);
    const flareBlend = postProcessManager.getBlendEffect(LensFlareEffect);
    return Boolean(
      bloomBlend?.isValid() || tonemappingBlend?.isValid() || colorGradingBlend?.isValid() || flareBlend?.isValid()
    );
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

    this._setupColorGrading(postProcessManager.getBlendEffect(ColorGradingEffect));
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

    const viewport = destTarget === camera.renderTarget ? camera.viewport : PipelineUtils.defaultViewport;
    const colorLoadAction = PipelineUtils.isDefaultViewport(viewport)
      ? RenderBufferLoadAction.DontCare
      : RenderBufferLoadAction.Load;
    Blitter._blitTexture(
      camera.engine,
      srcTexture,
      destTarget,
      0,
      viewport,
      this._uberMaterial,
      0,
      undefined,
      colorLoadAction
    );
    this._releaseLensFlareRenderTarget();
    uberShaderData.setTexture(ColorGradingEffect._lookupProp, null);
    uberShaderData.setTexture(ColorGradingEffect._lookupBlendProp, null);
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
    this._releaseLensFlareRenderTarget();
    this._uberMaterial.destroy();
    this._bloomMaterial.destroy();
    this._lensFlareMaterial.destroy();
  }

  private _setupColorLookup(weights: Map<Texture2D, number> | undefined): void {
    const uberShaderData = this._uberMaterial.shaderData;
    let first: Texture2D | undefined;
    let second: Texture2D | undefined;
    let a = 0;
    let b = 0;
    // Bound the number of user samplers to two, including when more volumes overlap.
    if (weights) {
      for (const [texture, weight] of weights) {
        if (weight > a) {
          second = first;
          b = a;
          first = texture;
          a = weight;
        } else if (weight > b) {
          second = texture;
          b = weight;
        }
      }
    }
    this._setMacro(uberShaderData, ColorGradingEffect._lookupMacro, !!first);
    if (first) {
      uberShaderData.setTexture(ColorGradingEffect._lookupProp, first);
      if (second) uberShaderData.setTexture(ColorGradingEffect._lookupBlendProp, second);
      uberShaderData.getVector2(ColorGradingEffect._lookupWeightsProp).set(a, b);
    }
  }

  private _setupColorGrading(colorGradingBlend: ColorGradingEffect | undefined): void {
    const uberShaderData = this._uberMaterial.shaderData;
    this._setupColorLookup(colorGradingBlend?.enabled ? colorGradingBlend._lookupWeights : undefined);
    const adjustments = colorGradingBlend?._hasAdjustments();
    const tonalRanges = colorGradingBlend?._hasTonalRanges();
    if (!colorGradingBlend || (!adjustments && !tonalRanges)) {
      uberShaderData.disableMacro(ColorGradingEffect._enableMacro);
      return;
    }

    uberShaderData.enableMacro(ColorGradingEffect._enableMacro);
    uberShaderData
      .getVector3(ColorGradingEffect._gradingParams)
      .set(adjustments ? colorGradingBlend.saturation.value : 1, adjustments ? 1 : 0, tonalRanges ? 1 : 0);
    if (adjustments) {
      const { contrast, temperature, tint } = colorGradingBlend;
      ColorGradingEffect._computeContrastParams(
        contrast.value,
        uberShaderData.getVector4(ColorGradingEffect._contrastParams)
      );
      ColorGradingEffect._computeWhiteBalanceMatrix(
        temperature.value,
        tint.value,
        uberShaderData.getMatrix(ColorGradingEffect._whiteBalanceMatrixProp)
      );
    }
    if (tonalRanges) {
      const { shadows, midtones, highlights } = colorGradingBlend;
      const mid = uberShaderData.getVector3(ColorGradingEffect._midtoneGainProp);
      const low = uberShaderData.getVector3(ColorGradingEffect._shadowDeltaProp);
      const high = uberShaderData.getVector3(ColorGradingEffect._highlightDeltaProp);
      ColorGradingEffect._computeTonalGain(midtones.value, mid);
      ColorGradingEffect._computeTonalGain(shadows.value, low).subtract(mid);
      ColorGradingEffect._computeTonalGain(highlights.value, high).subtract(mid);
    }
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
    this._setMacro(bloomShaderData, BloomEffect._hqMacro, highQualityFiltering.value);
    this._setMacro(uberShaderData, BloomEffect._hqMacro, highQualityFiltering.value);
    uberShaderData.setTexture(BloomEffect._dirtTextureProp, dirtTexture.value);
    this._setMacro(uberShaderData, BloomEffect._dirtMacro, Boolean(dirtTexture.value));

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
    Blitter._blitTexture(
      engine,
      srcTexture,
      mipRT[0],
      0,
      PipelineUtils.defaultViewport,
      bloomMaterial,
      0,
      undefined,
      RenderBufferLoadAction.DontCare
    );

    // Progressive single-pass 5x5 9-tap downsample pyramid (Castaño 2013)
    for (let i = 1; i < mipCount; i++) {
      Blitter._blitTexture(
        engine,
        <Texture2D>mipRT[i - 1].getColorTexture(0),
        mipRT[i],
        0,
        PipelineUtils.defaultViewport,
        bloomMaterial,
        1,
        undefined,
        RenderBufferLoadAction.DontCare
      );
    }

    // Progressive in-place upsample blends onto existing mip contents, so Load is required
    for (let i = mipCount - 2; i >= 0; i--) {
      Blitter._blitTexture(
        engine,
        <Texture2D>mipRT[i + 1].getColorTexture(0),
        mipRT[i],
        0,
        PipelineUtils.defaultViewport,
        bloomMaterial,
        2,
        undefined,
        RenderBufferLoadAction.Load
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
    const flareShaderData = this._lensFlareMaterial.shaderData;
    const ghosts = flareBlend.ghostIntensity.value;
    const halo = flareBlend.haloIntensity.value;
    const streaks = flareBlend._getEffectiveStreakIntensity();
    const total = ghosts + halo + streaks;
    this._setMacro(flareShaderData, LensFlareEffect._ghostMacro, ghosts > 0);
    this._setMacro(flareShaderData, LensFlareEffect._haloMacro, halo > 0);
    this._setMacro(flareShaderData, LensFlareEffect._streakMacro, streaks > 0);

    // Keep the mix within the source range and apply the overall gain in Uber.
    flareShaderData.getVector3(LensFlareEffect._weightsProp).set(ghosts / total, halo / total, streaks / total);
    const aspect = srcTexture.width / srcTexture.height;
    flareShaderData
      .getVector2(LensFlareEffect._shapeProp)
      .set(aspect, flareBlend.chromaticAberration.value * PostProcessUberPass._lensFlareMaxChromaticAberration);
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
    const halfWidth = Math.max(1, srcTexture.width >> 1);
    const halfHeight = Math.max(1, srcTexture.height >> 1);
    const halfRenderTarget = this._allocateLensFlareRenderTarget(halfWidth, halfHeight, format, isSRGB);
    // Karis downsample
    this._blitLensFlare(srcTexture, halfRenderTarget, 0);

    let highlightRenderTarget = halfRenderTarget;
    if (flareBlend.resolution.value !== LensFlareResolution.Half) {
      highlightRenderTarget = this._allocateLensFlareRenderTarget(
        Math.max(1, halfWidth >> 1),
        Math.max(1, halfHeight >> 1),
        format,
        isSRGB
      );
      const halfTexture = halfRenderTarget.getColorTexture(0) as Texture2D;
      this._blitLensFlare(halfTexture, highlightRenderTarget, 4);
      pool.freeRenderTarget(halfRenderTarget);
    }

    const { width, height } = highlightRenderTarget;
    const highlightTexture = highlightRenderTarget.getColorTexture(0) as Texture2D;
    let streakRenderTarget: RenderTarget | null = null;
    if (streaks > 0) {
      const streakRadius = flareBlend.streakLength.value * PostProcessUberPass._lensFlareMaxStreakLength;
      const blurStep = streakRadius / Math.max(aspect, 1) / PostProcessUberPass._lensFlareStreakTapRadius;
      const maxBlurWidth = Math.max(1, Math.floor(PostProcessUberPass._lensFlareMaxStreakStepInTexels / blurStep));
      let streakInput = highlightTexture;
      let streakInputRenderTarget: RenderTarget | null = null;

      while (streakInput.width > maxBlurWidth) {
        const nextWidth = Math.max(1, streakInput.width >> 1);
        const targetWidth = nextWidth > maxBlurWidth ? Math.max(1, streakInput.width >> 2) : nextWidth;
        const downsampleRenderTarget = this._allocateLensFlareRenderTarget(targetWidth, height, format, isSRGB);
        flareShaderData.setFloat(LensFlareEffect._streakStepProp, 0.25 / targetWidth);
        // Streak downsample
        this._blitLensFlare(streakInput, downsampleRenderTarget, 1);
        pool.freeRenderTarget(streakInputRenderTarget);
        streakInputRenderTarget = downsampleRenderTarget;
        streakInput = downsampleRenderTarget.getColorTexture(0) as Texture2D;
      }

      streakRenderTarget = this._allocateLensFlareRenderTarget(streakInput.width, height, format, isSRGB);
      flareShaderData.setFloat(LensFlareEffect._streakStepProp, blurStep);
      // Streak blur
      this._blitLensFlare(streakInput, streakRenderTarget, 2);
      pool.freeRenderTarget(streakInputRenderTarget);
    }

    const ghostRenderTarget = ghosts > 0 ? this._blurLensFlareGhosts(highlightTexture) : null;
    const swapRenderTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
    if (ghostRenderTarget) {
      flareShaderData.setTexture(LensFlareEffect._ghostTextureProp, ghostRenderTarget.getColorTexture(0));
    }
    if (streakRenderTarget) {
      flareShaderData.setTexture(LensFlareEffect._streakTextureProp, streakRenderTarget.getColorTexture(0));
    }
    // Lens flare
    this._blitLensFlare(highlightTexture, swapRenderTarget, 3);
    if (ghostRenderTarget) {
      flareShaderData.setTexture(LensFlareEffect._ghostTextureProp, null);
      pool.freeRenderTarget(ghostRenderTarget);
    }
    if (streakRenderTarget) {
      flareShaderData.setTexture(LensFlareEffect._streakTextureProp, null);
      pool.freeRenderTarget(streakRenderTarget);
    }
    // Soft lens flare
    this._blitLensFlare(swapRenderTarget.getColorTexture(0) as Texture2D, highlightRenderTarget, 4);
    pool.freeRenderTarget(swapRenderTarget);

    this._lensFlareRenderTarget = highlightRenderTarget;
    const uberShaderData = this._uberMaterial.shaderData;
    uberShaderData.setFloat(LensFlareEffect._intensityProp, flareBlend.intensity.value * total);
    uberShaderData.setTexture(LensFlareEffect._textureProp, highlightTexture);
  }

  private _blurLensFlareGhosts(source: Texture2D): RenderTarget {
    const pool = this.engine._renderTargetPool;
    const { format, isSRGBColorSpace } = source;
    const maxGhostHeight = PostProcessUberPass._lensFlareMaxGhostHeight;
    let input = source;
    let inputRenderTarget: RenderTarget | null = null;
    while (input.height > maxGhostHeight) {
      const downsampleRenderTarget = this._allocateLensFlareRenderTarget(
        Math.max(1, input.width >> 1),
        Math.max(1, input.height >> 1),
        format,
        isSRGBColorSpace
      );
      this._blitLensFlare(input, downsampleRenderTarget, 4);
      pool.freeRenderTarget(inputRenderTarget);
      inputRenderTarget = downsampleRenderTarget;
      input = downsampleRenderTarget.getColorTexture(0) as Texture2D;
    }

    const { width, height } = input;
    const ghostStep = this._lensFlareMaterial.shaderData.getVector2(LensFlareEffect._ghostStepProp);
    const ghostSwapRenderTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGBColorSpace);
    ghostStep.set(1 / width, 0);
    this._blitLensFlare(input, ghostSwapRenderTarget, 5);
    pool.freeRenderTarget(inputRenderTarget);

    const ghostRenderTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGBColorSpace);
    ghostStep.set(0, 1 / height);
    this._blitLensFlare(ghostSwapRenderTarget.getColorTexture(0) as Texture2D, ghostRenderTarget, 5);
    pool.freeRenderTarget(ghostSwapRenderTarget);
    return ghostRenderTarget;
  }

  private _blitLensFlare(source: Texture2D, destination: RenderTarget, passIndex: number): void {
    Blitter._blitTexture(
      this.engine,
      source,
      destination,
      0,
      PipelineUtils.defaultViewport,
      this._lensFlareMaterial,
      passIndex,
      undefined,
      RenderBufferLoadAction.DontCare
    );
  }

  private _releaseLensFlareRenderTarget(): void {
    if (this._lensFlareRenderTarget) {
      this._uberMaterial.shaderData.setTexture(LensFlareEffect._textureProp, null);
      this.engine._renderTargetPool.freeRenderTarget(this._lensFlareRenderTarget);
      this._lensFlareRenderTarget = null;
    }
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

  private _setMacro(shaderData: ShaderData, macro: ShaderMacro, enabled: boolean): void {
    if (enabled) {
      shaderData.enableMacro(macro);
    } else {
      shaderData.disableMacro(macro);
    }
  }
}
