import { BoundingSphere, Matrix, Vector3, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import type { Engine } from "../Engine";
import { Blitter } from "../RenderPipeline/Blitter";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import type { RenderContext } from "../RenderPipeline/RenderContext";
import { Logger } from "../base/Logger";
import type { DirectLight } from "../lighting/DirectLight";
import { Material } from "../material/Material";
import { RenderBufferLoadAction, RenderBufferStoreAction } from "../renderingHardwareInterface";
import { Shader } from "../shader/Shader";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderProperty } from "../shader/ShaderProperty";
import { ShadowType } from "../shadow/enum/ShadowType";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import type { Fog } from "./Fog";
import { FogMode } from "./enums/FogMode";
import { FogVolumetricQuality } from "./enums/FogVolumetricQuality";

const MAX_LOCAL_LIGHTS = 4;
const LOW_MAX_HEIGHT = 270;
const RADIAL_FINE_DECAY = 0.96;
const RADIAL_COARSE_DECAY = Math.pow(RADIAL_FINE_DECAY, 8);

/**
 * @internal
 * Physical 3D volumetric fog & light scattering render pass
 * (runs after CopyAfterOpaque, before OpaqueTexture, Transparent, and PostProcess).
 */
export class FogVolumetricPass {
  private static _qualityHighMacro = ShaderMacro.getByName("FOG_VL_QUALITY_HIGH");
  private static _directLightMacro = ShaderMacro.getByName("FOG_VL_DIRECT_LIGHT");
  private static _localLightsMacro = ShaderMacro.getByName("FOG_VL_LOCAL_LIGHTS");
  private static _useDepthMacro = ShaderMacro.getByName("FOG_VL_USE_DEPTH");

  private static _invViewProjMatProp = ShaderProperty.getByName("material_InvViewProjMat");
  private static _volumetricParamsProp = ShaderProperty.getByName("material_VolumetricParams");
  private static _sunDirGProp = ShaderProperty.getByName("material_SunDirG");
  private static _sunScatterColorProp = ShaderProperty.getByName("material_SunScatterColor");
  private static _sunScreenPosProp = ShaderProperty.getByName("material_SunScreenPos");
  private static _radialParamsProp = ShaderProperty.getByName("material_RadialParams");

  private static _lightCountsProp = ShaderProperty.getByName("material_VLLightCounts");
  private static _pointPosRangeProp = ShaderProperty.getByName("material_VLPointPosRange");
  private static _pointColorProp = ShaderProperty.getByName("material_VLPointColor");
  private static _spotPosRangeProp = ShaderProperty.getByName("material_VLSpotPosRange");
  private static _spotDirCosProp = ShaderProperty.getByName("material_VLSpotDirCos");
  private static _spotColorPenProp = ShaderProperty.getByName("material_VLSpotColorPen");
  private static _spotBoundsProp = ShaderProperty.getByName("material_VLSpotBounds");

  private readonly _engine: Engine;
  private readonly _material: Material;

  private _rtA: RenderTarget | null = null;
  private _rtB: RenderTarget | null = null;

  private _invViewProjMat = new Matrix();
  private _viewProjMat = new Matrix();
  private _volumetricParams = new Vector4();
  private _sunDirG = new Vector4();
  private _sunScatterColor = new Vector4();
  private _sunScreenPos = new Vector4();
  private _radialParams = new Vector4();
  private _blurOffset = new Vector4();
  private _sourceScaleOffset = new Vector4();
  private _lightCounts = new Vector4();
  private _cameraScreenParams = new Vector4();
  private _cameraVolParams = new Vector4();

  private _tempVec3 = new Vector3();
  private _tempVec4 = new Vector4();
  private _tempSphere = new BoundingSphere();

  private _pointPosRange = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _pointColor = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotPosRange = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotDirCos = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotColorPen = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotBounds = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _pointCount = 0;
  private _spotCount = 0;

  private _appliedHighQuality = false;
  private _appliedDirectLight = false;
  private _appliedLocalLights = false;
  private _appliedUseDepth = false;

  private _depthWarned = false;
  private _shadowWarned = false;
  private _formatWarned = false;

  constructor(engine: Engine, shader: Shader) {
    this._engine = engine;
    const material = new Material(engine, shader);
    material._addReferCount(1);
    this._material = material;
  }

  /**
   * Executes the global 3D volumetric fog & light scattering pass when active and preconditions are met.
   * @returns `true` if the pass drew into `colorTarget` (caller should restore render target state).
   */
  onRender(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    depthReady: boolean,
    flipProjection: boolean,
    targetMipLevel: number = 0
  ): boolean {
    const camera = context.camera;
    const scene = camera.scene!;
    const fog = scene.environment.fog;
    const sunlight = scene._lightManager._sunlight;

    this._clearTransparentBindings(camera);

    const isGlobalVolumetric = fog.mode === FogMode.Volumetric && fog.density > 0 && fog.volumetricMaxDistance > 0;
    if (!isGlobalVolumetric) {
      this.release(camera);
      return false;
    }

    if (fog.volumetricQuality === FogVolumetricQuality.Low) {
      const drew =
        fog.scatteringIntensity > 0 &&
        this._renderLow(context, colorTarget, colorViewport, depthReady, sunlight, targetMipLevel);
      if (!drew) {
        this.release(camera);
      }
      return drew;
    }

    return this._render3D(context, colorTarget, colorViewport, depthReady, flipProjection, sunlight, targetMipLevel);
  }

  release(camera?: Camera): void {
    if (camera) {
      this._clearTransparentBindings(camera);
    }
    const pool = this._engine._renderTargetPool;
    pool.freeRenderTarget(this._rtA);
    pool.freeRenderTarget(this._rtB);
    this._rtA = null;
    this._rtB = null;
  }

  destroy(camera?: Camera): void {
    this.release(camera);
    this._material.destroy(true);
  }

  private _clearTransparentBindings(camera: Camera): void {
    const shaderData = camera.shaderData;
    shaderData.setTexture(Camera._cameraVolumetricFogTextureProperty, null);
    shaderData.setVector4(Camera._cameraVolumetricScreenParamsProperty, this._cameraScreenParams.set(0, 0, 0, 0));
  }

  private _renderLow(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    depthReady: boolean,
    sunlight: DirectLight | null,
    targetMipLevel: number
  ): boolean {
    if (!sunlight || sunlight.volumetricScatteringIntensity <= 0) {
      return false;
    }

    const colorTexture = colorTarget?.getColorTexture(0);
    if (!(colorTexture instanceof Texture2D)) {
      return false;
    }

    const camera = context.camera;
    const fog = camera.scene!.environment.fog;
    const sunDir = sunlight.direction;
    const toSun = this._tempVec3.set(-sunDir.x, -sunDir.y, -sunDir.z);
    toSun.normalize();

    const camForward = camera.entity.transform.worldForward;
    const forwardDot = Vector3.dot(toSun, camForward);
    if (forwardDot <= 0) {
      return false;
    }
    const forwardT = Math.min(forwardDot / 0.25, 1);
    const forwardFade = forwardT * forwardT * (3 - 2 * forwardT);

    const viewProj = this._viewProjMat;
    Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, viewProj);
    Matrix.invert(viewProj, this._invViewProjMat);

    const camPos = camera.entity.transform.worldPosition;
    const clip = this._tempVec4.set(camPos.x + toSun.x * 1000, camPos.y + toSun.y * 1000, camPos.z + toSun.z * 1000, 1);
    Vector4.transform(clip, viewProj, clip);
    if (clip.w <= 1e-4) {
      return false;
    }
    const sunU = (clip.x / clip.w) * 0.5 + 0.5;
    const sunV = 0.5 - (clip.y / clip.w) * 0.5;

    const engine = this._engine;
    const rhi = engine._hardwareRenderer;
    const targetW = colorTarget ? Math.max(1, colorTarget.width >> targetMipLevel) : engine.canvas.width;
    const targetH = colorTarget ? Math.max(1, colorTarget.height >> targetMipLevel) : engine.canvas.height;
    const vx = Math.max(0, Math.min(targetW, Math.trunc(colorViewport.x * targetW)));
    const vy = Math.max(0, Math.min(targetH, Math.trunc(colorViewport.y * targetH)));
    const vw = Math.max(1, Math.min(targetW - vx, Math.trunc(colorViewport.z * targetW)));
    const vh = Math.max(1, Math.min(targetH - vy, Math.trunc(colorViewport.w * targetH)));
    let lowW = Math.max(16, Math.round(vw * 0.25));
    let lowH = Math.max(16, Math.round(vh * 0.25));
    if (lowH > LOW_MAX_HEIGHT) {
      lowW = Math.max(16, Math.round((lowW * LOW_MAX_HEIGHT) / lowH));
      lowH = LOW_MAX_HEIGHT;
    }

    const format = rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
      ? TextureFormat.R11G11B10_UFloat
      : TextureFormat.R8G8B8A8_UNorm;
    this._ensurePingPongTargets(lowW, lowH, format, TextureFilterMode.Bilinear);

    // Resolve color only (within the active viewport rect) so Low god-rays neither duplicate depth resolve nor overwrite outside-viewport depth
    rhi.finishRenderTarget(colorTarget, RenderBufferStoreAction.StoreAndResolve, RenderBufferStoreAction.Store);

    const { shaderData } = this._material;
    this._syncMacro(FogVolumetricPass._useDepthMacro, depthReady, "_appliedUseDepth");

    const densityScale = 1 - Math.exp(-fog.density * fog.volumetricMaxDistance);
    const scale = fog.scatteringIntensity * sunlight.volumetricScatteringIntensity * densityScale * forwardFade;
    const { color: sunColor } = sunlight;
    const { scatteringAlbedo: albedo } = fog;

    shaderData.setMatrix(FogVolumetricPass._invViewProjMatProp, this._invViewProjMat);
    shaderData.setVector4(
      FogVolumetricPass._sunScreenPosProp,
      this._sunScreenPos.set(sunU, sunV, vw / Math.max(vh, 1), 0)
    );
    shaderData.setVector4(
      FogVolumetricPass._sunDirGProp,
      this._sunDirG.set(toSun.x, toSun.y, toSun.z, fog.scatteringAnisotropy)
    );
    shaderData.setVector4(
      FogVolumetricPass._sunScatterColorProp,
      this._sunScatterColor.set(
        sunColor.r * albedo.r * scale,
        sunColor.g * albedo.g * scale,
        sunColor.b * albedo.b * scale,
        1
      )
    );

    const rtA = this._rtA!;
    const rtB = this._rtB!;
    const material = this._material;

    Blitter._blitTexture(
      engine,
      colorTexture,
      rtA,
      targetMipLevel,
      PipelineUtils.defaultViewport,
      material,
      0,
      this._sourceScaleOffset.set(vw / targetW, vh / targetH, vx / targetW, vy / targetH),
      RenderBufferLoadAction.DontCare
    );

    shaderData.setVector4(
      FogVolumetricPass._radialParamsProp,
      this._radialParams.set(1 / 8, RADIAL_COARSE_DECAY, 0.85, 0)
    );
    Blitter._blitTexture(
      engine,
      <Texture2D>rtA.getColorTexture(0),
      rtB,
      0,
      PipelineUtils.defaultViewport,
      material,
      1,
      undefined,
      RenderBufferLoadAction.DontCare
    );

    shaderData.setVector4(
      FogVolumetricPass._radialParamsProp,
      this._radialParams.set(1 / 64, RADIAL_FINE_DECAY, 0.85, 0)
    );
    Blitter._blitTexture(
      engine,
      <Texture2D>rtB.getColorTexture(0),
      rtA,
      0,
      PipelineUtils.defaultViewport,
      material,
      1,
      undefined,
      RenderBufferLoadAction.DontCare
    );

    Blitter._blitTexture(
      engine,
      <Texture2D>rtA.getColorTexture(0),
      colorTarget,
      0,
      colorViewport,
      material,
      2,
      undefined,
      RenderBufferLoadAction.Load,
      targetMipLevel
    );

    return true;
  }

  private _render3D(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    depthReady: boolean,
    flipProjection: boolean,
    sunlight: DirectLight | null,
    targetMipLevel: number
  ): boolean {
    const camera = context.camera;
    const scene = camera.scene!;
    const fog = scene.environment.fog;

    const wantDirect = !!sunlight && sunlight.volumetricScatteringIntensity > 0;
    this._packLocalLights(camera, fog);
    const pointCount = this._pointCount;
    const spotCount = this._spotCount;
    const hasLocalLights = pointCount > 0 || spotCount > 0;

    const wantGlobalExtinction = fog.maxOpacity > 0;
    const wantGlobalScatter = fog.scatteringIntensity > 0 && (wantDirect || hasLocalLights);

    // Legal empty combination: silently skip with zero cost and zero warnings
    if (!wantGlobalExtinction && !wantGlobalScatter) {
      this.release(camera);
      return false;
    }

    if (!depthReady) {
      if (!this._depthWarned) {
        this._depthWarned = true;
        Logger.warn(
          "FogMode.Volumetric (Medium/High) requires an available depth texture (DepthTextureMode.PrePass or DepthTextureMode.CopyAfterOpaque); skipping volumetric fog pass."
        );
      }
      this.release(camera);
      return false;
    }
    this._depthWarned = false;

    const hasShadows = scene.castShadows && !!sunlight && sunlight.shadowType !== ShadowType.None;
    let useDirect = false;

    if (wantDirect && fog.scatteringIntensity > 0) {
      if (hasShadows) {
        useDirect = true;
        this._shadowWarned = false;
      } else if (!this._shadowWarned) {
        this._shadowWarned = true;
        Logger.warn(
          "Directional volumetric light in Medium/High quality requires scene.castShadows = true and shadowType != ShadowType.None on the sun DirectLight; skipping directional shafts."
        );
      }
    } else {
      this._shadowWarned = false;
    }

    const activeGlobal = wantGlobalExtinction || (fog.scatteringIntensity > 0 && (useDirect || hasLocalLights));
    if (!activeGlobal) {
      this.release(camera);
      return false;
    }

    const engine = this._engine;
    const rhi = engine._hardwareRenderer;
    const needTransmittance = fog.maxOpacity > 0;
    let format: TextureFormat | null = null;
    if (!needTransmittance && rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)) {
      format = TextureFormat.R11G11B10_UFloat;
    } else if (rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      format = TextureFormat.R16G16B16A16_SFloat;
    }
    if (format === null) {
      if (!this._formatWarned) {
        this._formatWarned = true;
        Logger.warn(
          "FogMode.Volumetric (Medium/High) requires half-float render target support; skipping volumetric pass."
        );
      }
      this.release(camera);
      return false;
    }
    this._formatWarned = false;

    const isHigh = fog.volumetricQuality === FogVolumetricQuality.High;
    const scaleFactor = isHigh ? 0.5 : 0.25;
    const targetW = colorTarget ? Math.max(1, colorTarget.width >> targetMipLevel) : engine.canvas.width;
    const targetH = colorTarget ? Math.max(1, colorTarget.height >> targetMipLevel) : engine.canvas.height;
    const rectW = Math.max(colorViewport.z * targetW, 1);
    const rectH = Math.max(colorViewport.w * targetH, 1);
    const lowW = Math.max(16, Math.round(rectW * scaleFactor));
    const lowH = Math.max(16, Math.round(rectH * scaleFactor));
    this._ensurePingPongTargets(lowW, lowH, format, TextureFilterMode.Point);

    Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, this._viewProjMat);
    Matrix.invert(this._viewProjMat, this._invViewProjMat);

    const { shaderData } = this._material;
    this._syncMacro(FogVolumetricPass._qualityHighMacro, isHigh, "_appliedHighQuality");
    this._syncMacro(FogVolumetricPass._directLightMacro, useDirect, "_appliedDirectLight");
    this._syncMacro(FogVolumetricPass._localLightsMacro, hasLocalLights, "_appliedLocalLights");

    const effectiveMaxDist = Math.min(fog.volumetricMaxDistance, camera.farClipPlane);
    shaderData.setMatrix(FogVolumetricPass._invViewProjMatProp, this._invViewProjMat);
    shaderData.setVector4(
      FogVolumetricPass._volumetricParamsProp,
      this._volumetricParams.set(effectiveMaxDist, fog.scatteringAnisotropy, fog.scatteringIntensity, 0)
    );

    if (useDirect && sunlight) {
      const sunDir = sunlight.direction;
      const toSun = this._tempVec3.set(-sunDir.x, -sunDir.y, -sunDir.z).normalize();
      const { color: sunColor } = sunlight;
      const { scatteringAlbedo: albedo } = fog;
      const globalScale = fog.scatteringIntensity * sunlight.volumetricScatteringIntensity;
      shaderData.setVector4(
        FogVolumetricPass._sunDirGProp,
        this._sunDirG.set(toSun.x, toSun.y, toSun.z, fog.scatteringAnisotropy)
      );
      shaderData.setVector4(
        FogVolumetricPass._sunScatterColorProp,
        this._sunScatterColor.set(
          sunColor.r * albedo.r * globalScale,
          sunColor.g * albedo.g * globalScale,
          sunColor.b * albedo.b * globalScale,
          1
        )
      );
    } else {
      shaderData.setVector4(FogVolumetricPass._sunScatterColorProp, this._sunScatterColor.set(0, 0, 0, 0));
    }

    if (hasLocalLights) {
      shaderData.setVector4(FogVolumetricPass._lightCountsProp, this._lightCounts.set(pointCount, spotCount, 0, 0));
      shaderData.setFloatArray(FogVolumetricPass._pointPosRangeProp, this._pointPosRange);
      shaderData.setFloatArray(FogVolumetricPass._pointColorProp, this._pointColor);
      shaderData.setFloatArray(FogVolumetricPass._spotPosRangeProp, this._spotPosRange);
      shaderData.setFloatArray(FogVolumetricPass._spotDirCosProp, this._spotDirCos);
      shaderData.setFloatArray(FogVolumetricPass._spotColorPenProp, this._spotColorPen);
      shaderData.setFloatArray(FogVolumetricPass._spotBoundsProp, this._spotBounds);
    }

    const rtA = this._rtA!;
    const rtB = this._rtB!;
    const rtATex = <Texture2D>rtA.getColorTexture(0);
    const rtBTex = <Texture2D>rtB.getColorTexture(0);
    const material = this._material;

    // Enforce Point sampling during bilateral passes to prevent cross-depth halo bleeding
    rtATex.filterMode = TextureFilterMode.Point;
    rtBTex.filterMode = TextureFilterMode.Point;

    // Pass 3: Unified 3D raymarch -> RGBA16F(inScatter.rgb, transmittance) or R11G11B10F(inScatter.rgb)
    Blitter._blitTexture(
      engine,
      engine._basicResources.whiteTexture2D,
      rtA,
      0,
      PipelineUtils.defaultViewport,
      material,
      3,
      undefined,
      RenderBufferLoadAction.DontCare
    );

    let filteredTex: Texture2D;
    if (isHigh) {
      // High: two-pass separable 7-tap Cauchy bilateral blur (rtA -> rtB -> rtA)
      Blitter._blitTexture(
        engine,
        rtATex,
        rtB,
        0,
        PipelineUtils.defaultViewport,
        material,
        4,
        this._blurOffset.set(1, 1, 1 / lowW, 0),
        RenderBufferLoadAction.DontCare
      );
      Blitter._blitTexture(
        engine,
        rtBTex,
        rtA,
        0,
        PipelineUtils.defaultViewport,
        material,
        4,
        this._blurOffset.set(1, 1, 0, 1 / lowH),
        RenderBufferLoadAction.DontCare
      );
      filteredTex = rtATex;
    } else {
      // Medium (TBDR mobile default): single-pass 13-tap radius-2 Cauchy bilateral diamond (rtA -> rtB)
      Blitter._blitTexture(
        engine,
        rtATex,
        rtB,
        0,
        PipelineUtils.defaultViewport,
        material,
        4,
        this._blurOffset.set(1, 1, 1 / lowW, 1 / lowH),
        RenderBufferLoadAction.DontCare
      );
      filteredTex = rtBTex;
    }

    // Pass 5: 4-tap depth-aware bilateral upsample & premultiplied-transmittance composite onto colorTarget
    Blitter._blitTexture(
      engine,
      filteredTex,
      colorTarget,
      0,
      colorViewport,
      material,
      5,
      undefined,
      RenderBufferLoadAction.Load,
      targetMipLevel
    );

    // Switch published volumetric texture to Bilinear for smooth transparent pass sampling
    filteredTex.filterMode = TextureFilterMode.Bilinear;

    // Publish volumetric buffer on camera.shaderData for the transparent pass
    const rectX = colorViewport.x * targetW;
    const rectY = colorViewport.y * targetH;

    const camShaderData = camera.shaderData;
    camShaderData.setTexture(Camera._cameraVolumetricFogTextureProperty, filteredTex);
    camShaderData.setVector4(
      Camera._cameraVolumetricScreenParamsProperty,
      this._cameraScreenParams.set(1 / rectW, 1 / rectH, -rectX / rectW, -rectY / rectH)
    );
    camShaderData.setVector4(
      Camera._cameraVolumetricParamsProperty,
      this._cameraVolParams.set(
        effectiveMaxDist,
        camera.nearClipPlane,
        camera.farClipPlane,
        flipProjection ? 1 : -1
      )
    );

    return true;
  }

  private _packLocalLights(camera: Camera, fog: Fog): void {
    const lightManager = camera.scene!._lightManager;
    const { scatteringAlbedo: albedo, scatteringIntensity: globalScale } = fog;
    const enableCull = camera.enableFrustumCulling;
    const frustum = camera._frustum;
    const sphere = this._tempSphere;

    let pointCount = 0;
    const pointLights = lightManager._pointLights;
    for (let i = 0, n = pointLights.length; i < n && pointCount < MAX_LOCAL_LIGHTS; i++) {
      const light = pointLights.get(i);
      const vIntensity = light.volumetricScatteringIntensity;
      if (vIntensity <= 0) continue;

      const pos = light.position;
      const dist = light.distance;
      const isFiniteRange = Number.isFinite(dist);
      if (enableCull && isFiniteRange) {
        sphere.center.copyFrom(pos);
        sphere.radius = dist;
        if (!frustum.intersectsSphere(sphere)) continue;
      }

      const o = pointCount * 4;
      const scale = globalScale * vIntensity;
      const { color } = light;
      this._pointPosRange[o] = pos.x;
      this._pointPosRange[o + 1] = pos.y;
      this._pointPosRange[o + 2] = pos.z;
      this._pointPosRange[o + 3] = isFiniteRange ? dist : 0;

      this._pointColor[o] = color.r * albedo.r * scale;
      this._pointColor[o + 1] = color.g * albedo.g * scale;
      this._pointColor[o + 2] = color.b * albedo.b * scale;
      this._pointColor[o + 3] = 0;
      pointCount++;
    }

    let spotCount = 0;
    const spotLights = lightManager._spotLights;
    for (let i = 0, n = spotLights.length; i < n && spotCount < MAX_LOCAL_LIGHTS; i++) {
      const light = spotLights.get(i);
      const vIntensity = light.volumetricScatteringIntensity;
      if (vIntensity <= 0) continue;

      const pos = light.position;
      const dir = light.direction;
      const dist = light.distance;
      const isFiniteRange = Number.isFinite(dist);
      const outerAngle = Math.min(Math.max(light.angle + light.penumbra, 0), Math.PI);

      let boundX = pos.x;
      let boundY = pos.y;
      let boundZ = pos.z;
      let boundR = 0;
      if (isFiniteRange) {
        if (outerAngle < Math.PI * 0.25) {
          const r = dist / (2 * Math.cos(outerAngle));
          boundX = pos.x + dir.x * r;
          boundY = pos.y + dir.y * r;
          boundZ = pos.z + dir.z * r;
          boundR = r;
        } else if (outerAngle < Math.PI * 0.5) {
          const offset = dist * Math.cos(outerAngle);
          boundX = pos.x + dir.x * offset;
          boundY = pos.y + dir.y * offset;
          boundZ = pos.z + dir.z * offset;
          boundR = dist * Math.sin(outerAngle);
        } else {
          boundR = dist;
        }

        if (enableCull) {
          sphere.center.set(boundX, boundY, boundZ);
          sphere.radius = boundR;
          if (!frustum.intersectsSphere(sphere)) continue;
        }
      }

      const o = spotCount * 4;
      const scale = globalScale * vIntensity;
      const { color } = light;
      const angleCos = Math.cos(light.angle);
      const penumbraCos = Math.cos(outerAngle);

      this._spotPosRange[o] = pos.x;
      this._spotPosRange[o + 1] = pos.y;
      this._spotPosRange[o + 2] = pos.z;
      this._spotPosRange[o + 3] = isFiniteRange ? dist : 0;

      this._spotDirCos[o] = dir.x;
      this._spotDirCos[o + 1] = dir.y;
      this._spotDirCos[o + 2] = dir.z;
      this._spotDirCos[o + 3] = angleCos;

      this._spotColorPen[o] = color.r * albedo.r * scale;
      this._spotColorPen[o + 1] = color.g * albedo.g * scale;
      this._spotColorPen[o + 2] = color.b * albedo.b * scale;
      this._spotColorPen[o + 3] = penumbraCos;

      this._spotBounds[o] = boundX;
      this._spotBounds[o + 1] = boundY;
      this._spotBounds[o + 2] = boundZ;
      this._spotBounds[o + 3] = boundR;
      spotCount++;
    }

    this._pointCount = pointCount;
    this._spotCount = spotCount;
  }

  private _ensurePingPongTargets(
    width: number,
    height: number,
    format: TextureFormat,
    filterMode: TextureFilterMode
  ): void {
    const engine = this._engine;
    this._rtA = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      this._rtA,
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
    this._rtB = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      this._rtB,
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

  private _syncMacro(
    macro: ShaderMacro,
    enabled: boolean,
    flag: "_appliedHighQuality" | "_appliedDirectLight" | "_appliedLocalLights" | "_appliedUseDepth"
  ): void {
    if (this[flag] !== enabled) {
      this[flag] = enabled;
      if (enabled) {
        this._material.shaderData.enableMacro(macro);
      } else {
        this._material.shaderData.disableMacro(macro);
      }
    }
  }
}
