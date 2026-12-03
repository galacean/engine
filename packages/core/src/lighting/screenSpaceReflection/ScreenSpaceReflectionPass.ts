import { Matrix, Vector3, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { Engine } from "../../Engine";
import { EngineEventType } from "../../EngineEventType";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import { Material } from "../../material/Material";
import { Shader, ShaderMacro, ShaderProperty } from "../../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../../texture";
import { ScreenSpaceReflectionResolution } from "../enums/ScreenSpaceReflectionResolution";

// Discard cached history after long unrendered gaps (e.g. paused/disabled camera) where the scene likely changed.
const MAX_HISTORY_FRAME_GAP = 30;
const HALF_MAX_STEPS = 16;
const FULL_MAX_STEPS = 24;
const HALF_MAX_COLOR_MIP = 5;
const FULL_MAX_COLOR_MIP = 6;
const PROJECTION_COMPAT_EPS = 1e-5;

enum SSRRuntimeState {
  Disabled = "disabled",
  Skipped = "skipped",
  WarmupColor = "warmup-color",
  Active = "active",
  ContextLost = "context-lost"
}

enum SSRShaderPass {
  BuildLinearDepth = 0,
  Trace = 1,
  CaptureColor = 2
}

/**
 * @internal
 * Single-track 3-pass screen-space reflection pass consuming the shared `DepthNormalsRoughness` prepass.
 */
export class ScreenSpaceReflectionPass {
  private static readonly _cameraSSRProp = ShaderProperty.getByName("camera_SSRTexture");
  private static readonly _destTexelSizeProp = ShaderProperty.getByName("material_SSRDestTexelSize");
  private static readonly _invProjMatProp = ShaderProperty.getByName("material_SSRInvProjMat");
  private static readonly _prevVPMatProp = ShaderProperty.getByName("material_SSRPrevVPMat");
  private static readonly _prevViewZRowProp = ShaderProperty.getByName("material_SSRPrevViewZRow");
  private static readonly _prevLinearDepthProp = ShaderProperty.getByName("material_SSRPrevLinearDepthTexture");
  private static readonly _prevColorPyramidProp = ShaderProperty.getByName("material_SSRPrevColorPyramidTexture");
  private static readonly _traceSettingsProp = ShaderProperty.getByName("material_SSRTraceSettings");
  private static readonly _traceParamsProp = ShaderProperty.getByName("material_SSRTraceParams");
  private static readonly _downsampleDepthMacro = ShaderMacro.getByName("SSR_DOWNSAMPLE_FROM_FULL_DEPTH");
  private static readonly _colorFullResMacro = ShaderMacro.getByName("SSR_COLOR_PYRAMID_FULL_RES");

  private readonly _engine: Engine;
  private readonly _camera: Camera;
  private readonly _material: Material;

  private readonly _currentVPMat = new Matrix();
  private readonly _currentViewZRow = new Vector4();
  private readonly _prevVPMat = new Matrix();
  private readonly _prevViewZRow = new Vector4();
  private readonly _invProjMat = new Matrix();
  private readonly _destTexelSize = new Vector4();
  private readonly _scaleOffset = new Vector4();
  private readonly _traceSettings = new Vector4();
  private readonly _traceParams = new Vector3();

  private _state: SSRRuntimeState = SSRRuntimeState.Disabled;
  private _prevColorPyramidRT: RenderTarget | null = null;
  private readonly _linearDepthRT: [RenderTarget | null, RenderTarget | null] = [null, null];
  private _traceOutRT: RenderTarget | null = null;
  private _linearDepthPingPongIndex: 0 | 1 = 0;
  private _lastFrameCount: number = -1;

  private _width: number = 0;
  private _height: number = 0;
  private _isHDR: boolean = false;
  private _isFullRes: boolean = false;
  private _ssrColorFormat: TextureFormat = TextureFormat.R16G16B16A16_SFloat;

  private _lastIsOrthographic: boolean = false;
  private _lastNearClip: number = 0;
  private _lastFarClip: number = 0;
  private _lastIsHDR: boolean = false;
  private _lastViewportWidth: number = 0;
  private _lastViewportHeight: number = 0;

  private readonly _onDeviceLost = (): void => {
    if (this._state !== SSRRuntimeState.Disabled) {
      this._deactivate(SSRRuntimeState.ContextLost);
    }
  };

  constructor(camera: Camera, shader: Shader) {
    const engine = camera.engine;
    this._engine = engine;
    this._camera = camera;

    const material = new Material(engine, shader);
    material._addReferCount(1);
    material.isGCIgnored = true;
    this._material = material;

    // Bind pre-allocated math containers once and mutate them in place per frame.
    const materialData = material.shaderData;
    materialData.setVector4(ScreenSpaceReflectionPass._destTexelSizeProp, this._destTexelSize);
    materialData.setMatrix(ScreenSpaceReflectionPass._invProjMatProp, this._invProjMat);
    materialData.setMatrix(ScreenSpaceReflectionPass._prevVPMatProp, this._prevVPMat);
    materialData.setVector4(ScreenSpaceReflectionPass._prevViewZRowProp, this._prevViewZRow);
    materialData.setVector4(ScreenSpaceReflectionPass._traceSettingsProp, this._traceSettings);
    materialData.setVector3(ScreenSpaceReflectionPass._traceParamsProp, this._traceParams);

    // Pre-bind fallback once so cameras with `CAMERA_ENABLE_SSR` sample `(0,0,0,0)` on warmup/skip frames.
    this.resetCameraBindings();
    engine.on(EngineEventType.DeviceLost, this._onDeviceLost);
  }

  onPrepare(
    context: RenderContext,
    isSubView: boolean,
    independentCanvasEnabled: boolean,
    hasDepthNormalsRoughness: boolean
  ): boolean {
    const camera = this._camera;
    if (!camera.enableScreenSpaceReflection) {
      this.onDisable();
      return false;
    }
    const engine = this._engine;
    if (engine._isDeviceLost) {
      return false;
    }

    // Missing DepthNormalsRoughness prerequisite, unsupported R16F linear depth, or zeroed parameters
    // silently enter Skipped while releasing persistent buffers, invalidating history, and keeping CAMERA_ENABLE_SSR stable.
    const settings = camera.scene!.screenSpaceReflection;
    const rhi = engine._hardwareRenderer;
    if (
      !hasDepthNormalsRoughness ||
      !settings._isValid() ||
      !rhi.supportsRenderTargetColorFormat(TextureFormat.R16_SFloat)
    ) {
      if (this._state !== SSRRuntimeState.Skipped || this._prevColorPyramidRT || this._linearDepthRT[0]) {
        this._deactivate(SSRRuntimeState.Skipped);
      }
      return false;
    }

    // Skip without wiping main-view history for sub-views, replacement shaders, non-2D render targets,
    // or direct-capture targets whose color attachment cannot be sampled as a float `sampler2D`.
    const customRT = camera.renderTarget;
    const customColorTex = customRT?.getColorTexture(0);
    if (
      isSubView ||
      context.replacementShader ||
      (customRT && !(customColorTex instanceof Texture2D)) ||
      (!independentCanvasEnabled &&
        (!(customColorTex instanceof Texture2D) || !isFloatSampleableColorFormat(customColorTex.format)))
    ) {
      return this._skipFrame();
    }

    // Custom projections whose depth/w terms diverge from `remapDepthBufferEyeDepth` (e.g. oblique clip planes)
    // cannot reconstruct eye depth accurately; release persistent buffers and fall back to IBL until compatible again.
    if (camera._isCustomProjectionMatrix && !isCompatibleCustomProjection(camera)) {
      if (this._state !== SSRRuntimeState.Skipped || this._prevColorPyramidRT || this._linearDepthRT[0]) {
        this._deactivate(SSRRuntimeState.Skipped);
      }
      return false;
    }

    const pixelViewport = camera.pixelViewport;
    const vpW = Math.trunc(pixelViewport.width);
    const vpH = Math.trunc(pixelViewport.height);
    if (!(vpW > 0 && vpH > 0)) {
      this.onHistoryInvalidated();
      return this._skipFrame();
    }

    const isHDR = independentCanvasEnabled ? camera._isInternalFormatHDR() : camera._isTargetFormatHDR();
    const isFull = settings.resolution === ScreenSpaceReflectionResolution.Full;
    const scale = isFull ? 1.0 : 0.5;
    this._isHDR = isHDR;
    this._isFullRes = isFull;
    this._width = Math.max(1, Math.floor(vpW * scale));
    this._height = Math.max(1, Math.floor(vpH * scale));

    this._ssrColorFormat = isHDR ? TextureFormat.R16G16B16A16_SFloat : TextureFormat.R8G8B8A8_UNorm;

    // Prefer R11G11B10_UFloat even in LDR when supported: avoids sRGB conversion overhead
    // and guarantees linear hardware mipmap filtering at 32 bpp.
    const colorFormat = rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
      ? TextureFormat.R11G11B10_UFloat
      : this._ssrColorFormat;
    const colorSRGB = colorFormat === TextureFormat.R8G8B8A8_UNorm;

    const frameCount = engine.time.frameCount;
    if (
      this._lastFrameCount !== -1 &&
      (frameCount < this._lastFrameCount ||
        frameCount - this._lastFrameCount > MAX_HISTORY_FRAME_GAP ||
        this._lastIsOrthographic !== camera.isOrthographic ||
        this._lastNearClip !== camera.nearClipPlane ||
        this._lastFarClip !== camera.farClipPlane ||
        this._lastIsHDR !== isHDR ||
        this._lastViewportWidth !== vpW ||
        this._lastViewportHeight !== vpH)
    ) {
      this.onHistoryInvalidated();
    }

    this._ensurePersistentResources(colorFormat, colorSRGB);

    if (this._lastFrameCount === -1) {
      this._state = SSRRuntimeState.WarmupColor;
      this.resetCameraBindings();
    } else {
      this._state = SSRRuntimeState.Active;
    }
    return true;
  }

  onPreForward(context: RenderContext, fullDepthTarget: RenderTarget): void {
    const engine = this._engine;
    const material = this._material;
    const materialData = material.shaderData;
    const width = this._width;
    const height = this._height;

    this._currentVPMat.copyFrom(context.viewProjectionMatrix);
    const ve = context.viewMatrix.elements;
    this._currentViewZRow.set(ve[2], ve[6], ve[10], ve[14]);

    // Pass 0: Build single-level linear eye depth into current ping-pong slot (even on WarmupColor for next-frame disocclusion).
    const currDepthIdx = this._linearDepthPingPongIndex;
    const depthRT = this._linearDepthRT[currDepthIdx]!;
    const fullDepthTex = fullDepthTarget.depthTexture as Texture2D;
    const needDownsample = Math.trunc(fullDepthTex.width) !== width || Math.trunc(fullDepthTex.height) !== height;
    if (needDownsample) {
      materialData.enableMacro(ScreenSpaceReflectionPass._downsampleDepthMacro);
      this._destTexelSize.set(1 / width, 1 / height, width, height);
    }
    Blitter.blitTexture(engine, fullDepthTex, depthRT, 0, undefined, material, SSRShaderPass.BuildLinearDepth);
    if (needDownsample) {
      materialData.disableMacro(ScreenSpaceReflectionPass._downsampleDepthMacro);
    }

    // Pass 1: Trace screen-space reflections against previous-frame linear depth and color pyramid.
    if (this._state !== SSRRuntimeState.WarmupColor) {
      const camera = context.camera;
      const settings = camera.scene!.screenSpaceReflection;
      const isFull = this._isFullRes;
      const maxSteps = isFull ? FULL_MAX_STEPS : HALF_MAX_STEPS;
      const maxColorMip = Math.min(
        isFull ? FULL_MAX_COLOR_MIP : HALF_MAX_COLOR_MIP,
        Math.floor(Math.log2(Math.min(width, height)))
      );

      this._invProjMat.copyFrom(camera._getInverseProjectionMatrix());
      if (context.flipProjection) {
        // (flipY * P)^-1 = P^-1 * flipY, which negates column 1 (indices 4..7) in column-major layout.
        const pe = this._invProjMat.elements;
        pe[4] = -pe[4];
        pe[5] = -pe[5];
        pe[6] = -pe[6];
        pe[7] = -pe[7];
      }

      const prevDepthIdx: 0 | 1 = currDepthIdx === 0 ? 1 : 0;
      const currDepthTex = depthRT.getColorTexture(0) as Texture2D;
      const prevDepthTex = this._linearDepthRT[prevDepthIdx]!.getColorTexture(0) as Texture2D;
      const prevColorTex = this._prevColorPyramidRT!.getColorTexture(0) as Texture2D;
      const traceOutRT = engine._renderTargetPool.allocateRenderTarget(
        width,
        height,
        this._ssrColorFormat,
        null,
        false,
        false,
        this._ssrColorFormat === TextureFormat.R8G8B8A8_UNorm,
        1,
        TextureWrapMode.Clamp,
        TextureFilterMode.Bilinear
      );
      this._traceOutRT = traceOutRT;

      this._traceSettings.set(settings.maxDistance, settings.thickness, settings.maxRoughness, settings.edgeFade);
      this._traceParams.set(settings.intensity, maxSteps, maxColorMip);
      materialData.setTexture(ScreenSpaceReflectionPass._prevLinearDepthProp, prevDepthTex);
      materialData.setTexture(ScreenSpaceReflectionPass._prevColorPyramidProp, prevColorTex);

      // Pass `currDepthTex` as Blitter source so `renderer_BlitTexture` / `renderer_texelSize` provide trace-res linear depth.
      Blitter.blitTexture(engine, currDepthTex, traceOutRT, 0, undefined, material, SSRShaderPass.Trace);
      this._setCameraTexture(traceOutRT.getColorTexture(0) as Texture2D);
    }

    this._linearDepthPingPongIndex = currDepthIdx === 0 ? 1 : 0;
  }

  onPostTransparent(resolvedColorTarget: RenderTarget, colorViewport: Vector4): void {
    const engine = this._engine;
    const srcColorTex = resolvedColorTarget.getColorTexture(0) as Texture2D;
    const colorRT = this._prevColorPyramidRT!;
    const colorTex = colorRT.getColorTexture(0) as Texture2D;
    const isFullRes = this._isFullRes;
    const material = this._material;
    const materialData = material.shaderData;

    if (isFullRes) {
      materialData.enableMacro(ScreenSpaceReflectionPass._colorFullResMacro);
    } else {
      this._destTexelSize.set(1 / this._width, 1 / this._height, this._width, this._height);
    }

    let scaleOffset: Vector4 | undefined;
    if (colorViewport !== PipelineUtils.defaultViewport) {
      // Quantize to integer pixels to match WebGL `gl.viewport` truncation and avoid split-screen cross-viewport bleed.
      const rtW = Math.trunc(srcColorTex.width);
      const rtH = Math.trunc(srcColorTex.height);
      const px = Math.max(0, Math.trunc(colorViewport.x * rtW));
      const py = Math.max(0, Math.trunc(colorViewport.y * rtH));
      const pw = Math.max(0, Math.min(rtW - px, Math.trunc(colorViewport.z * rtW)));
      const ph = Math.max(0, Math.min(rtH - py, Math.trunc(colorViewport.w * rtH)));
      this._scaleOffset.set(pw / rtW, ph / rtH, px / rtW, py / rtH);
      scaleOffset = this._scaleOffset;
    }

    // Pass 2: Capture prefiltered linear color history and generate hardware mip chain.
    Blitter.blitTexture(engine, srcColorTex, colorRT, 0, undefined, material, SSRShaderPass.CaptureColor, scaleOffset);
    if (isFullRes) {
      materialData.disableMacro(ScreenSpaceReflectionPass._colorFullResMacro);
    }
    colorTex.generateMipmaps();

    const camera = this._camera;
    const pixelViewport = camera.pixelViewport;
    this._prevVPMat.copyFrom(this._currentVPMat);
    this._prevViewZRow.copyFrom(this._currentViewZRow);
    this._lastFrameCount = engine.time.frameCount;
    this._lastIsOrthographic = camera.isOrthographic;
    this._lastNearClip = camera.nearClipPlane;
    this._lastFarClip = camera.farClipPlane;
    this._lastIsHDR = this._isHDR;
    this._lastViewportWidth = Math.trunc(pixelViewport.width);
    this._lastViewportHeight = Math.trunc(pixelViewport.height);
  }

  onFrameEnd(): void {
    if (this._state === SSRRuntimeState.WarmupColor) {
      return;
    }
    this.resetCameraBindings();
    this._releaseFrameResources();
  }

  onHistoryInvalidated(): void {
    this._linearDepthPingPongIndex = 0;
    this._lastFrameCount = -1;
  }

  resetCameraBindings(): void {
    this._setCameraTexture(this._engine._basicResources.transparentBlackTexture2D);
  }

  onDisable(): void {
    if (this._state === SSRRuntimeState.Disabled) {
      return;
    }
    this._deactivate(SSRRuntimeState.Disabled);
  }

  onDestroy(): void {
    this._engine.off(EngineEventType.DeviceLost, this._onDeviceLost);
    this._deactivate(SSRRuntimeState.Disabled, null);
    this._material._addReferCount(-1);
    this._material.destroy(true);
  }

  private _ensurePersistentResources(colorFormat: TextureFormat, colorSRGB: boolean): void {
    const colorMipmap = Math.max(this._width, this._height) > 1;
    const linearDepthRT = this._linearDepthRT;
    const colorChanged = !this._matchRT(this._prevColorPyramidRT, colorFormat, colorMipmap, colorSRGB);
    const depthChanged = !this._matchRT(linearDepthRT[0], TextureFormat.R16_SFloat, false, false);
    if (!colorChanged && !depthChanged) {
      return;
    }

    this._clearMaterialBindings();
    this.onHistoryInvalidated();

    if (colorChanged) {
      this._prevColorPyramidRT = destroyRT(this._prevColorPyramidRT);
      this._prevColorPyramidRT = this._createRT(colorFormat, TextureFilterMode.Trilinear, colorMipmap, colorSRGB);
    }
    if (depthChanged) {
      linearDepthRT[0] = destroyRT(linearDepthRT[0]);
      linearDepthRT[1] = destroyRT(linearDepthRT[1]);
      linearDepthRT[0] = this._createRT(TextureFormat.R16_SFloat, TextureFilterMode.Point, false, false);
      linearDepthRT[1] = this._createRT(TextureFormat.R16_SFloat, TextureFilterMode.Point, false, false);
    }
  }

  private _skipFrame(): false {
    this._state = SSRRuntimeState.Skipped;
    this.resetCameraBindings();
    return false;
  }

  private _deactivate(
    state: SSRRuntimeState,
    cameraBinding: Texture2D | null = this._engine._basicResources.transparentBlackTexture2D
  ): void {
    this._state = state;
    this._setCameraTexture(cameraBinding);
    this._releaseFrameResources();
    this._clearMaterialBindings();
    this.onHistoryInvalidated();
    this._prevColorPyramidRT = destroyRT(this._prevColorPyramidRT);
    const linearDepthRT = this._linearDepthRT;
    linearDepthRT[0] = destroyRT(linearDepthRT[0]);
    linearDepthRT[1] = destroyRT(linearDepthRT[1]);
  }

  private _releaseFrameResources(): void {
    const traceOutRT = this._traceOutRT;
    if (traceOutRT) {
      this._engine._renderTargetPool.freeRenderTarget(traceOutRT);
      this._traceOutRT = null;
    }
  }

  private _clearMaterialBindings(): void {
    const materialData = this._material.shaderData;
    materialData.setTexture(ScreenSpaceReflectionPass._prevColorPyramidProp, null);
    materialData.setTexture(ScreenSpaceReflectionPass._prevLinearDepthProp, null);
  }

  private _setCameraTexture(texture: Texture2D | null): void {
    const cameraShaderData = this._camera.shaderData;
    if (cameraShaderData.getTexture(ScreenSpaceReflectionPass._cameraSSRProp) !== texture) {
      cameraShaderData.setTexture(ScreenSpaceReflectionPass._cameraSSRProp, texture);
    }
  }

  private _createRT(format: TextureFormat, filter: TextureFilterMode, mipmap: boolean, isSRGB: boolean): RenderTarget {
    const engine = this._engine;
    const tex = new Texture2D(engine, this._width, this._height, format, mipmap, isSRGB);
    tex.wrapModeU = tex.wrapModeV = TextureWrapMode.Clamp;
    tex.filterMode = filter;
    tex._addReferCount(1);
    tex.isGCIgnored = true;

    const rt = new RenderTarget(engine, this._width, this._height, tex, null, 1);
    rt.autoGenerateMipmaps = false;
    rt._addReferCount(1);
    rt.isGCIgnored = true;
    return rt;
  }

  private _matchRT(rt: RenderTarget | null, format: TextureFormat, mipmap: boolean, isSRGB: boolean): boolean {
    const tex = rt?.getColorTexture(0);
    return (
      tex != null &&
      tex.width === this._width &&
      tex.height === this._height &&
      tex.format === format &&
      tex._mipmap === mipmap &&
      tex.isSRGBColorSpace === isSRGB
    );
  }
}

function destroyRT(rt: RenderTarget | null): null {
  if (!rt) {
    return null;
  }
  const color = rt.getColorTexture(0);
  // Destroy FBO wrapper before underlying texture so RenderTarget releases its own refCount first.
  rt._addReferCount(-1);
  rt.destroy(true);
  if (color) {
    color._addReferCount(-1);
    color.destroy(true);
  }
  return null;
}

function isFloatSampleableColorFormat(format: TextureFormat): boolean {
  switch (format) {
    case TextureFormat.R8_UNorm:
    case TextureFormat.R8G8_UNorm:
    case TextureFormat.R8G8B8_UNorm:
    case TextureFormat.R8G8B8A8_UNorm:
    case TextureFormat.R4G4B4A4_UNorm:
    case TextureFormat.R5G5B5A1_UNorm:
    case TextureFormat.R5G6B5_UNorm:
    case TextureFormat.R16_UNorm:
    case TextureFormat.R16_SFloat:
    case TextureFormat.R16G16_SFloat:
    case TextureFormat.R16G16B16A16_SFloat:
    case TextureFormat.R32_SFloat:
    case TextureFormat.R32G32_SFloat:
    case TextureFormat.R32G32B32A32_SFloat:
    case TextureFormat.R11G11B10_UFloat:
      return true;
    default:
      return false;
  }
}

function isCompatibleCustomProjection(camera: Camera): boolean {
  const near = camera.nearClipPlane;
  const far = camera.farClipPlane;
  const isOrtho = camera.isOrthographic;
  if (!(far > near) || (!isOrtho && !(near > 0)) || !Number.isFinite(near) || !Number.isFinite(far)) {
    return false;
  }

  const e = camera.projectionMatrix.elements;
  if (
    !(Math.abs(e[2]) <= PROJECTION_COMPAT_EPS) ||
    !(Math.abs(e[3]) <= PROJECTION_COMPAT_EPS) ||
    !(Math.abs(e[6]) <= PROJECTION_COMPAT_EPS) ||
    !(Math.abs(e[7]) <= PROJECTION_COMPAT_EPS)
  ) {
    return false;
  }

  const nf = 1 / (near - far);
  const expected10 = isOrtho ? 2 * nf : (far + near) * nf;
  const expected11 = isOrtho ? 0 : -1;
  const expected14 = isOrtho ? (far + near) * nf : 2 * far * near * nf;
  const expected15 = isOrtho ? 1 : 0;

  return (
    Math.abs(e[10] - expected10) <= PROJECTION_COMPAT_EPS * Math.max(1, Math.abs(expected10)) &&
    Math.abs(e[11] - expected11) <= PROJECTION_COMPAT_EPS &&
    Math.abs(e[14] - expected14) <= PROJECTION_COMPAT_EPS * Math.max(1, Math.abs(expected14)) &&
    Math.abs(e[15] - expected15) <= PROJECTION_COMPAT_EPS
  );
}
