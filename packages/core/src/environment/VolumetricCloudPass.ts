import { Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { CameraEnvironmentFlags } from "../enums/CameraEnvironmentFlags";
import { Material } from "../material/Material";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { Shader } from "../shader/Shader";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { ShaderProperty } from "../shader/ShaderProperty";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { drawEnvironmentFullscreen, selectEnvironmentColorFormat } from "./AtmospherePass";
import { VolumetricCloud } from "./VolumetricCloud";
import { VolumetricCloudSharedResources } from "./VolumetricCloudResources";
import { EnvironmentQuality } from "./enums/EnvironmentQuality";

const PASS_CACHE = 0;
const PASS_COMPOSITE = 1;

// Per-quality mobile/desktop budgets: [cacheSize, maxSteps, lightSteps, temporalMod]
const CLOUD_PRESETS: ReadonlyArray<readonly [number, number, number, number]> = [
  [192, 24, 4, 8], // Low: 1/8 pixels/frame raymarched, 192x192 cache
  [256, 36, 5, 4], // Medium: 1/4 pixels/frame raymarched, 256x256 cache
  [512, 64, 6, 2] // High: 1/2 pixels/frame raymarched, 512x512 crisp horizon cache
];

function createCachePair(
  engine: Engine,
  size: number,
  format: TextureFormat
): { texture: Texture2D; target: RenderTarget } {
  const texture = new Texture2D(engine, size, size, format, false, false);
  texture.isGCIgnored = true;
  texture.wrapModeU = texture.wrapModeV = TextureWrapMode.Clamp;
  texture.filterMode = TextureFilterMode.Bilinear;

  const target = new RenderTarget(engine, size, size, texture, null, 1);
  target.isGCIgnored = true;
  target.autoGenerateMipmaps = false;
  return { texture, target };
}

/**
 * Per-camera Hemi-Octahedron volumetric cloud cache, sky compositor, and scene cloud shadow publisher.
 * @internal
 */
export class VolumetricCloudPass {
  static readonly _cloudShadowMacro = ShaderMacro.getByName("SCENE_CLOUD_SHADOW");

  private static readonly _noiseAtlasProp = ShaderProperty.getByName("material_NoiseAtlas");
  private static readonly _weatherMapProp = ShaderProperty.getByName("material_WeatherMap");
  private static readonly _multiScatterProp = ShaderProperty.getByName("material_MultiScatterLUT");
  private static readonly _prevCacheProp = ShaderProperty.getByName("material_PrevCache");
  private static readonly _layerParamsProp = ShaderProperty.getByName("material_LayerParams");
  private static readonly _shapeParamsProp = ShaderProperty.getByName("material_ShapeParams");
  private static readonly _scatterParamsProp = ShaderProperty.getByName("material_ScatterParams");
  private static readonly _sunDirProp = ShaderProperty.getByName("material_SunDir");
  private static readonly _sunColorProp = ShaderProperty.getByName("material_SunColor");
  private static readonly _windParamsProp = ShaderProperty.getByName("material_WindParams");
  private static readonly _temporalParamsProp = ShaderProperty.getByName("material_TemporalParams");

  private static readonly _cloudCacheProp = ShaderProperty.getByName("material_CloudCache");
  private static readonly _compositeParamsProp = ShaderProperty.getByName("material_CompositeParams");
  private static readonly _invViewProjProp = ShaderProperty.getByName("camera_CloudInvViewProj");

  private static readonly _sceneShadowTexProp = ShaderProperty.getByName("scene_CloudDirectionCache");
  private static readonly _sceneShadowOriginProp = ShaderProperty.getByName("scene_CloudShadowOrigin");
  private static readonly _sceneShadowSunProp = ShaderProperty.getByName("scene_CloudShadowSunDir");
  private static readonly _sceneShadowLayerProp = ShaderProperty.getByName("scene_CloudLayerParams");

  private _shared: VolumetricCloudSharedResources | null = null;
  private _material: Material | null = null;
  private _cacheTextures: [Texture2D, Texture2D] | null = null;
  private _cacheTargets: [RenderTarget, RenderTarget] | null = null;
  private _frontIndex = 0;
  private _allocatedQuality: EnvironmentQuality | -1 = -1;
  private _frameIndex = 0;
  private _revision = 0;
  private _historyValid = false;
  private _activeReady = false;

  private readonly _layerParams = new Vector4();
  private readonly _shapeParams = new Vector4();
  private readonly _scatterParams = new Vector4();
  private readonly _sunDir = new Vector4();
  private readonly _sunColor = new Vector4();
  private readonly _windParams = new Vector4();
  private readonly _temporalParams = new Vector4();
  private readonly _compositeParams = new Vector4();
  private readonly _invViewProj = new Matrix();

  private readonly _shadowOrigin = new Vector4();
  private readonly _shadowSunDir = new Vector4();
  private readonly _shadowLayer = new Vector4();
  private readonly _lastKey = new Float32Array(13);
  private _lastWindX = 0;
  private _lastWindZ = 0;
  private _lastObsAlt = 0;

  get cacheTexture(): Texture2D | null {
    return this._activeReady && this._cacheTextures ? this._cacheTextures[this._frontIndex] : null;
  }

  get revision(): number {
    return this._revision;
  }

  onRender(context: RenderContext, cloud: VolumetricCloud): void {
    const camera = context.camera;
    const engine = camera.engine;
    const scene = camera.scene!;
    const quality = cloud.quality;
    const [cacheSize, maxSteps, lightSteps, temporalMod] = CLOUD_PRESETS[quality];

    if (!this._shared) {
      this._shared = VolumetricCloudSharedResources.acquire(engine);
      const mat = new Material(engine, Engine._builtinShaders.volumetricCloud);
      mat.isGCIgnored = true;
      mat._addReferCount(1);
      this._material = mat;

      const msd = mat.shaderData;
      msd.setTexture(VolumetricCloudPass._noiseAtlasProp, this._shared.noiseAtlas);
      msd.setTexture(VolumetricCloudPass._multiScatterProp, this._shared.multiScatterLUT);
      msd.setVector4(VolumetricCloudPass._layerParamsProp, this._layerParams);
      msd.setVector4(VolumetricCloudPass._shapeParamsProp, this._shapeParams);
      msd.setVector4(VolumetricCloudPass._scatterParamsProp, this._scatterParams);
      msd.setVector4(VolumetricCloudPass._sunDirProp, this._sunDir);
      msd.setVector4(VolumetricCloudPass._sunColorProp, this._sunColor);
      msd.setVector4(VolumetricCloudPass._windParamsProp, this._windParams);
      msd.setVector4(VolumetricCloudPass._temporalParamsProp, this._temporalParams);
      msd.setVector4(VolumetricCloudPass._compositeParamsProp, this._compositeParams);
    }

    if (this._allocatedQuality !== quality || !this._cacheTextures) {
      this._releaseCacheTargets();
      const fmt = selectEnvironmentColorFormat(engine, true);
      const a = createCachePair(engine, cacheSize, fmt);
      const b = createCachePair(engine, cacheSize, fmt);
      this._cacheTextures = [a.texture, b.texture];
      this._cacheTargets = [a.target, b.target];
      this._frontIndex = 0;
      this._allocatedQuality = quality;
      this._historyValid = false;
    }

    // Advance wind displacement using engine deltaTime (bounded to avoid huge single-frame jumps)
    const dt = Math.min(Math.max(engine.time.deltaTime, 0.0), 0.1);
    const wd = cloud.windDirection;
    const wdLen = Math.hypot(wd.x, wd.y);
    const wnx = wdLen > 1e-5 ? wd.x / wdLen : 0.85;
    const wnz = wdLen > 1e-5 ? wd.y / wdLen : 0.52;
    cloud._windOffsetX += wnx * cloud.windSpeed * dt;
    cloud._windOffsetZ += wnz * cloud.windSpeed * dt;
    const deltaWindX = cloud._windOffsetX - this._lastWindX;
    const deltaWindZ = cloud._windOffsetZ - this._lastWindZ;

    // Resolve primary celestial light (or default high noon fallback)
    const lightManager = scene._lightManager;
    const sunlight =
      lightManager._sunlight ??
      (lightManager._directLights.length > 0 ? lightManager._getMaxBrightestSunlight() : null);

    let sx = 0.0;
    let sy = 1.0;
    let sz = 0.0;
    let sr = 1.2;
    let sg = 1.2;
    let sb = 1.2;
    if (sunlight) {
      const dir = sunlight.direction;
      sx = -dir.x;
      sy = -dir.y;
      sz = -dir.z;
      const len = Math.hypot(sx, sy, sz);
      if (len > 1e-6) {
        sx /= len;
        sy /= len;
        sz /= len;
      }
      sr = Math.max(0.0, sunlight.color.r);
      sg = Math.max(0.0, sunlight.color.g);
      sb = Math.max(0.0, sunlight.color.b);
    }

    const atmosphere = scene.environment.atmosphere;
    const hasAtmo = atmosphere.enabled && (camera.environmentFlags & CameraEnvironmentFlags.Atmosphere) !== 0;
    const planetRadiusM = atmosphere.planetRadius * 1000.0;
    const camPos = camera.entity.transform.worldPosition;
    const obsAlt = Math.max(camPos.y, 0.0);

    // Detect sudden visual state change (sun jump, parameter edit, context loss) -> burst full-hemisphere refresh
    const k = this._lastKey;
    const keyChanged =
      !this._historyValid ||
      this._cacheTextures[this._frontIndex]._isContentLost ||
      Math.abs(k[0] - sx) > 0.02 ||
      Math.abs(k[1] - sy) > 0.02 ||
      Math.abs(k[2] - sz) > 0.02 ||
      Math.abs(k[3] - cloud.coverage) > 1e-3 ||
      Math.abs(k[4] - cloud.density) > 1e-3 ||
      Math.abs(k[5] - cloud.cloudType) > 1e-3 ||
      Math.abs(k[6] - cloud.erosion) > 1e-3 ||
      Math.abs(k[7] - cloud.altitude) > 1.0 ||
      Math.abs(k[8] - cloud.thickness) > 1.0 ||
      Math.abs(k[9] - cloud.multiScattering) > 1e-3 ||
      Math.abs(k[10] - (hasAtmo ? 1 : 0)) > 0.5 ||
      Math.abs(k[11] - sr) > 0.05 ||
      Math.abs(k[12] - sb) > 0.05 ||
      Math.abs(this._lastObsAlt - obsAlt) > 25.0;

    const needsUpdate = keyChanged || Math.abs(deltaWindX) > 1e-4 || Math.abs(deltaWindZ) > 1e-4;
    if (needsUpdate) {
      const msd = this._material!.shaderData;
      msd.setTexture(VolumetricCloudPass._cloudCacheProp, null);
      msd.setTexture(VolumetricCloudPass._weatherMapProp, cloud.weatherMap ?? this._shared.defaultWeatherMap);
      msd.setTexture(VolumetricCloudPass._prevCacheProp, this._cacheTextures[this._frontIndex]);

      this._layerParams.set(planetRadiusM, cloud.altitude, cloud.thickness, obsAlt);
      this._shapeParams.set(cloud.coverage, cloud.density, cloud.cloudType, cloud.erosion);
      this._scatterParams.set(cloud.multiScattering, this._shared.multiScatterDecodeScale, maxSteps, lightSteps);
      this._sunDir.set(sx, sy, sz, hasAtmo ? 1.0 : 0.0);
      this._sunColor.set(sr, sg, sb, (this._frameIndex * 0.61803398875) % 1.0);
      this._windParams.set(cloud._windOffsetX, cloud._windOffsetZ, deltaWindX, deltaWindZ);

      const useBurst = keyChanged || Math.hypot(deltaWindX, deltaWindZ) > 35.0;
      this._temporalParams.set(
        cacheSize,
        useBurst ? 1.0 : temporalMod,
        this._frameIndex % temporalMod,
        useBurst ? 0.0 : 0.72
      );

      // Propagate CAMERA_ATMOSPHERE macro into cloud cache shader when atmosphere is active
      if (hasAtmo) {
        msd.enableMacro("CAMERA_ATMOSPHERE");
      } else {
        msd.disableMacro("CAMERA_ATMOSPHERE");
      }

      const writeIndex = 1 - this._frontIndex;
      drawEnvironmentFullscreen(
        context,
        this._cacheTargets![writeIndex],
        this._material!,
        PASS_CACHE,
        0,
        undefined,
        RenderBufferLoadAction.DontCare
      );
      this._cacheTextures[writeIndex]._isContentLost = false;
      this._frontIndex = writeIndex;
      this._historyValid = true;
      this._frameIndex++;
      this._revision++;

      k[0] = sx;
      k[1] = sy;
      k[2] = sz;
      k[3] = cloud.coverage;
      k[4] = cloud.density;
      k[5] = cloud.cloudType;
      k[6] = cloud.erosion;
      k[7] = cloud.altitude;
      k[8] = cloud.thickness;
      k[9] = cloud.multiScattering;
      k[10] = hasAtmo ? 1 : 0;
      k[11] = sr;
      k[12] = sb;
      this._lastWindX = cloud._windOffsetX;
      this._lastWindZ = cloud._windOffsetZ;
      this._lastObsAlt = obsAlt;
    }

    this._activeReady = true;
    const frontTex = this._cacheTextures[this._frontIndex];
    const invSize = 1.0 / cacheSize;
    this._compositeParams.set(invSize, 0, 0, 0);
    this._material!.shaderData.setTexture(VolumetricCloudPass._cloudCacheProp, frontTex);

    // Publish scene-level CloudShadow contract (macro on camera.shaderData avoids multi-camera macro oscillation)
    this._publishCloudShadow(camera, cloud, frontTex, camPos.x, obsAlt, camPos.z, sx, sy, sz, invSize, planetRadiusM);
  }

  /**
   * Composite the volumetric cloud hemisphere onto the currently bound main color/depth target.
   * Drawn right after `Scene.background` and before `transparentQueue` with `Depth <= 1.0`.
   */
  composite(context: RenderContext): void {
    if (!this._activeReady || !this._material || !this._cacheTextures) return;

    const camera = context.camera;
    const engine = camera.engine;
    const scene = camera.scene!;
    const rhi = engine._hardwareRenderer;
    const blitMesh = engine._basicResources.flipYBlitMesh;

    this._invViewProj.copyFrom(camera._getInvViewProjMat());
    camera.shaderData.setMatrix(VolumetricCloudPass._invViewProjProp, this._invViewProj);

    const pass = this._material.shader.subShaders[0].passes[PASS_COMPOSITE];
    const compileMacros = Shader._compileMacros;
    ShaderMacroCollection.unionCollection(
      this._material.shaderData._macroCollection,
      engine._macroCollection,
      compileMacros
    );

    const program = pass._getShaderProgram(engine, compileMacros);
    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.sceneUniformBlock, scene.shaderData);
    program.uploadAll(program.cameraUniformBlock, camera.shaderData);
    program.uploadAll(program.materialUniformBlock, this._material.shaderData);
    program.uploadMultiGroupUniforms(
      scene.shaderData,
      camera.shaderData,
      undefined,
      this._material.shaderData,
      undefined
    );
    program.uploadUnGroupTextures();

    pass._renderState._applyStates(engine, false, pass._renderStateDataMap, this._material.shaderData);
    rhi.drawPrimitive(blitMesh._primitive, blitMesh.subMesh, program);
  }

  release(camera: Camera): void {
    this._activeReady = false;
    camera.shaderData.disableMacro(VolumetricCloudPass._cloudShadowMacro);
    const scene = camera.scene;
    if (scene && !scene.destroyed) {
      scene.shaderData.setTexture(VolumetricCloudPass._sceneShadowTexProp, null);
    }
    this._releaseCacheTargets();
    if (this._material) {
      this._material.shaderData.setTexture(VolumetricCloudPass._noiseAtlasProp, null);
      this._material.shaderData.setTexture(VolumetricCloudPass._weatherMapProp, null);
      this._material.shaderData.setTexture(VolumetricCloudPass._multiScatterProp, null);
      this._material.shaderData.setTexture(VolumetricCloudPass._prevCacheProp, null);
      this._material.shaderData.setTexture(VolumetricCloudPass._cloudCacheProp, null);
      this._material._addReferCount(-1);
      this._material.destroy(true);
      this._material = null;
    }
    if (this._shared) {
      this._shared.release();
      this._shared = null;
    }
    this._allocatedQuality = -1;
    this._historyValid = false;
  }

  private _publishCloudShadow(
    camera: Camera,
    cloud: VolumetricCloud,
    cacheTex: Texture2D,
    ox: number,
    oy: number,
    oz: number,
    sx: number,
    sy: number,
    sz: number,
    invSize: number,
    planetRadiusM: number
  ): void {
    const csd = camera.shaderData;
    const ssd = camera.scene!.shaderData;
    if (!cloud.castShadows || cloud.shadowStrength <= 0.001 || cloud.coverage <= 0.001 || cloud.density <= 0.001) {
      csd.disableMacro(VolumetricCloudPass._cloudShadowMacro);
      return;
    }
    this._shadowOrigin.set(ox, oy, oz, cloud.shadowStrength);
    this._shadowSunDir.set(sx, sy, sz, invSize);
    this._shadowLayer.set(planetRadiusM, cloud.altitude, cloud.thickness, 1.0);
    ssd.setTexture(VolumetricCloudPass._sceneShadowTexProp, cacheTex);
    ssd.setVector4(VolumetricCloudPass._sceneShadowOriginProp, this._shadowOrigin);
    ssd.setVector4(VolumetricCloudPass._sceneShadowSunProp, this._shadowSunDir);
    ssd.setVector4(VolumetricCloudPass._sceneShadowLayerProp, this._shadowLayer);
    csd.enableMacro(VolumetricCloudPass._cloudShadowMacro);
  }

  private _releaseCacheTargets(): void {
    if (this._cacheTargets && this._cacheTextures) {
      this._cacheTargets[0].destroy(true);
      this._cacheTargets[1].destroy(true);
      this._cacheTextures[0].destroy(true);
      this._cacheTextures[1].destroy(true);
      this._cacheTargets = null;
      this._cacheTextures = null;
    }
  }
}
