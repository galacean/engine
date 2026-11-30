import { Color, MathUtil, Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { ShaderMacro, ShaderProperty } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { BloomDownScaleMode, BloomEffect, ColorGradingEffect, TonemappingEffect } from "./effects";
import { PostProcessManager } from "./PostProcessManager";
import { PostProcessPass, PostProcessPassEvent } from "./PostProcessPass";
import { computeWhiteBalanceMatrix } from "./WhiteBalance";

export class PostProcessUberPass extends PostProcessPass {
  static readonly UBER_SHADER_NAME = "PostProcess/Uber";

  private static readonly _colorGradingMacro = ShaderMacro.getByName("ENABLE_EFFECT_COLOR_GRADING");
  private static readonly _colorGradingParams = ShaderProperty.getByName("material_ColorGradingParams");
  private static readonly _whiteBalanceMatrixProp = ShaderProperty.getByName("material_WhiteBalanceMatrix");
  private static readonly _gradingSurfaceProp = ShaderProperty.getByName("material_GradingSurface");
  private static readonly _gradingSurfaceBloomProp = ShaderProperty.getByName("material_GradingSurfaceBloom");
  private static readonly _gradingBackdropProp = ShaderProperty.getByName("material_GradingBackdrop");

  private _uberMaterial: Material;

  // Bloom
  private _bloomMaterial: Material;
  private _mipRT: RenderTarget[] = [];
  private _surfaceBloomMip: RenderTarget | null = null;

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
    uberShaderData.setMatrix(PostProcessUberPass._whiteBalanceMatrixProp, new Matrix());
    uberShaderData.setColor(PostProcessUberPass._gradingBackdropProp, new Color());
    uberShaderData.setVector4(PostProcessUberPass._colorGradingParams, new Vector4(1, 1, 1, 0));
  }

  /** @inheritdoc */
  override isValid(postProcessManager: PostProcessManager): boolean {
    if (!this.isActive) {
      return false;
    }

    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const colorGradingBlend = postProcessManager.getBlendEffect(ColorGradingEffect);
    return bloomBlend?.isValid() || tonemappingBlend?.isValid() || colorGradingBlend?.isValid();
  }

  /**
   * @inheritdoc
   */
  onRender(camera: Camera, srcTexture: Texture2D, destTarget: RenderTarget): void {
    const postProcessManager = camera.scene!.postProcessManager;
    const uberShaderData = this._uberMaterial.shaderData;
    const bloomBlend = postProcessManager.getBlendEffect(BloomEffect);
    const tonemappingBlend = postProcessManager.getBlendEffect(TonemappingEffect);
    const colorGradingBlend = postProcessManager.getBlendEffect(ColorGradingEffect);

    const surface = this._setupColorGrading(colorGradingBlend, camera, srcTexture);
    try {
      if (bloomBlend?.isValid()) {
        this._setupBloom(bloomBlend, camera, srcTexture, surface);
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
      const viewport = destTarget === camera.renderTarget ? camera.viewport : undefined;
      Blitter.blitTexture(camera.engine, srcTexture, destTarget, 0, viewport, this._uberMaterial, undefined);
    } finally {
      if (surface) {
        uberShaderData.setTexture(PostProcessUberPass._gradingSurfaceProp, null);
        uberShaderData.setTexture(PostProcessUberPass._gradingSurfaceBloomProp, null);
      }
      if (this._surfaceBloomMip) {
        camera.engine._renderTargetPool.freeRenderTarget(this._surfaceBloomMip);
        this._surfaceBloomMip = null;
      }
    }
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onDestroy() {
    super._onDestroy();
    this._releaseBloomRenderTargets(0);
    if (this._surfaceBloomMip) this.engine._renderTargetPool.freeRenderTarget(this._surfaceBloomMip);
    this._uberMaterial.destroy();
    this._bloomMaterial.destroy();
  }

  private _setupColorGrading(
    blend: ColorGradingEffect | undefined,
    camera: Camera,
    source: Texture2D
  ): Texture2D | null {
    const data = this._uberMaterial.shaderData;
    data.disableMacro("GRADING_SURFACE");
    if (!blend?.isValid()) {
      data.disableMacro(PostProcessUberPass._colorGradingMacro);
      return null;
    }
    data.enableMacro(PostProcessUberPass._colorGradingMacro);

    const { postExposure, temperature, tint, contrast, saturation } = blend;
    const gradingParams = data.getVector4(PostProcessUberPass._colorGradingParams);
    gradingParams.set(2 ** postExposure.value, 1 + contrast.value / 100, 1 + saturation.value / 100, 0);
    computeWhiteBalanceMatrix(
      temperature.value,
      tint.value,
      data.getMatrix(PostProcessUberPass._whiteBalanceMatrixProp)
    );

    return contrast.value === 0 ? null : this._setupGradingSurface(camera, source);
  }

  private _setupGradingSurface(camera: Camera, source: Texture2D): Texture2D | null {
    const data = this._uberMaterial.shaderData;
    const firstPass = camera.engine._getActivePostProcessPasses()[0];
    const surface = firstPass === this ? camera._renderPipeline._getGradingSurface(source) : null;
    if (surface === source) return null; // All forward color was written by surfaces.
    const backdrop = data.getColor(PostProcessUberPass._gradingBackdropProp);
    if (surface instanceof Texture2D) {
      data.enableMacro("GRADING_SURFACE", "1");
      data.setTexture(PostProcessUberPass._gradingSurfaceProp, surface);
      backdrop.copyFrom(camera.scene!.background.solidColor);
      return surface;
    }
    // A solid clear is a known backdrop. After a custom pass or a framebuffer load, grade the composite over black.
    data.enableMacro("GRADING_SURFACE", "0");
    if (surface) backdrop.copyFrom(surface);
    else backdrop.set(0, 0, 0, 0);
    return null;
  }

  private _setupBloom(bloomBlend: BloomEffect, camera: Camera, srcTexture: Texture2D, surface: Texture2D | null) {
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

    const mip0 = mipRT[0];
    this._renderBloomPyramid(srcTexture, mip0);
    if (surface) {
      // Both images reuse the working mips. Only their finished first levels are needed by Uber.
      const surfaceMip = engine._renderTargetPool.allocateColorTargetLike(mip0, null, 1);
      this._surfaceBloomMip = surfaceMip;
      this._renderBloomPyramid(surface, surfaceMip);
      uberShaderData.setTexture(PostProcessUberPass._gradingSurfaceBloomProp, surfaceMip.getColorTexture(0));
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
    uberShaderData.setTexture(BloomEffect._bloomTextureProp, mip0.getColorTexture(0));
    if (highQualityFiltering.value) {
      uberShaderData
        .getVector4(BloomEffect._bloomTexelSizeProp)
        .set(1 / mip0.width, 1 / mip0.height, mip0.width, mip0.height);
    }
  }

  private _renderBloomPyramid(srcTexture: Texture2D, firstMip: RenderTarget): void {
    const engine = this.engine;
    const bloomMaterial = this._bloomMaterial;
    const mipRT = this._mipRT;
    const mipCount = mipRT.length;
    // Prefilter
    Blitter.blitTexture(engine, srcTexture, firstMip, undefined, undefined, bloomMaterial, 0);

    // Progressive single-pass 5x5 9-tap downsample pyramid (Castaño 2013)
    for (let i = 1; i < mipCount; i++) {
      Blitter.blitTexture(
        engine,
        <Texture2D>(i === 1 ? firstMip : mipRT[i - 1]).getColorTexture(0),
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
        i === 0 ? firstMip : mipRT[i],
        undefined,
        undefined,
        bloomMaterial,
        2
      );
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
