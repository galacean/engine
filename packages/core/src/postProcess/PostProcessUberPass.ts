import { Color, MathUtil, Vector2, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { ShaderData, ShaderMacro } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { BloomDownScaleMode, BloomEffect, ExposureEffect, ExposureMode, TonemappingEffect } from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private _uberMaterial: Material;
  private _supportsPackedHDR: boolean;
  private _exposurePyramidFormat: TextureFormat | null;
  private _exposureHistoryFormat: TextureFormat | null;

  // Exposure
  private _exposureMaterial: Material;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];

  constructor(engine: Engine) {
    super(engine);
    this.event = PostProcessPassEvent.AfterUber - 1;

    const rhi = engine._hardwareRenderer;
    this._supportsPackedHDR = rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat);
    const supportsRG16F = rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16_SFloat);
    const supportsRGBA16F = rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat);
    const halfFloatFormat = supportsRGBA16F ? TextureFormat.R16G16B16A16_SFloat : null;
    this._exposurePyramidFormat = supportsRG16F ? TextureFormat.R16G16_SFloat : halfFloatFormat;
    this._exposureHistoryFormat = rhi.supportsRenderTargetColorFormat(TextureFormat.R32G32_SFloat)
      ? TextureFormat.R32G32_SFloat
      : halfFloatFormat;

    // Uber Material
    const uberMaterial = new Material(engine, Engine._builtinShaders.uber);
    uberMaterial.isGCIgnored = true;
    this._uberMaterial = uberMaterial;

    // Exposure Material
    const exposureMaterial = new Material(engine, Engine._builtinShaders.exposure);
    exposureMaterial.isGCIgnored = true;
    this._exposureMaterial = exposureMaterial;
    const exposureShaderData = exposureMaterial.shaderData;
    exposureShaderData.setVector4(ExposureEffect._paramsProp, new Vector4());
    exposureShaderData.setVector2(ExposureEffect._stepProp, new Vector2());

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

    const exposureBlend = postProcessManager.getBlendEffect(ExposureEffect);
    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    return Boolean(exposureBlend?.isValid() || bloomBlend?.isValid() || tonemappingBlend?.isValid());
  }

  /**
   * @inheritdoc
   */
  onRender(camera: Camera, srcTexture: Texture2D, destTarget: RenderTarget | null): void {
    const postProcessManager = camera.scene!.postProcessManager;
    const uberShaderData = this._uberMaterial.shaderData;
    const bloomShaderData = this._bloomMaterial.shaderData;
    const exposureBlend = postProcessManager.getBlendEffect(ExposureEffect);
    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);

    const exposureEnabled = exposureBlend?.isValid() ?? false;
    let exposureScale = 1;
    let exposureTexture: Texture2D | null = null;
    if (
      exposureEnabled &&
      exposureBlend.mode.value === ExposureMode.Automatic &&
      this._exposurePyramidFormat !== null &&
      this._exposureHistoryFormat !== null
    ) {
      exposureTexture = this._setupExposure(exposureBlend, camera, srcTexture);
    } else {
      camera._renderPipeline._releaseExposureRenderTargets();
      if (exposureEnabled) {
        exposureScale = Math.pow(2, exposureBlend.compensation.value);
      }
    }
    this._applyExposure(uberShaderData, exposureEnabled, exposureScale, exposureTexture);

    if (bloomBlend?.isValid()) {
      this._applyExposure(bloomShaderData, exposureEnabled, exposureScale, exposureTexture);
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
    // Clear transient texture bindings on the shared materials.
    uberShaderData.setTexture(ExposureEffect._exposureTextureProp, null);
    bloomShaderData.setTexture(ExposureEffect._exposureTextureProp, null);
    uberShaderData.setTexture(BloomEffect._dirtTextureProp, null);
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onDestroy() {
    super._onDestroy();
    this._releaseBloomRenderTargets(0);
    this._uberMaterial.destroy();
    this._exposureMaterial.destroy();
    this._bloomMaterial.destroy();
  }

  private _setupExposure(exposureBlend: ExposureEffect, camera: Camera, srcTexture: Texture2D): Texture2D {
    const { engine, _renderPipeline: pipeline } = camera;
    const pool = engine._renderTargetPool;
    const { frameCount, deltaTime } = engine.time;
    const historyFrame = pipeline._exposureHistoryFrame;
    const resetHistory = historyFrame === -1;
    const dt = historyFrame === frameCount ? 0 : Math.max(0, deltaTime);
    const { minEV, maxEV, speedUp, speedDown, compensation } = exposureBlend;
    const exposureMaterial = this._exposureMaterial;
    const shaderData = exposureMaterial.shaderData;
    const exposureParams = shaderData.getVector4(ExposureEffect._paramsProp);
    exposureParams.set(
      Math.min(minEV.value, maxEV.value),
      Math.max(minEV.value, maxEV.value),
      resetHistory ? -1 : speedUp.value * dt,
      resetHistory ? -1 : speedDown.value * dt
    );
    shaderData.setFloat(ExposureEffect._compensationProp, compensation.value);

    const step = shaderData.getVector2(ExposureEffect._stepProp);
    const pyramidFormat = this._exposurePyramidFormat!;
    let width = Math.max(1, (srcTexture.width + 3) >> 2);
    let height = Math.max(1, (srcTexture.height + 3) >> 2);
    let currentRenderTarget = this._allocateExposureRenderTarget(
      width,
      height,
      pyramidFormat,
      TextureFilterMode.Bilinear
    );
    step.set(0.25 / width, 0.25 / height);
    // Luminance extract
    Blitter.blitTexture(engine, srcTexture, currentRenderTarget, 0, undefined, exposureMaterial, 0);

    const downsampleCount = Math.ceil(Math.log2(Math.max(width, height)) / 2);
    for (let i = 0; i < downsampleCount; i++) {
      width = Math.max(1, (width + 3) >> 2);
      height = Math.max(1, (height + 3) >> 2);
      const nextRenderTarget = this._allocateExposureRenderTarget(
        width,
        height,
        pyramidFormat,
        TextureFilterMode.Bilinear
      );
      step.set(0.25 / width, 0.25 / height);
      // Luminance downsample
      Blitter.blitTexture(
        engine,
        currentRenderTarget.getColorTexture(0) as Texture2D,
        nextRenderTarget,
        0,
        undefined,
        exposureMaterial,
        1
      );
      pool.freeRenderTarget(currentRenderTarget);
      currentRenderTarget = nextRenderTarget;
    }

    const historyFormat = this._exposureHistoryFormat!;
    pipeline._exposureRenderTarget ??= this._allocateExposureRenderTarget(1, 1, historyFormat, TextureFilterMode.Point);
    pipeline._exposureSwapRenderTarget ??= this._allocateExposureRenderTarget(
      1,
      1,
      historyFormat,
      TextureFilterMode.Point
    );
    const historyRenderTarget = pipeline._exposureRenderTarget;
    const swapRenderTarget = pipeline._exposureSwapRenderTarget;
    const historyTexture = resetHistory
      ? engine._basicResources.whiteTexture2D
      : historyRenderTarget.getColorTexture(0);
    shaderData.setTexture(ExposureEffect._historyTextureProp, historyTexture);
    // Exposure adapt
    Blitter.blitTexture(
      engine,
      currentRenderTarget.getColorTexture(0) as Texture2D,
      swapRenderTarget,
      0,
      undefined,
      exposureMaterial,
      2
    );
    shaderData.setTexture(ExposureEffect._historyTextureProp, null);
    pool.freeRenderTarget(currentRenderTarget);

    pipeline._exposureRenderTarget = swapRenderTarget;
    pipeline._exposureSwapRenderTarget = historyRenderTarget;
    pipeline._exposureHistoryFrame = frameCount;
    return swapRenderTarget.getColorTexture(0) as Texture2D;
  }

  private _allocateExposureRenderTarget(
    width: number,
    height: number,
    format: TextureFormat,
    filterMode: TextureFilterMode
  ): RenderTarget {
    return this.engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      format,
      null,
      false,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      filterMode
    );
  }

  private _applyExposure(
    shaderData: ShaderData,
    enabled: boolean,
    exposureScale: number,
    exposureTexture: Texture2D | null
  ): void {
    this._setMacro(shaderData, ExposureEffect._enableMacro, enabled);
    this._setMacro(shaderData, ExposureEffect._autoMacro, exposureTexture !== null);
    if (exposureTexture) {
      shaderData.setTexture(ExposureEffect._exposureTextureProp, exposureTexture);
    } else if (enabled) {
      shaderData.setFloat(ExposureEffect._exposureProp, exposureScale);
    }
  }

  private _setMacro(shaderData: ShaderData, macro: ShaderMacro, enabled: boolean): void {
    if (enabled) {
      shaderData.enableMacro(macro);
    } else {
      shaderData.disableMacro(macro);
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
}
