import { MathUtil, Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { Scene } from "../Scene";
import { DirectLight } from "../lighting/DirectLight";
import { Material } from "../material/Material";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { Shader } from "../shader/Shader";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { ShaderProperty } from "../shader/ShaderProperty";
import {
  RenderTarget,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../texture";
import { Atmosphere } from "./Atmosphere";
import { EnvironmentQuality } from "./enums/EnvironmentQuality";

const TRANSMITTANCE_W = 256;
const TRANSMITTANCE_H = 64;
const MULTISCATTER_SIZE = 32;
const MAX_ATMOSPHERE_LIGHTS = 2;

const PASS_TRANSMITTANCE = 0;
const PASS_MULTISCATTERING = 1;
const PASS_SKYVIEW = 2;
const PASS_AERIAL_PERSPECTIVE = 3;

const SKYVIEW_DIMS: ReadonlyArray<readonly [number, number]> = [
  [128, 72], // Low
  [192, 108], // Medium
  [256, 144] // High
];
const AP_ATLAS_DIMS: readonly number[] = [64, 128, 128]; // 4x4 tiles of 16x16 (Low) or 32x32 (Medium/High)

/**
 * Draw a fullscreen pass into an offscreen 2D or cubemap render target without heap allocation.
 * @internal
 */
export function drawEnvironmentFullscreen(
  context: RenderContext,
  destination: RenderTarget,
  material: Material,
  passIndex: number,
  mipLevel: number = 0,
  faceIndex?: TextureCubeFace,
  loadAction: RenderBufferLoadAction = RenderBufferLoadAction.DontCare,
  viewport: Vector4 = PipelineUtils.defaultViewport
): void {
  const camera = context.camera;
  const engine = camera.engine;
  const scene = camera.scene!;
  const rhi = engine._hardwareRenderer;
  const blitMesh = engine._basicResources.flipYBlitMesh;

  const prevFlip = context.flipProjection;
  context.flipProjection = true;
  context.setRenderTarget(destination, viewport, mipLevel, faceIndex, loadAction);

  const pass = material.shader.subShaders[0].passes[passIndex];
  const compileMacros = Shader._compileMacros;
  ShaderMacroCollection.unionCollection(material.shaderData._macroCollection, engine._macroCollection, compileMacros);

  const program = pass._getShaderProgram(engine, compileMacros);
  program.bind();
  program.regroupUniformBlocks();
  program.uploadAll(program.sceneUniformBlock, scene.shaderData);
  program.uploadAll(program.cameraUniformBlock, camera.shaderData);
  program.uploadAll(program.materialUniformBlock, material.shaderData);
  program.uploadMultiGroupUniforms(scene.shaderData, camera.shaderData, undefined, material.shaderData, undefined);
  program.uploadUnGroupTextures();

  pass._renderState._applyStates(engine, false, pass._renderStateDataMap, material.shaderData);
  rhi.drawPrimitive(blitMesh._primitive, blitMesh.subMesh, program);
  context.flipProjection = prevFlip;
}

/**
 * Select the best supported HDR color format for environment LUTs and cubemaps.
 * @internal
 */
export function selectEnvironmentColorFormat(
  engine: Engine,
  requireAlpha: boolean,
  requireMipmaps: boolean = false
): TextureFormat {
  const rhi = engine._hardwareRenderer;
  if (
    !requireAlpha &&
    rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat) &&
    (!requireMipmaps || rhi.supportsGenerateMipmaps(TextureFormat.R11G11B10_UFloat, false))
  ) {
    return TextureFormat.R11G11B10_UFloat;
  }
  if (
    rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat) &&
    (!requireMipmaps || rhi.supportsGenerateMipmaps(TextureFormat.R16G16B16A16_SFloat, false))
  ) {
    return TextureFormat.R16G16B16A16_SFloat;
  }
  return TextureFormat.R8G8B8A8_UNorm;
}

function createLUT2D(
  engine: Engine,
  width: number,
  height: number,
  format: TextureFormat,
  wrapModeU: TextureWrapMode
): { texture: Texture2D; target: RenderTarget } {
  const texture = new Texture2D(engine, width, height, format, false, false);
  texture.isGCIgnored = true;
  texture.wrapModeU = wrapModeU;
  texture.wrapModeV = TextureWrapMode.Clamp;
  texture.filterMode = TextureFilterMode.Bilinear;

  const target = new RenderTarget(engine, width, height, texture, null, 1);
  target.isGCIgnored = true;
  target.autoGenerateMipmaps = false;
  return { texture, target };
}

function arraysDiffer(a: Float32Array, b: Float32Array, length: number, epsilon: number): boolean {
  for (let i = 0; i < length; i++) {
    if (Math.abs(a[i] - b[i]) > epsilon) return true;
  }
  return false;
}

/**
 * Scene-shared planetary atmosphere precomputed LUTs (Transmittance & Multi-Scattering) and celestial lights.
 * @internal
 */
export class AtmosphereSharedState {
  private static readonly _transmittanceLUTProp = ShaderProperty.getByName("scene_AtmosphereTransmittanceLUT");
  private static readonly _multiScatterLUTProp = ShaderProperty.getByName("scene_AtmosphereMultiScatterLUT");
  private static readonly _radiiParamsProp = ShaderProperty.getByName("scene_AtmosphereRadiiParams");
  private static readonly _rayleighParamsProp = ShaderProperty.getByName("scene_AtmosphereRayleighParams");
  private static readonly _mieParamsProp = ShaderProperty.getByName("scene_AtmosphereMieParams");
  private static readonly _mieExtParamsProp = ShaderProperty.getByName("scene_AtmosphereMieExtParams");
  private static readonly _ozoneParamsProp = ShaderProperty.getByName("scene_AtmosphereOzoneParams");
  private static readonly _groundParamsProp = ShaderProperty.getByName("scene_AtmosphereGroundParams");
  private static readonly _lightDirsProp = ShaderProperty.getByName("scene_AtmosphereLightDirs");
  private static readonly _lightColorsProp = ShaderProperty.getByName("scene_AtmosphereLightColors");

  readonly material: Material;
  readonly transmittanceTexture: Texture2D;
  readonly multiScatterTexture: Texture2D;

  private readonly _scene: Scene;
  private readonly _transmittanceTarget: RenderTarget;
  private readonly _multiScatterTarget: RenderTarget;

  private readonly _radiiParams = new Vector4();
  private readonly _rayleighParams = new Vector4();
  private readonly _mieParams = new Vector4();
  private readonly _mieExtParams = new Vector4();
  private readonly _ozoneParams = new Vector4();
  private readonly _groundParams = new Vector4();
  private readonly _lightDirs = new Float32Array(MAX_ATMOSPHERE_LIGHTS * 4);
  private readonly _lightColors = new Float32Array(MAX_ATMOSPHERE_LIGHTS * 4);

  // Zero-GC parameter snapshots: [0..12] Transmittance, [13..16] MultiScatter, viewParams[0..19]
  private readonly _cachedTrans = new Float32Array(13);
  private readonly _curTrans = new Float32Array(13);
  private readonly _cachedMS = new Float32Array(4);
  private readonly _curMS = new Float32Array(4);
  private readonly _cachedView = new Float32Array(20);
  private readonly _curView = new Float32Array(20);

  private _hasComputed = false;
  private _physicalVersion = 0;
  private _viewVersion = 0;
  private _destroyed = false;

  get physicalVersion(): number {
    return this._physicalVersion;
  }

  get viewVersion(): number {
    return this._viewVersion;
  }

  constructor(scene: Scene) {
    this._scene = scene;
    const engine = scene.engine;

    const material = new Material(engine, Engine._builtinShaders.atmosphere);
    material.isGCIgnored = true;
    material._addReferCount(1);
    this.material = material;

    // Use 16-bit half-float (RGBA16F) to avoid 5-bit blue mantissa drift in exponential transmittance & Rayleigh sky
    const lutFormat = selectEnvironmentColorFormat(engine, true);
    const trans = createLUT2D(engine, TRANSMITTANCE_W, TRANSMITTANCE_H, lutFormat, TextureWrapMode.Clamp);
    const ms = createLUT2D(engine, MULTISCATTER_SIZE, MULTISCATTER_SIZE, lutFormat, TextureWrapMode.Clamp);
    this.transmittanceTexture = trans.texture;
    this._transmittanceTarget = trans.target;
    this.multiScatterTexture = ms.texture;
    this._multiScatterTarget = ms.target;

    const sd = scene.shaderData;
    sd.setTexture(AtmosphereSharedState._transmittanceLUTProp, this.transmittanceTexture);
    sd.setTexture(AtmosphereSharedState._multiScatterLUTProp, this.multiScatterTexture);
    sd.setVector4(AtmosphereSharedState._radiiParamsProp, this._radiiParams);
    sd.setVector4(AtmosphereSharedState._rayleighParamsProp, this._rayleighParams);
    sd.setVector4(AtmosphereSharedState._mieParamsProp, this._mieParams);
    sd.setVector4(AtmosphereSharedState._mieExtParamsProp, this._mieExtParams);
    sd.setVector4(AtmosphereSharedState._ozoneParamsProp, this._ozoneParams);
    sd.setVector4(AtmosphereSharedState._groundParamsProp, this._groundParams);
    sd.setFloatArray(AtmosphereSharedState._lightDirsProp, this._lightDirs);
    sd.setFloatArray(AtmosphereSharedState._lightColorsProp, this._lightColors);
  }

  update(context: RenderContext, atmosphere: Atmosphere): void {
    const rb = atmosphere.planetRadius;
    const rt = rb + atmosphere.atmosphereHeight;
    const H = Math.sqrt(Math.max(0.0, rt * rt - rb * rb));

    const rTint = atmosphere.rayleighScattering;
    const rR = rTint.r * atmosphere.rayleighScatteringScale;
    const rG = rTint.g * atmosphere.rayleighScatteringScale;
    const rB = rTint.b * atmosphere.rayleighScatteringScale;
    const invRH = 1.0 / atmosphere.rayleighScaleHeight;

    const mTint = atmosphere.mieScattering;
    const mScale = atmosphere.mieScatteringScale;
    const mAbs = atmosphere.mieAbsorptionScale;
    const mScatR = mTint.r * mScale;
    const mScatG = mTint.g * mScale;
    const mScatB = mTint.b * mScale;
    const mExtR = mScatR + mAbs;
    const mExtG = mScatG + mAbs;
    const mExtB = mScatB + mAbs;
    const invMH = 1.0 / atmosphere.mieScaleHeight;

    const oTint = atmosphere.ozoneAbsorption;
    const oR = oTint.r * atmosphere.ozoneAbsorptionScale;
    const oG = oTint.g * atmosphere.ozoneAbsorptionScale;
    const oB = oTint.b * atmosphere.ozoneAbsorptionScale;
    const ground = atmosphere.groundAlbedo;

    const lightCount = this._gatherCelestialLights();
    this._radiiParams.set(rb, rt, H, atmosphere.multiScatteringFactor);
    this._rayleighParams.set(rR, rG, rB, invRH);
    this._mieParams.set(mScatR, mScatG, mScatB, invMH);
    this._mieExtParams.set(mExtR, mExtG, mExtB, atmosphere.mieAnisotropy);
    this._ozoneParams.set(oR, oG, oB, atmosphere.intensity);
    this._groundParams.set(ground.r, ground.g, ground.b, lightCount);

    const tArr = this._curTrans;
    tArr[0] = rb;
    tArr[1] = rt;
    tArr[2] = rR;
    tArr[3] = rG;
    tArr[4] = rB;
    tArr[5] = invRH;
    tArr[6] = mExtR;
    tArr[7] = mExtG;
    tArr[8] = mExtB;
    tArr[9] = invMH;
    tArr[10] = oR;
    tArr[11] = oG;
    tArr[12] = oB;

    const msArr = this._curMS;
    msArr[0] = ground.r;
    msArr[1] = ground.g;
    msArr[2] = ground.b;
    msArr[3] = mScale;

    const transDirty =
      !this._hasComputed || this.transmittanceTexture._isContentLost || arraysDiffer(tArr, this._cachedTrans, 13, 1e-7);
    const msDirty =
      transDirty || this.multiScatterTexture._isContentLost || arraysDiffer(msArr, this._cachedMS, 4, 1e-7);

    if (transDirty) {
      drawEnvironmentFullscreen(context, this._transmittanceTarget, this.material, PASS_TRANSMITTANCE);
      this.transmittanceTexture._isContentLost = false;
      this._cachedTrans.set(tArr);
    }
    if (msDirty) {
      drawEnvironmentFullscreen(context, this._multiScatterTarget, this.material, PASS_MULTISCATTERING);
      this.multiScatterTexture._isContentLost = false;
      this._cachedMS.set(msArr);
      this._physicalVersion++;
    }
    this._hasComputed = true;

    const vArr = this._curView;
    vArr[0] = this._physicalVersion;
    vArr[1] = atmosphere.mieAnisotropy;
    vArr[2] = atmosphere.multiScatteringFactor;
    vArr[3] = atmosphere.intensity;
    for (let i = 0; i < 8; i++) {
      vArr[4 + i] = this._lightDirs[i];
      vArr[12 + i] = this._lightColors[i];
    }
    if (this._viewVersion === 0 || arraysDiffer(vArr, this._cachedView, 20, 1e-6)) {
      this._cachedView.set(vArr);
      this._viewVersion++;
    }
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    const sd = this._scene.shaderData;
    sd.setTexture(AtmosphereSharedState._transmittanceLUTProp, null);
    sd.setTexture(AtmosphereSharedState._multiScatterLUTProp, null);
    this._transmittanceTarget.destroy(true);
    this.transmittanceTexture.destroy(true);
    this._multiScatterTarget.destroy(true);
    this.multiScatterTexture.destroy(true);
    this.material._addReferCount(-1);
    this.material.destroy(true);
  }

  private _gatherCelestialLights(): number {
    const lightManager = this._scene._lightManager;
    const directLights = lightManager._directLights;
    const sunlight = lightManager._sunlight;
    const count = directLights.length;

    let s0: DirectLight | null = null;
    let s1: DirectLight | null = null;
    let b0 = -1;
    let b1 = -1;

    for (let i = 0; i < count; i++) {
      const light = directLights.get(i);
      if (!light.atmosphereScattering) continue;
      const brightness = light === sunlight ? Number.POSITIVE_INFINITY : light.color.getBrightness();
      if (!s0 || brightness > b0) {
        if (s0 && s0 !== light) {
          s1 = s0;
          b1 = b0;
        }
        s0 = light;
        b0 = brightness;
      } else if (!s1 || brightness > b1) {
        s1 = light;
        b1 = brightness;
      }
    }

    if (!s0) s0 = sunlight ?? (count > 0 ? lightManager._getMaxBrightestSunlight() : null);

    let lightCount = 0;
    if (s0) {
      this._writeLightSlot(0, s0);
      lightCount = 1;
      if (s1) {
        this._writeLightSlot(1, s1);
        lightCount = 2;
      }
    }
    for (let slot = lightCount; slot < MAX_ATMOSPHERE_LIGHTS; slot++) {
      const o = slot * 4;
      this._lightDirs[o] = 0;
      this._lightDirs[o + 1] = -1;
      this._lightDirs[o + 2] = 0;
      this._lightDirs[o + 3] = 2.0;
      this._lightColors[o] = this._lightColors[o + 1] = this._lightColors[o + 2] = 0;
      this._lightColors[o + 3] = -1;
    }
    return lightCount;
  }

  private _writeLightSlot(slot: number, light: DirectLight): void {
    const o = slot * 4;
    const dir = light.direction;
    let dx = -dir.x;
    let dy = -dir.y;
    let dz = -dir.z;
    const lenSq = dx * dx + dy * dy + dz * dz;
    if (lenSq > 1e-12) {
      const invLen = 1.0 / Math.sqrt(lenSq);
      dx *= invLen;
      dy *= invLen;
      dz *= invLen;
    } else {
      dx = 0;
      dy = 1;
      dz = 0;
    }
    const deg = light.angularDiameter;
    this._lightDirs[o] = dx;
    this._lightDirs[o + 1] = dy;
    this._lightDirs[o + 2] = dz;
    this._lightDirs[o + 3] = deg > 0 ? Math.cos(MathUtil.degreeToRadian(deg * 0.5)) : 2.0;

    const c = light.color;
    this._lightColors[o] = Math.max(0.0, c.r);
    this._lightColors[o + 1] = Math.max(0.0, c.g);
    this._lightColors[o + 2] = Math.max(0.0, c.b);
    this._lightColors[o + 3] = light._lightIndex;
  }
}

/**
 * Per-camera planetary atmosphere pre-pass (SkyView LUT & Aerial Perspective LUT).
 * @internal
 */
export class AtmospherePass {
  static readonly _atmosphereMacro = ShaderMacro.getByName("CAMERA_ATMOSPHERE");
  static readonly _aerialPerspectiveMacro = ShaderMacro.getByName("CAMERA_AERIAL_PERSPECTIVE");

  private static readonly _skyViewLUTProp = ShaderProperty.getByName("camera_AtmosphereSkyViewLUT");
  private static readonly _aerialPerspectiveLUTProp = ShaderProperty.getByName("camera_AtmosphereAerialPerspectiveLUT");
  private static readonly _cameraParamsProp = ShaderProperty.getByName("camera_AtmosphereCameraParams");
  private static readonly _invViewProjProp = ShaderProperty.getByName("camera_AtmosphereInvViewProj");

  private _skyViewTexture: Texture2D | null = null;
  private _skyViewTarget: RenderTarget | null = null;
  private _apTexture: Texture2D | null = null;
  private _apTarget: RenderTarget | null = null;
  private _allocatedQuality: EnvironmentQuality | -1 = -1;

  private readonly _cameraParams = new Vector4();
  private readonly _invViewProj = new Matrix();
  private readonly _cachedAPMatrix = new Float32Array(16);

  private _lastSkyViewVersion = -1;
  private _lastSkyViewRadiusKm = -1;
  private _lastAPViewVersion = -1;
  private _lastAPRadiusKm = -1;
  private _lastAPMaxDistKm = -1;
  private _lastAPScale = -1;
  private _skyViewRevision = 0;

  get skyViewTexture(): Texture2D | null {
    return this._skyViewTexture;
  }

  get skyViewRevision(): number {
    return this._skyViewRevision;
  }

  onRender(context: RenderContext, shared: AtmosphereSharedState, atmosphere: Atmosphere): void {
    const camera = context.camera;
    const engine = camera.engine;
    const sd = camera.shaderData;
    const quality = atmosphere.quality;

    if (this._allocatedQuality !== quality) {
      this._releaseTargets(camera);
      this._allocatedQuality = quality;
    }

    if (!this._skyViewTarget) {
      const [sw, sh] = SKYVIEW_DIMS[quality];
      const skyView = createLUT2D(engine, sw, sh, selectEnvironmentColorFormat(engine, true), TextureWrapMode.Repeat);
      this._skyViewTexture = skyView.texture;
      this._skyViewTarget = skyView.target;
      sd.setTexture(AtmospherePass._skyViewLUTProp, this._skyViewTexture);
      sd.setVector4(AtmospherePass._cameraParamsProp, this._cameraParams);
      sd.setMatrix(AtmospherePass._invViewProjProp, this._invViewProj);
    }

    const rb = atmosphere.planetRadius;
    const camRadiusKm = rb + Math.max(camera.entity.transform.worldPosition.y * 0.001, 0.001);
    const maxDistKm = atmosphere.aerialPerspectiveMaxDistance * 0.001;
    const apScale = atmosphere.aerialPerspectiveScale;
    this._cameraParams.set(camRadiusKm, maxDistKm, apScale, quality);

    const skyDirty =
      this._skyViewTexture!._isContentLost ||
      this._lastSkyViewVersion !== shared.viewVersion ||
      Math.abs(camRadiusKm - this._lastSkyViewRadiusKm) > 1e-4;

    if (skyDirty) {
      drawEnvironmentFullscreen(context, this._skyViewTarget, shared.material, PASS_SKYVIEW);
      this._skyViewTexture!._isContentLost = false;
      this._lastSkyViewVersion = shared.viewVersion;
      this._lastSkyViewRadiusKm = camRadiusKm;
      this._skyViewRevision++;
    }
    sd.enableMacro(AtmospherePass._atmosphereMacro);

    if (apScale > 0.0) {
      if (!this._apTarget) {
        const apSize = AP_ATLAS_DIMS[quality];
        const ap = createLUT2D(
          engine,
          apSize,
          apSize,
          selectEnvironmentColorFormat(engine, true),
          TextureWrapMode.Clamp
        );
        this._apTexture = ap.texture;
        this._apTarget = ap.target;
        sd.setTexture(AtmospherePass._aerialPerspectiveLUTProp, this._apTexture);
      }

      this._invViewProj.copyFrom(camera._getInvViewProjMat());
      const invElems = this._invViewProj.elements;
      const apDirty =
        this._apTexture!._isContentLost ||
        this._lastAPViewVersion !== shared.viewVersion ||
        Math.abs(camRadiusKm - this._lastAPRadiusKm) > 1e-4 ||
        Math.abs(maxDistKm - this._lastAPMaxDistKm) > 1e-5 ||
        Math.abs(apScale - this._lastAPScale) > 1e-5 ||
        arraysDiffer(invElems, this._cachedAPMatrix, 16, 1e-5);

      if (apDirty) {
        drawEnvironmentFullscreen(context, this._apTarget, shared.material, PASS_AERIAL_PERSPECTIVE);
        this._apTexture!._isContentLost = false;
        this._lastAPViewVersion = shared.viewVersion;
        this._lastAPRadiusKm = camRadiusKm;
        this._lastAPMaxDistKm = maxDistKm;
        this._lastAPScale = apScale;
        this._cachedAPMatrix.set(invElems);
      }
      sd.enableMacro(AtmospherePass._aerialPerspectiveMacro);
    } else {
      this._releaseAerialPerspective(camera);
    }
  }

  release(camera: Camera): void {
    const sd = camera.shaderData;
    sd.disableMacro(AtmospherePass._atmosphereMacro);
    sd.disableMacro(AtmospherePass._aerialPerspectiveMacro);
    this._releaseTargets(camera);
    this._allocatedQuality = -1;
  }

  private _releaseTargets(camera: Camera): void {
    if (this._skyViewTarget) {
      camera.shaderData.setTexture(AtmospherePass._skyViewLUTProp, null);
      this._skyViewTarget.destroy(true);
      this._skyViewTexture!.destroy(true);
      this._skyViewTarget = null;
      this._skyViewTexture = null;
      this._lastSkyViewVersion = -1;
      this._lastSkyViewRadiusKm = -1;
    }
    this._releaseAerialPerspective(camera);
  }

  private _releaseAerialPerspective(camera: Camera): void {
    const sd = camera.shaderData;
    sd.disableMacro(AtmospherePass._aerialPerspectiveMacro);
    if (this._apTarget) {
      sd.setTexture(AtmospherePass._aerialPerspectiveLUTProp, null);
      this._apTarget.destroy(true);
      this._apTexture!.destroy(true);
      this._apTarget = null;
      this._apTexture = null;
      this._lastAPViewVersion = -1;
      this._lastAPRadiusKm = -1;
    }
  }
}
