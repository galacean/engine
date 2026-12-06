import { Color, MathUtil, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import type { ShaderData, ShaderMacro } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureUtils, TextureWrapMode } from "../texture";
import { BloomDownScaleMode, BloomEffect, LensFlareEffect, LensFlareResolution, TonemappingEffect } from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private static readonly _lensFlareMaxGhostHeight = 160;
  private static readonly _lensFlareStreakTapRadius = 10;
  private static readonly _lensFlareMaxStreakStepInTexels = 1.1;

  private _uberMaterial: Material;
  private readonly _supportsPackedHDR: boolean;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];

  // Lens Flare
  private _lensFlareMaterial: Material;
  private _lensFlareRenderTarget: RenderTarget | null = null;

  constructor(engine: Engine) {
    super(engine);
    this.event = PostProcessPassEvent.AfterUber - 1;
    this._supportsPackedHDR = engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat);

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
    lensFlareShaderData.setVector2(LensFlareEffect._ghostStepProp, new Vector2());
  }

  /** @inheritdoc */
  override isValid(postProcessManager: PostProcessManager): boolean {
    if (!this.isActive) {
      return false;
    }

    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const flareBlend = postProcessManager.getBlendEffect(LensFlareEffect);
    return Boolean(bloomBlend?.isValid() || tonemappingBlend?.isValid() || flareBlend?.isValid());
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
      isHDR && this._supportsPackedHDR ? TextureFormat.R11G11B10_UFloat : camera._getInternalColorTextureFormat();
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
    const flareMaterial = this._lensFlareMaterial;
    const flareShaderData = flareMaterial.shaderData;
    const ghosts = flareBlend.ghostWeight.value;
    const halo = flareBlend.haloWeight.value;
    const streaks = flareBlend._getEffectiveStreakWeight();
    const total = ghosts + halo + streaks;
    this._setMacro(flareShaderData, LensFlareEffect._ghostMacro, ghosts > 0);
    this._setMacro(flareShaderData, LensFlareEffect._haloMacro, halo > 0);
    this._setMacro(flareShaderData, LensFlareEffect._streakMacro, streaks > 0);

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
      TextureUtils.isHDRFormat(sourceFormat) && this._supportsPackedHDR ? TextureFormat.R11G11B10_UFloat : sourceFormat;
    const halfWidth = Math.max(1, srcTexture.width >> 1);
    const halfHeight = Math.max(1, srcTexture.height >> 1);
    const halfRenderTarget = this._allocateLensFlareRenderTarget(halfWidth, halfHeight, format, isSRGB);
    // Karis downsample
    Blitter.blitTexture(engine, srcTexture, halfRenderTarget, 0, undefined, flareMaterial, 0);

    let highlightRenderTarget = halfRenderTarget;
    if (flareBlend.resolution.value !== LensFlareResolution.Half) {
      highlightRenderTarget = this._allocateLensFlareRenderTarget(
        Math.max(1, halfWidth >> 1),
        Math.max(1, halfHeight >> 1),
        format,
        isSRGB
      );
      const halfTexture = halfRenderTarget.getColorTexture(0) as Texture2D;
      Blitter.blitTexture(engine, halfTexture, highlightRenderTarget, 0, undefined, flareMaterial, 4);
      pool.freeRenderTarget(halfRenderTarget);
    }

    const { width, height } = highlightRenderTarget;
    const highlightTexture = highlightRenderTarget.getColorTexture(0) as Texture2D;
    let streakRenderTarget: RenderTarget | null = null;
    if (streaks > 0) {
      const blurStep =
        Math.min(flareBlend.streakLength.value / aspect, 1) / PostProcessUberPass._lensFlareStreakTapRadius;
      const maxStep = PostProcessUberPass._lensFlareMaxStreakStepInTexels;
      const maxBlurWidth = Math.max(1, Math.floor(maxStep / blurStep));
      const downsampleCount = width > maxBlurWidth ? Math.ceil(Math.log2((width + 1) / (maxBlurWidth + 1)) / 2) : 0;
      let streakInput = highlightTexture;
      let streakInputRenderTarget: RenderTarget | null = null;

      for (let i = 0; i < downsampleCount; i++) {
        const nextWidth = Math.max(1, streakInput.width >> 1);
        const targetWidth = nextWidth > maxBlurWidth ? Math.max(1, streakInput.width >> 2) : nextWidth;
        const downsampleRenderTarget = this._allocateLensFlareRenderTarget(targetWidth, height, format, isSRGB);
        flareShaderData.setFloat(LensFlareEffect._streakStepProp, 0.25 / targetWidth);
        // Streak downsample
        Blitter.blitTexture(engine, streakInput, downsampleRenderTarget, 0, undefined, flareMaterial, 1);
        pool.freeRenderTarget(streakInputRenderTarget);
        streakInputRenderTarget = downsampleRenderTarget;
        streakInput = downsampleRenderTarget.getColorTexture(0) as Texture2D;
      }

      streakRenderTarget = this._allocateLensFlareRenderTarget(streakInput.width, height, format, isSRGB);
      flareShaderData.setFloat(LensFlareEffect._streakStepProp, blurStep);
      // Streak blur
      Blitter.blitTexture(engine, streakInput, streakRenderTarget, 0, undefined, flareMaterial, 2);
      pool.freeRenderTarget(streakInputRenderTarget);
    }

    let flareRenderTarget = highlightRenderTarget;
    if (streakRenderTarget && ghosts === 0 && halo === 0) {
      pool.freeRenderTarget(highlightRenderTarget);
      flareRenderTarget = streakRenderTarget;
    } else {
      const ghostRenderTarget = ghosts > 0 ? this._blurLensFlareGhosts(highlightTexture) : null;
      const swapRenderTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGB);
      if (ghostRenderTarget) {
        flareShaderData.setTexture(LensFlareEffect._ghostTextureProp, ghostRenderTarget.getColorTexture(0));
      }
      if (streakRenderTarget) {
        flareShaderData.setTexture(LensFlareEffect._streakTextureProp, streakRenderTarget.getColorTexture(0));
      }
      // Lens flare
      Blitter.blitTexture(engine, highlightTexture, swapRenderTarget, 0, undefined, flareMaterial, 3);
      if (ghostRenderTarget) {
        flareShaderData.setTexture(LensFlareEffect._ghostTextureProp, null);
        pool.freeRenderTarget(ghostRenderTarget);
      }
      if (streakRenderTarget) {
        flareShaderData.setTexture(LensFlareEffect._streakTextureProp, null);
        pool.freeRenderTarget(streakRenderTarget);
      }
      // Soft lens flare
      Blitter.blitTexture(
        engine,
        swapRenderTarget.getColorTexture(0) as Texture2D,
        highlightRenderTarget,
        0,
        undefined,
        flareMaterial,
        4
      );
      pool.freeRenderTarget(swapRenderTarget);
    }

    this._lensFlareRenderTarget = flareRenderTarget;
    const uberShaderData = this._uberMaterial.shaderData;
    uberShaderData.setFloat(LensFlareEffect._intensityProp, flareBlend.intensity.value * total);
    uberShaderData.setTexture(LensFlareEffect._textureProp, flareRenderTarget.getColorTexture(0));
  }

  private _blurLensFlareGhosts(source: Texture2D): RenderTarget {
    const engine = this.engine;
    const pool = engine._renderTargetPool;
    const flareMaterial = this._lensFlareMaterial;
    const { format, isSRGBColorSpace } = source;
    const maxGhostHeight = PostProcessUberPass._lensFlareMaxGhostHeight;
    const downsampleCount = source.height > maxGhostHeight ? Math.ceil(Math.log2(source.height / maxGhostHeight)) : 0;
    let input = source;
    let inputRenderTarget: RenderTarget | null = null;
    for (let i = 0; i < downsampleCount; i++) {
      const downsampleRenderTarget = this._allocateLensFlareRenderTarget(
        Math.max(1, input.width >> 1),
        Math.max(1, input.height >> 1),
        format,
        isSRGBColorSpace
      );
      Blitter.blitTexture(engine, input, downsampleRenderTarget, 0, undefined, flareMaterial, 4);
      pool.freeRenderTarget(inputRenderTarget);
      inputRenderTarget = downsampleRenderTarget;
      input = downsampleRenderTarget.getColorTexture(0) as Texture2D;
    }

    const { width, height } = input;
    const ghostStep = flareMaterial.shaderData.getVector2(LensFlareEffect._ghostStepProp);
    const ghostSwapRenderTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGBColorSpace);
    ghostStep.set(1 / width, 0);
    Blitter.blitTexture(engine, input, ghostSwapRenderTarget, 0, undefined, flareMaterial, 5);
    pool.freeRenderTarget(inputRenderTarget);

    const ghostRenderTarget = this._allocateLensFlareRenderTarget(width, height, format, isSRGBColorSpace);
    ghostStep.set(0, 1 / height);
    Blitter.blitTexture(
      engine,
      ghostSwapRenderTarget.getColorTexture(0) as Texture2D,
      ghostRenderTarget,
      0,
      undefined,
      flareMaterial,
      5
    );
    pool.freeRenderTarget(ghostSwapRenderTarget);
    return ghostRenderTarget;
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
