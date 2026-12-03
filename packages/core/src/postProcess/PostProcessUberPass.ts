import { Color, MathUtil, Matrix, Vector2, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { BackgroundMode } from "../enums/BackgroundMode";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { BloomDownScaleMode, BloomEffect, ColorGradingEffect, TonemappingEffect } from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";
import { computeWhiteBalanceMatrix } from "./WhiteBalance";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private _uberMaterial: Material;
  private _whiteBalanceTemperature = 0;
  private _whiteBalanceTint = 0;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];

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
    uberShaderData.setVector2(ColorGradingEffect._colorGradingParams, new Vector2());
    uberShaderData.setMatrix(ColorGradingEffect._whiteBalanceMatrixProp, new Matrix());
    uberShaderData.setVector4(ColorGradingEffect._gradingClearProp, new Vector4());
    uberShaderData.setVector2(ColorGradingEffect._gradingClearAlphaRangeProp, new Vector2());
  }

  /** @inheritdoc */
  override isValid(postProcessManager: PostProcessManager): boolean {
    if (!this.isActive) {
      return false;
    }

    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const gradingBlend = postProcessManager.getBlendEffect(ColorGradingEffect);
    return bloomBlend?.isValid() || gradingBlend?.isValid() || tonemappingBlend?.isValid();
  }

  /**
   * @inheritdoc
   */
  onRender(camera: Camera, srcTexture: Texture2D, destTarget: RenderTarget): void {
    const postProcessManager = camera.scene!.postProcessManager;
    const uberShaderData = this._uberMaterial.shaderData;
    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);

    if (bloomBlend?.isValid()) {
      this._setupBloom(bloomBlend, camera, srcTexture);
      uberShaderData.enableMacro(BloomEffect._enableMacro);
    } else {
      uberShaderData.disableMacro(BloomEffect._enableMacro);
      uberShaderData.setTexture(BloomEffect._bloomTextureProp, null);
      this._releaseBloomRenderTargets(0);
    }

    this._setupColorGrading(postProcessManager.getBlendEffect(ColorGradingEffect), camera, srcTexture.format);
    if (tonemappingBlend?.isValid()) {
      uberShaderData.enableMacro("TONEMAPPING_MODE", tonemappingBlend.mode.value.toString());
      uberShaderData.enableMacro(TonemappingEffect._enableMacro);
    } else {
      uberShaderData.disableMacro(TonemappingEffect._enableMacro);
    }
    const viewport = destTarget === camera.renderTarget ? camera.viewport : undefined;
    Blitter.blitTexture(camera.engine, srcTexture, destTarget, 0, viewport, this._uberMaterial, undefined);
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
  }

  private _setupColorGrading(blend: ColorGradingEffect | undefined, camera: Camera, sourceFormat: TextureFormat): void {
    const data = this._uberMaterial.shaderData;
    if (!blend?.isValid()) {
      data.disableMacro(ColorGradingEffect._enableMacro);
      return;
    }
    data.enableMacro(ColorGradingEffect._enableMacro);
    const { contrast, saturation, temperature, tint } = blend;
    data.getVector2(ColorGradingEffect._colorGradingParams).set(contrast.value, saturation.value);
    if (temperature.value !== this._whiteBalanceTemperature || tint.value !== this._whiteBalanceTint) {
      computeWhiteBalanceMatrix(
        temperature.value,
        tint.value,
        data.getMatrix(ColorGradingEffect._whiteBalanceMatrixProp)
      );
      this._whiteBalanceTemperature = temperature.value;
      this._whiteBalanceTint = tint.value;
    }

    const clear = data.getVector4(ColorGradingEffect._gradingClearProp);
    const clearAlphaRange = data.getVector2(ColorGradingEffect._gradingClearAlphaRangeProp);
    const background = camera.scene!.background;
    const { r, g, b, a } = background.solidColor;
    if (
      background.mode === BackgroundMode.SolidColor &&
      (camera.clearFlags & CameraClearFlags.Color) !== 0 &&
      a > 0 &&
      a < 1
    ) {
      clear.set(r * a, g * a, b * a, a);
      // Opacity stored in the scene texture can differ from the clear by half a storage step.
      let step = 0;
      if (sourceFormat === TextureFormat.R8G8B8A8_UNorm) {
        clear.x = MathUtil.clamp(clear.x, 0, 1);
        clear.y = MathUtil.clamp(clear.y, 0, 1);
        clear.z = MathUtil.clamp(clear.z, 0, 1);
        step = 1 / 255;
      } else if (sourceFormat === TextureFormat.R16G16B16A16_SFloat) {
        // Binary16 has 10 fraction bits and a minimum subnormal step of 2^-24.
        step = 2 ** Math.max(-24, Math.floor(Math.log2(a)) - 10);
      }
      clearAlphaRange.set(a - 0.5 * step, a + 0.5 * step);
    } else {
      clear.set(0, 0, 0, 0);
      clearAlphaRange.set(0, 0);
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
}
