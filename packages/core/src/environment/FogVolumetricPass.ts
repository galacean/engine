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
const MAX_LOCAL_VOLUMES = 8;
const LOW_MAX_HEIGHT = 270;
const RADIAL_FINE_DECAY = 0.96;
const RADIAL_COARSE_DECAY = Math.pow(RADIAL_FINE_DECAY, 8);

/**
 * @internal
 * Physical 3D volumetric fog, light shafts, and `LocalFogVolume` render pass
 * (Stage 5: after Opaque/Sky, before OpaqueTexture, Transparent, and PostProcess).
 */
export class FogVolumetricPass {
  private static _qualityHighMacro = ShaderMacro.getByName("FOG_VL_QUALITY_HIGH");
  private static _globalFogMacro = ShaderMacro.getByName("FOG_VL_GLOBAL_FOG");
  private static _directLightMacro = ShaderMacro.getByName("FOG_VL_DIRECT_LIGHT");
  private static _directShadowMacro = ShaderMacro.getByName("FOG_VL_DIRECT_SHADOW");
  private static _localLightsMacro = ShaderMacro.getByName("FOG_VL_LOCAL_LIGHTS");
  private static _localVolumesMacro = ShaderMacro.getByName("FOG_VL_LOCAL_VOLUMES");
  private static _useDepthMacro = ShaderMacro.getByName("FOG_VL_USE_DEPTH");
  private static _cloudShadowMacro = ShaderMacro.getByName("SCENE_CLOUD_SHADOW");

  private static _invViewProjMatProp = ShaderProperty.getByName("material_InvViewProjMat");
  private static _volumetricParamsProp = ShaderProperty.getByName("material_VolumetricParams");
  private static _sunDirGProp = ShaderProperty.getByName("material_SunDirG");
  private static _sunScatterColorProp = ShaderProperty.getByName("material_SunScatterColor");
  private static _sunBaseColorProp = ShaderProperty.getByName("material_SunBaseColor");
  private static _sunScreenPosProp = ShaderProperty.getByName("material_SunScreenPos");
  private static _radialParamsProp = ShaderProperty.getByName("material_RadialParams");

  private static _lightCountsProp = ShaderProperty.getByName("material_VLLightCounts");
  private static _pointPosRangeProp = ShaderProperty.getByName("material_VLPointPosRange");
  private static _pointColorProp = ShaderProperty.getByName("material_VLPointColor");
  private static _pointBaseColorProp = ShaderProperty.getByName("material_VLPointBaseColor");
  private static _spotPosRangeProp = ShaderProperty.getByName("material_VLSpotPosRange");
  private static _spotDirCosProp = ShaderProperty.getByName("material_VLSpotDirCos");
  private static _spotColorPenProp = ShaderProperty.getByName("material_VLSpotColorPen");
  private static _spotBaseColorProp = ShaderProperty.getByName("material_VLSpotBaseColor");
  private static _spotBoundsProp = ShaderProperty.getByName("material_VLSpotBounds");

  private static _lfvCountProp = ShaderProperty.getByName("material_LFVCount");
  private static _lfvRow0Prop = ShaderProperty.getByName("material_LFVRow0");
  private static _lfvRow1Prop = ShaderProperty.getByName("material_LFVRow1");
  private static _lfvRow2Prop = ShaderProperty.getByName("material_LFVRow2");
  private static _lfvColorDensityProp = ShaderProperty.getByName("material_LFVColorDensity");
  private static _lfvParamsProp = ShaderProperty.getByName("material_LFVParams");
  private static _lfvBoundsProp = ShaderProperty.getByName("material_LFVBounds");

  private readonly _engine: Engine;
  private readonly _material: Material;

  private _rtA: RenderTarget | null = null;
  private _rtB: RenderTarget | null = null;

  private _invViewProjMat = new Matrix();
  private _viewProjMat = new Matrix();
  private _volumetricParams = new Vector4();
  private _sunDirG = new Vector4();
  private _sunScatterColor = new Vector4();
  private _sunBaseColor = new Vector4();
  private _sunScreenPos = new Vector4();
  private _radialParams = new Vector4();
  private _blurOffset = new Vector4();
  private _lightCounts = new Vector4();
  private _cameraScreenParams = new Vector4();
  private _cameraVolParams = new Vector4();

  private _tempVec3 = new Vector3();
  private _tempVec4 = new Vector4();
  private _tempSphere = new BoundingSphere();
  private _tempMat = new Matrix();

  private _pointPosRange = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _pointColor = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _pointBaseColor = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotPosRange = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotDirCos = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotColorPen = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotBaseColor = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _spotBounds = new Float32Array(MAX_LOCAL_LIGHTS * 4);
  private _pointCount = 0;
  private _spotCount = 0;

  private _lfvRow0 = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvRow1 = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvRow2 = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvColorDensity = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvParams = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvBounds = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvTransparentParams = new Float32Array(MAX_LOCAL_VOLUMES * 4);
  private _lfvCount = 0;

  private _appliedHighQuality = false;
  private _appliedGlobalFog = false;
  private _appliedDirectLight = false;
  private _appliedDirectShadow = false;
  private _appliedLocalLights = false;
  private _appliedLocalVolumes = false;
  private _appliedUseDepth = false;

  private _depthWarned = false;
  private _localDepthWarned = false;
  private _shadowWarned = false;
  private _formatWarned = false;

  constructor(engine: Engine, shader: Shader) {
    this._engine = engine;
    const material = new Material(engine, shader);
    material._addReferCount(1);
    this._material = material;
  }

  /**
   * Executes the volumetric fog & `LocalFogVolume` pass when active and preconditions are met.
   * @returns `true` if the pass drew into `colorTarget` (caller should restore render target state).
   */
  onRender(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    depthPassEnabled: boolean,
    flipProjection: boolean
  ): boolean {
    const camera = context.camera;
    const scene = camera.scene!;
    const fog = scene.environment.fog;
    const sunlight = scene._lightManager._sunlight;

    this._clearTransparentBindings(camera);

    const hasVisibleVolumes = scene.environment._hasVisibleLocalFogVolumes(camera);
    const isGlobalVolumetric = fog.mode === FogMode.Volumetric && fog.density > 0 && fog.volumetricMaxDistance > 0;

    let drew = false;
    if (isGlobalVolumetric && fog.volumetricQuality === FogVolumetricQuality.Low) {
      if (fog.scatteringIntensity > 0) {
        drew = this._renderLow(context, colorTarget, colorViewport, depthPassEnabled, sunlight);
      }
      if (hasVisibleVolumes) {
        drew =
          this._render3D(context, colorTarget, colorViewport, depthPassEnabled, flipProjection, sunlight, false) ||
          drew;
      } else if (!drew) {
        this.release(camera);
      }
      return drew;
    }

    if (isGlobalVolumetric || hasVisibleVolumes) {
      return this._render3D(
        context,
        colorTarget,
        colorViewport,
        depthPassEnabled,
        flipProjection,
        sunlight,
        isGlobalVolumetric
      );
    }

    this.release(camera);
    return false;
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
    shaderData.setFloat(Camera._cameraLFVCountProperty, 0);
  }

  private _renderLow(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    depthPassEnabled: boolean,
    sunlight: DirectLight | null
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
    const { width: vpW, height: vpH } = camera.pixelViewport;
    let lowW = Math.max(16, Math.round(vpW * 0.25));
    let lowH = Math.max(16, Math.round(vpH * 0.25));
    if (lowH > LOW_MAX_HEIGHT) {
      lowW = Math.max(16, Math.round((lowW * LOW_MAX_HEIGHT) / lowH));
      lowH = LOW_MAX_HEIGHT;
    }

    const format = rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
      ? TextureFormat.R11G11B10_UFloat
      : TextureFormat.R8G8B8A8_UNorm;
    this._ensurePingPongTargets(lowW, lowH, format, TextureFilterMode.Bilinear);

    rhi.finishRenderTarget(
      colorTarget,
      RenderBufferStoreAction.StoreAndResolve,
      RenderBufferStoreAction.StoreAndResolve
    );

    const { shaderData } = this._material;
    this._syncMacro(FogVolumetricPass._useDepthMacro, depthPassEnabled, "_appliedUseDepth");

    const densityScale = 1 - Math.exp(-fog.density * fog.volumetricMaxDistance);
    const scale = fog.scatteringIntensity * sunlight.volumetricScatteringIntensity * densityScale * forwardFade;
    const { color: sunColor } = sunlight;
    const { scatteringAlbedo: albedo } = fog;

    shaderData.setMatrix(FogVolumetricPass._invViewProjMatProp, this._invViewProjMat);
    shaderData.setVector4(
      FogVolumetricPass._sunScreenPosProp,
      this._sunScreenPos.set(sunU, sunV, vpW / Math.max(vpH, 1), 0)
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
      0,
      PipelineUtils.defaultViewport,
      material,
      0,
      undefined,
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
      RenderBufferLoadAction.Load
    );

    return true;
  }

  private _render3D(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    depthPassEnabled: boolean,
    flipProjection: boolean,
    sunlight: DirectLight | null,
    includeGlobalFog: boolean
  ): boolean {
    const camera = context.camera;
    const scene = camera.scene!;
    const fog = scene.environment.fog;

    this._packLocalVolumes(camera);
    const lfvCount = this._lfvCount;
    const hasLocalVolumes = lfvCount > 0;

    const wantDirect = !!sunlight && sunlight.volumetricScatteringIntensity > 0;
    this._packLocalLights(camera, fog);
    const pointCount = this._pointCount;
    const spotCount = this._spotCount;
    const hasLocalLights = pointCount > 0 || spotCount > 0;

    const wantGlobalExtinction = includeGlobalFog && fog.maxOpacity > 0;
    const wantGlobalScatter = includeGlobalFog && fog.scatteringIntensity > 0 && (wantDirect || hasLocalLights);
    const wantGlobal = wantGlobalExtinction || wantGlobalScatter;

    // Legal empty combination: silently skip with zero cost and zero warnings
    if (!wantGlobal && !hasLocalVolumes) {
      this.release(camera);
      return false;
    }

    if (!depthPassEnabled) {
      if (wantGlobal && !this._depthWarned) {
        this._depthWarned = true;
        Logger.warn(
          "FogMode.Volumetric (Medium/High) requires camera.depthTextureMode = DepthTextureMode.PrePass; skipping volumetric fog pass."
        );
      } else if (!wantGlobal && hasLocalVolumes && !this._localDepthWarned) {
        this._localDepthWarned = true;
        Logger.warn(
          "LocalFogVolume requires camera.depthTextureMode = DepthTextureMode.PrePass; skipping local fog volumes."
        );
      }
      this.release(camera);
      return false;
    }
    this._depthWarned = false;
    this._localDepthWarned = false;

    const hasShadows = scene.castShadows && !!sunlight && sunlight.shadowType !== ShadowType.None;
    const hasCloudShadow = camera.shaderData._macroCollection.isEnable(FogVolumetricPass._cloudShadowMacro);
    let useDirectShadow = false;
    let useDirect = false;

    if (wantDirect) {
      if (hasShadows || hasCloudShadow) {
        useDirect = true;
        useDirectShadow = hasShadows;
        this._shadowWarned = false;
      } else {
        // Directional shafts in global Medium/High require CSM shadows or volumetric cloud shadows
        if (includeGlobalFog && fog.scatteringIntensity > 0) {
          if (!this._shadowWarned) {
            this._shadowWarned = true;
            Logger.warn(
              "Directional volumetric light in Medium/High quality requires scene.castShadows = true and shadowType != ShadowType.None on the sun DirectLight; skipping directional shafts."
            );
          }
        }
        // Standalone LocalFogVolumes can still receive unshadowed directional illumination
        useDirect = hasLocalVolumes;
      }
    } else {
      this._shadowWarned = false;
    }

    const activeGlobal =
      wantGlobalExtinction ||
      (includeGlobalFog &&
        fog.scatteringIntensity > 0 &&
        (useDirectShadow || (wantDirect && hasCloudShadow) || hasLocalLights));
    if (!activeGlobal && !hasLocalVolumes) {
      this.release(camera);
      return false;
    }

    const engine = this._engine;
    const rhi = engine._hardwareRenderer;
    const needTransmittance = (activeGlobal && fog.maxOpacity > 0) || hasLocalVolumes;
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
          "FogMode.Volumetric (Medium/High) and LocalFogVolume require half-float render target support; skipping volumetric pass."
        );
      }
      this.release(camera);
      return false;
    }
    this._formatWarned = false;

    const isHigh = fog.volumetricQuality === FogVolumetricQuality.High;
    const scaleFactor = isHigh ? 0.5 : 0.25;
    const { width: vpW, height: vpH } = camera.pixelViewport;
    const lowW = Math.max(16, Math.round(vpW * scaleFactor));
    const lowH = Math.max(16, Math.round(vpH * scaleFactor));
    this._ensurePingPongTargets(lowW, lowH, format, TextureFilterMode.Point);

    Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, this._viewProjMat);
    Matrix.invert(this._viewProjMat, this._invViewProjMat);

    const { shaderData } = this._material;
    this._syncMacro(FogVolumetricPass._qualityHighMacro, isHigh, "_appliedHighQuality");
    this._syncMacro(FogVolumetricPass._globalFogMacro, activeGlobal, "_appliedGlobalFog");
    this._syncMacro(FogVolumetricPass._directLightMacro, useDirect, "_appliedDirectLight");
    this._syncMacro(FogVolumetricPass._directShadowMacro, useDirectShadow, "_appliedDirectShadow");
    this._syncMacro(FogVolumetricPass._localLightsMacro, hasLocalLights, "_appliedLocalLights");
    this._syncMacro(FogVolumetricPass._localVolumesMacro, hasLocalVolumes, "_appliedLocalVolumes");

    shaderData.setMatrix(FogVolumetricPass._invViewProjMatProp, this._invViewProjMat);
    shaderData.setVector4(
      FogVolumetricPass._volumetricParamsProp,
      this._volumetricParams.set(fog.volumetricMaxDistance, fog.scatteringAnisotropy, fog.scatteringIntensity, 0)
    );

    if (useDirect && sunlight) {
      const sunDir = sunlight.direction;
      const toSun = this._tempVec3.set(-sunDir.x, -sunDir.y, -sunDir.z).normalize();
      const { color: sunColor } = sunlight;
      const { scatteringAlbedo: albedo } = fog;
      const baseScale = sunlight.volumetricScatteringIntensity;
      const globalScale = fog.scatteringIntensity * baseScale;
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
      shaderData.setVector4(
        FogVolumetricPass._sunBaseColorProp,
        this._sunBaseColor.set(sunColor.r * baseScale, sunColor.g * baseScale, sunColor.b * baseScale, 1)
      );
    } else {
      shaderData.setVector4(FogVolumetricPass._sunScatterColorProp, this._sunScatterColor.set(0, 0, 0, 0));
      shaderData.setVector4(FogVolumetricPass._sunBaseColorProp, this._sunBaseColor.set(0, 0, 0, 0));
    }

    if (hasLocalLights) {
      shaderData.setVector4(FogVolumetricPass._lightCountsProp, this._lightCounts.set(pointCount, spotCount, 0, 0));
      shaderData.setFloatArray(FogVolumetricPass._pointPosRangeProp, this._pointPosRange);
      shaderData.setFloatArray(FogVolumetricPass._pointColorProp, this._pointColor);
      shaderData.setFloatArray(FogVolumetricPass._pointBaseColorProp, this._pointBaseColor);
      shaderData.setFloatArray(FogVolumetricPass._spotPosRangeProp, this._spotPosRange);
      shaderData.setFloatArray(FogVolumetricPass._spotDirCosProp, this._spotDirCos);
      shaderData.setFloatArray(FogVolumetricPass._spotColorPenProp, this._spotColorPen);
      shaderData.setFloatArray(FogVolumetricPass._spotBaseColorProp, this._spotBaseColor);
      shaderData.setFloatArray(FogVolumetricPass._spotBoundsProp, this._spotBounds);
    }

    if (hasLocalVolumes) {
      shaderData.setFloat(FogVolumetricPass._lfvCountProp, lfvCount);
      shaderData.setFloatArray(FogVolumetricPass._lfvRow0Prop, this._lfvRow0);
      shaderData.setFloatArray(FogVolumetricPass._lfvRow1Prop, this._lfvRow1);
      shaderData.setFloatArray(FogVolumetricPass._lfvRow2Prop, this._lfvRow2);
      shaderData.setFloatArray(FogVolumetricPass._lfvColorDensityProp, this._lfvColorDensity);
      shaderData.setFloatArray(FogVolumetricPass._lfvParamsProp, this._lfvParams);
      shaderData.setFloatArray(FogVolumetricPass._lfvBoundsProp, this._lfvBounds);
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
      RenderBufferLoadAction.Load
    );

    // Switch published volumetric texture to Bilinear for smooth Stage 6 transparent sampling
    filteredTex.filterMode = TextureFilterMode.Bilinear;

    // Publish volumetric buffer & LocalFogVolume chord bounds on camera.shaderData for Stage 6 transparent pass
    const targetW = colorTarget ? colorTarget.width : engine.canvas.width;
    const targetH = colorTarget ? colorTarget.height : engine.canvas.height;
    const rectW = Math.max(colorViewport.z * targetW, 1);
    const rectH = Math.max(colorViewport.w * targetH, 1);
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
        activeGlobal ? fog.volumetricMaxDistance : 0,
        camera.nearClipPlane,
        camera.farClipPlane,
        flipProjection ? 1 : -1
      )
    );
    camShaderData.setFloat(Camera._cameraLFVCountProperty, lfvCount);
    if (hasLocalVolumes) {
      camShaderData.setFloatArray(Camera._cameraLFVRow0Property, this._lfvRow0);
      camShaderData.setFloatArray(Camera._cameraLFVRow1Property, this._lfvRow1);
      camShaderData.setFloatArray(Camera._cameraLFVRow2Property, this._lfvRow2);
      camShaderData.setFloatArray(Camera._cameraLFVParamsProperty, this._lfvTransparentParams);
    }

    return true;
  }

  private _packLocalVolumes(camera: Camera): void {
    const volumes = camera.scene!.environment._localFogVolumes;
    const mask = camera.cullingMask;
    const enableCull = camera.enableFrustumCulling;
    const frustum = camera._frustum;
    const sphere = this._tempSphere;
    const localToWorld = this._tempMat;

    let count = 0;
    for (let i = 0, n = volumes.length; i < n && count < MAX_LOCAL_VOLUMES; i++) {
      const vol = volumes.get(i);
      const density = vol.density;
      if (density <= 0 || (mask & vol.entity.layer) === 0) {
        continue;
      }

      const size = vol.size;
      const hx = Math.max(Math.abs(size.x) * 0.5, 1e-4);
      const hy = Math.max(Math.abs(size.y) * 0.5, 1e-4);
      const hz = Math.max(Math.abs(size.z) * 0.5, 1e-4);

      // Scale entity worldMatrix basis columns by local half-extents so unit cube [-1, 1]^3 maps to OBB
      const wm = vol.entity.transform.worldMatrix.elements;
      const e = localToWorld.elements;
      e[0] = wm[0] * hx;
      e[1] = wm[1] * hx;
      e[2] = wm[2] * hx;
      e[3] = 0;
      e[4] = wm[4] * hy;
      e[5] = wm[5] * hy;
      e[6] = wm[6] * hy;
      e[7] = 0;
      e[8] = wm[8] * hz;
      e[9] = wm[9] * hz;
      e[10] = wm[10] * hz;
      e[11] = 0;
      e[12] = wm[12];
      e[13] = wm[13];
      e[14] = wm[14];
      e[15] = 1;

      // Bounding sphere center is column 3; radius encloses all 8 unit-cube corners
      const cx = e[12];
      const cy = e[13];
      const cz = e[14];
      const ax = Math.hypot(e[0], e[1], e[2]);
      const ay = Math.hypot(e[4], e[5], e[6]);
      const az = Math.hypot(e[8], e[9], e[10]);
      const radius = vol.shape === 1 ? Math.max(ax, ay, az) : Math.hypot(ax, ay, az);
      if (radius <= 1e-5) continue;

      if (enableCull) {
        sphere.center.set(cx, cy, cz);
        sphere.radius = radius;
        if (!frustum.intersectsSphere(sphere)) continue;
      }

      // Invert localToWorld -> worldToUnitLocal (transpose rows into 3 vec4s for fast dot-product transform)
      localToWorld.invert();
      const inv = localToWorld.elements;
      const o = count * 4;

      // Column-major matrix elements: row 0 = (inv[0], inv[4], inv[8], inv[12])
      this._lfvRow0[o] = inv[0];
      this._lfvRow0[o + 1] = inv[4];
      this._lfvRow0[o + 2] = inv[8];
      this._lfvRow0[o + 3] = inv[12];

      this._lfvRow1[o] = inv[1];
      this._lfvRow1[o + 1] = inv[5];
      this._lfvRow1[o + 2] = inv[9];
      this._lfvRow1[o + 3] = inv[13];

      this._lfvRow2[o] = inv[2];
      this._lfvRow2[o + 1] = inv[6];
      this._lfvRow2[o + 2] = inv[10];
      this._lfvRow2[o + 3] = inv[14];

      const { albedo } = vol;
      this._lfvColorDensity[o] = albedo.r;
      this._lfvColorDensity[o + 1] = albedo.g;
      this._lfvColorDensity[o + 2] = albedo.b;
      this._lfvColorDensity[o + 3] = density;

      this._lfvParams[o] = vol.shape;
      this._lfvParams[o + 1] = vol.edgeFalloff;
      this._lfvParams[o + 2] = vol.heightFalloff;
      this._lfvParams[o + 3] = vol.scatteringAnisotropy;

      this._lfvBounds[o] = cx;
      this._lfvBounds[o + 1] = cy;
      this._lfvBounds[o + 2] = cz;
      this._lfvBounds[o + 3] = radius;

      this._lfvTransparentParams[o] = vol.shape;
      this._lfvTransparentParams[o + 1] = density;
      this._lfvTransparentParams[o + 2] = 0;
      this._lfvTransparentParams[o + 3] = 0;

      count++;
    }
    this._lfvCount = count;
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

      this._pointBaseColor[o] = color.r * vIntensity;
      this._pointBaseColor[o + 1] = color.g * vIntensity;
      this._pointBaseColor[o + 2] = color.b * vIntensity;
      this._pointBaseColor[o + 3] = 0;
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

      this._spotBaseColor[o] = color.r * vIntensity;
      this._spotBaseColor[o + 1] = color.g * vIntensity;
      this._spotBaseColor[o + 2] = color.b * vIntensity;
      this._spotBaseColor[o + 3] = 0;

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
    flag:
      | "_appliedHighQuality"
      | "_appliedGlobalFog"
      | "_appliedDirectLight"
      | "_appliedDirectShadow"
      | "_appliedLocalLights"
      | "_appliedLocalVolumes"
      | "_appliedUseDepth"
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
