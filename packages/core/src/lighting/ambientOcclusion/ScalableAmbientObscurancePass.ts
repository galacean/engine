import { Vector2, Vector4 } from "@galacean/engine-math";
import { Camera } from "../../Camera";
import { Engine } from "../../Engine";
import { Logger } from "../../base";
import { Material } from "../../material";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelinePass } from "../../RenderPipeline/PipelinePass";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import { RenderContext } from "../../RenderPipeline/RenderContext";
import { RenderBufferLoadAction } from "../../renderingHardwareInterface";
import { Shader, ShaderData, ShaderMacro, ShaderProperty } from "../../shader";
import {
  RenderTarget,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../../texture";
import { AmbientOcclusionQuality } from "../enums/AmbientOcclusionQuality";

/**
 * @internal
 * Scalable Ambient Obscurance render pass.
 */
export class ScalableAmbientObscurancePass extends PipelinePass<RenderTarget | null> {
  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_AMBIENT_OCCLUSION");

  private static _invRadiusSquaredProp = ShaderProperty.getByName("material_invRadiusSquared");
  private static _intensityProp = ShaderProperty.getByName("material_intensity");
  private static _projectionScaleRadiusProp = ShaderProperty.getByName("material_projectionScaleRadius");
  private static _biasProp = ShaderProperty.getByName("material_bias");
  private static _minHorizonAngleSineSquaredProp = ShaderProperty.getByName("material_minHorizonAngleSineSquared");
  private static _peak2Prop = ShaderProperty.getByName("material_peak2");
  private static _powerProp = ShaderProperty.getByName("material_power");
  private static _invProjScaleXYProp = ShaderProperty.getByName("material_invProjScaleXY");

  // Shader properties for bilateral blur
  private static _farPlaneOverEdgeDistanceProp = ShaderProperty.getByName("material_farPlaneOverEdgeDistance");
  private static _kernelProp = ShaderProperty.getByName("material_kernel");

  private readonly _shader: Shader;
  private _material: Material | null = null;
  private _saoRenderTarget: RenderTarget | null = null;
  private _blurRenderTarget: RenderTarget | null = null;
  private _hasAOTexture = false;
  private _warnedMissingDepth = false;

  private _aoSpiralSampleCount: number;
  private _blurStepPixels: number;
  private _invProjScaleXY = new Vector2();
  private _offsetX = new Vector4();
  private _offsetY = new Vector4();
  private _quality: AmbientOcclusionQuality;

  constructor(engine: Engine, shader: Shader) {
    super(engine);
    this._shader = shader;
  }

  prepare(camera: Camera, depthPassEnabled: boolean): void {
    if (depthPassEnabled) {
      this._warnedMissingDepth = false;
      camera.shaderData.enableMacro(ScalableAmbientObscurancePass._enableMacro);
    } else {
      camera.shaderData.disableMacro(ScalableAmbientObscurancePass._enableMacro);
      if (!this._warnedMissingDepth) {
        this._warnedMissingDepth = true;
        Logger.warn("Camera.enableAmbientOcclusion requires DepthTextureMode.PrePass. Skipping ambient occlusion.");
      }
    }
  }

  override onRender(
    context: RenderContext,
    depthRenderTarget: RenderTarget | null,
    cubeFace?: TextureCubeFace,
    mipLevel = 0
  ): void {
    const { camera } = context;
    if (!camera.enableAmbientOcclusion || !depthRenderTarget) return;

    const { engine } = this;
    const { ambientOcclusion } = camera.scene!;
    const { intensity, quality, radius } = ambientOcclusion;
    // Clear the binding on recovery even if a blur draw fails before the final texture is bound.
    this._hasAOTexture = true;
    if (cubeFace !== undefined || mipLevel !== 0 || !Number.isFinite(intensity) || intensity <= 0) {
      // Keep the Forward variant stable without drawing AO for this view.
      camera.shaderData.setTexture(Camera._cameraAOTextureProperty, engine._basicResources.whiteTexture2D);
      return;
    }

    if (!this._material) {
      this._material = new Material(engine, this._shader);
      this._material._addReferCount(1);
    }

    const material = this._material;
    const { shaderData } = material;
    const { pixelViewport } = camera;
    const { width, height } = pixelViewport;
    const { projectionMatrix } = context;
    const projectionScaleX = projectionMatrix.elements[0];
    const projectionScaleY = context.flipProjection ? -projectionMatrix.elements[5] : projectionMatrix.elements[5];

    // For a typical projection matrix in column-major order:
    // projection[0][0] is at index 0 (X scaling)
    // projection[1][1] is at index 5 (Y scaling)
    // The inverse values we need are:
    const invProjectionScaleX = 1.0 / projectionScaleX;
    const invProjectionScaleY = 1.0 / projectionScaleY;

    const invProjScaleXY = this._invProjScaleXY.set(invProjectionScaleX * 2.0, invProjectionScaleY * 2.0);
    shaderData.setVector2(ScalableAmbientObscurancePass._invProjScaleXYProp, invProjScaleXY);

    this._updateBlurKernel(shaderData, quality);
    shaderData.enableMacro("SSAO_QUALITY", quality.toString());

    const peak = 0.1 * radius;
    const scaledIntensity = (2 * Math.PI * peak * intensity) / this._aoSpiralSampleCount;
    shaderData.setFloat(ScalableAmbientObscurancePass._invRadiusSquaredProp, 1.0 / (radius * radius));
    shaderData.setFloat(ScalableAmbientObscurancePass._intensityProp, scaledIntensity);
    shaderData.setFloat(ScalableAmbientObscurancePass._powerProp, ambientOcclusion.power * 2.0);
    shaderData.setFloat(ScalableAmbientObscurancePass._biasProp, ambientOcclusion.bias);
    shaderData.setFloat(ScalableAmbientObscurancePass._peak2Prop, peak * peak);
    shaderData.setFloat(
      ScalableAmbientObscurancePass._minHorizonAngleSineSquaredProp,
      Math.pow(Math.sin(ambientOcclusion.minHorizonAngle), 2.0)
    );

    const projectionScale = Math.min(
      0.5 * projectionScaleX * pixelViewport.width,
      0.5 * projectionScaleY * pixelViewport.height
    );
    const farPlaneOverEdgeDistance = -camera.farClipPlane / ambientOcclusion.bilateralThreshold;
    shaderData.setFloat(ScalableAmbientObscurancePass._projectionScaleRadiusProp, radius * projectionScale);
    shaderData.setFloat(ScalableAmbientObscurancePass._farPlaneOverEdgeDistanceProp, farPlaneOverEdgeDistance);

    const saoTarget = (this._saoRenderTarget = this._allocateTarget(width, height));

    // Draw ambient occlusion texture
    const sourceTexture = <Texture2D>depthRenderTarget.depthTexture;
    Blitter._blitTexture(
      engine,
      sourceTexture,
      saoTarget,
      0,
      PipelineUtils.defaultViewport,
      material,
      0,
      undefined,
      RenderBufferLoadAction.DontCare
    );

    // Horizontal blur, saoRenderTarget -> blurRenderTarget
    const blurTarget = (this._blurRenderTarget = this._allocateTarget(width, height));
    const saoTexture = <Texture2D>saoTarget.getColorTexture();
    const offsetX = this._offsetX.set(1, 1, this._blurStepPixels / saoTexture.width, 0);
    Blitter._blitTexture(
      engine,
      saoTexture,
      blurTarget,
      0,
      PipelineUtils.defaultViewport,
      material,
      1,
      offsetX,
      RenderBufferLoadAction.DontCare
    );

    // Vertical blur, blurRenderTarget -> saoRenderTarget
    const horizontalBlur = <Texture2D>blurTarget.getColorTexture();
    const offsetY = this._offsetY.set(1, 1, 0, this._blurStepPixels / saoTexture.height);
    Blitter._blitTexture(
      engine,
      horizontalBlur,
      saoTarget,
      0,
      PipelineUtils.defaultViewport,
      material,
      1,
      offsetY,
      RenderBufferLoadAction.DontCare
    );

    // Only the final AO texture is needed by the Forward draws.
    engine._renderTargetPool.freeRenderTarget(blurTarget);
    this._blurRenderTarget = null;
    camera.shaderData.setTexture(Camera._cameraAOTextureProperty, saoTexture);
  }

  release(camera: Camera): void {
    if (!this._hasAOTexture) return;

    camera.shaderData.setTexture(Camera._cameraAOTextureProperty, null);
    if (this._blurRenderTarget) {
      this.engine._renderTargetPool.freeRenderTarget(this._blurRenderTarget);
      this._blurRenderTarget = null;
    }
    if (this._saoRenderTarget) {
      this.engine._renderTargetPool.freeRenderTarget(this._saoRenderTarget);
      this._saoRenderTarget = null;
    }
    this._hasAOTexture = false;
  }

  destroy(camera: Camera): void {
    this.release(camera);
    this._material?.destroy(true);
    this._material = null;
  }

  private _allocateTarget(width: number, height: number): RenderTarget {
    return this.engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      TextureFormat.R8G8B8_UNorm,
      null,
      false,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
  }

  private _updateBlurKernel(blurShaderData: ShaderData, quality: AmbientOcclusionQuality): void {
    if (quality === this._quality) {
      return;
    }

    let aoSpiralSampleCount: number;
    let blurStepPixels: number;
    let blurStandardDeviation: number;
    let blurKernelTaps: number;

    switch (quality) {
      case AmbientOcclusionQuality.Low:
        aoSpiralSampleCount = 7;
        // spiralTurns = 3;
        blurStepPixels = 4.0;
        blurStandardDeviation = 8.0 / blurStepPixels;
        blurKernelTaps = (23 + 1) / blurStepPixels - 1;
        break;
      case AmbientOcclusionQuality.Medium:
        aoSpiralSampleCount = 11;
        // spiralTurns = 6;
        blurStepPixels = 2.0;
        blurStandardDeviation = 8.0 / blurStepPixels;
        blurKernelTaps = (23 + 1) / blurStepPixels - 1;
        break;
      case AmbientOcclusionQuality.High:
        aoSpiralSampleCount = 16;
        // spiralTurns = 7;
        blurStepPixels = 1.0;
        blurStandardDeviation = 6.0 / blurStepPixels;
        blurKernelTaps = (23 + 1) / blurStepPixels - 1;
        break;
    }
    this._aoSpiralSampleCount = aoSpiralSampleCount;
    this._blurStepPixels = blurStepPixels;

    const kernelMaxSize = 12;
    const gaussianKernel = new Float32Array(kernelMaxSize);
    const variance = 2.0 * blurStandardDeviation * blurStandardDeviation;
    for (let i = 0, n = (blurKernelTaps + 1) / 2.0; i < n; i++) {
      gaussianKernel[i] = Math.exp(-(i * i) / variance);
    }
    for (let i = aoSpiralSampleCount; i < kernelMaxSize; i++) {
      gaussianKernel[i] = 0.0;
    }

    blurShaderData.setFloatArray(ScalableAmbientObscurancePass._kernelProp, gaussianKernel);
    this._quality = quality;
  }
}
