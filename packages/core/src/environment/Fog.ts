import { Color, MathUtil, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import type { Scene } from "../Scene";
import { Logger } from "../base/Logger";
import { CameraEnvironmentFlags } from "../enums/CameraEnvironmentFlags";
import { DepthTextureMode } from "../enums/DepthTextureMode";
import { DiffuseMode } from "../lighting/enums/DiffuseMode";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderProperty } from "../shader/ShaderProperty";
import { ShadowType } from "../shadow/enum/ShadowType";
import { TextureFormat } from "../texture/enums/TextureFormat";
import { FogColorMode } from "./enums/FogColorMode";
import { FogMode } from "./enums/FogMode";
import { FogVolumetricQuality } from "./enums/FogVolumetricQuality";

/**
 * Physical fog settings for a scene.
 */
export class Fog {
  private static _heightFogMacro = ShaderMacro.getByName("CAMERA_FOG_MODE", "1");
  private static _volumetricFogMacro = ShaderMacro.getByName("CAMERA_FOG_MODE", "2");
  private static _skyFogColorMacro = ShaderMacro.getByName("CAMERA_FOG_COLOR_SKY");

  private static _fogColorProperty = ShaderProperty.getByName("camera_FogColor");
  private static _fogParamsProperty = ShaderProperty.getByName("camera_FogParams");

  private _scene: Scene;
  private _mode: FogMode = FogMode.None;
  private _density: number = 0.01;
  private _baseHeight: number = 0;
  private _heightFalloff: number = 0.2;
  private _startDistance: number = 0;
  private _maxOpacity: number = 1;
  private _colorMode: FogColorMode = FogColorMode.Constant;
  private _color: Color = new Color(1, 1, 1, 1);

  private _volumetricQuality: FogVolumetricQuality = FogVolumetricQuality.Medium;
  private _volumetricMaxDistance: number = 80;
  private _scatteringIntensity: number = 1;
  private _scatteringAnisotropy: number = 0.55;
  private _scatteringAlbedo: Color = new Color(1, 1, 1, 1);

  private _shaderParams: Vector4 | null = null;
  private _shaderColor: Vector4 | null = null;
  private _volumetricParams: Vector4 | null = null;
  private _skyFallbackWarned: boolean = false;

  /**
   * Global fog mode.
   * @defaultValue `FogMode.None`
   */
  get mode(): FogMode {
    return this._mode;
  }

  set mode(value: FogMode) {
    if (this._mode !== value) {
      this._mode = value;
      if (value === FogMode.None) {
        this._shaderParams = null;
        this._shaderColor = null;
        this._skyFallbackWarned = false;
      }
    }
  }

  /**
   * Extinction density at `baseHeight` (1 / meter).
   * @defaultValue `0.01`
   */
  get density(): number {
    return this._density;
  }

  set density(value: number) {
    this._density = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Reference world-space altitude (meters) where fog reaches `density`.
   * @defaultValue `0`
   */
  get baseHeight(): number {
    return this._baseHeight;
  }

  set baseHeight(value: number) {
    this._baseHeight = Number.isFinite(value) ? value : 0;
  }

  /**
   * Exponential vertical falloff rate (1 / meter).
   * @remarks Setting to `0` yields uniform exponential fog independent of altitude.
   * @defaultValue `0.2`
   */
  get heightFalloff(): number {
    return this._heightFalloff;
  }

  set heightFalloff(value: number) {
    this._heightFalloff = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Distance from the camera (meters) before fog begins accumulating.
   * @defaultValue `0`
   */
  get startDistance(): number {
    return this._startDistance;
  }

  set startDistance(value: number) {
    this._startDistance = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Maximum fog opacity in `[0, 1]`.
   * @remarks `0` eliminates fog extinction/inscattering; `1` allows full extinction.
   * @defaultValue `1`
   */
  get maxOpacity(): number {
    return this._maxOpacity;
  }

  set maxOpacity(value: number) {
    this._maxOpacity = value >= 1 ? 1 : value > 0 ? value : 0;
  }

  /**
   * Fog inscattering color mode.
   * @defaultValue `FogColorMode.Constant`
   */
  get colorMode(): FogColorMode {
    return this._colorMode;
  }

  set colorMode(value: FogColorMode) {
    if (this._colorMode !== value) {
      this._colorMode = value;
      this._skyFallbackWarned = false;
    }
  }

  /**
   * Fog color (linear RGB).
   * @remarks Acts as a tint multiplier when `colorMode` is `FogColorMode.Sky`.
   * @defaultValue `new Color(1, 1, 1, 1)`
   */
  get color(): Color {
    return this._color;
  }

  set color(value: Color) {
    if (this._color !== value) {
      this._color.copyFrom(value);
    }
  }

  /**
   * Quality tier for volumetric fog scattering when `mode` is `FogMode.Volumetric`.
   * @defaultValue `FogVolumetricQuality.Medium`
   */
  get volumetricQuality(): FogVolumetricQuality {
    return this._volumetricQuality;
  }

  set volumetricQuality(value: FogVolumetricQuality) {
    this._volumetricQuality = value;
  }

  /**
   * Maximum distance from the camera (meters) over which volumetric scattering is integrated.
   * @defaultValue `80`
   */
  get volumetricMaxDistance(): number {
    return this._volumetricMaxDistance;
  }

  set volumetricMaxDistance(value: number) {
    this._volumetricMaxDistance = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Global multiplier for volumetric light in-scattering intensity.
   * @defaultValue `1`
   */
  get scatteringIntensity(): number {
    return this._scatteringIntensity;
  }

  set scatteringIntensity(value: number) {
    this._scatteringIntensity = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Phase function anisotropy factor `g` in `[-0.85, 0.92]`.
   * @remarks Positive values concentrate forward Mie scattering toward the light source.
   * @defaultValue `0.55`
   */
  get scatteringAnisotropy(): number {
    return this._scatteringAnisotropy;
  }

  set scatteringAnisotropy(value: number) {
    this._scatteringAnisotropy = Number.isFinite(value) ? MathUtil.clamp(value, -0.85, 0.92) : 0;
  }

  /**
   * Scattering albedo tint (linear RGB) applied to volumetric in-scattered light.
   * @defaultValue `new Color(1, 1, 1, 1)`
   */
  get scatteringAlbedo(): Color {
    return this._scatteringAlbedo;
  }

  set scatteringAlbedo(value: Color) {
    if (this._scatteringAlbedo !== value) {
      this._scatteringAlbedo.copyFrom(value);
    }
  }

  /**
   * @internal
   */
  constructor(scene: Scene) {
    this._scene = scene;
  }

  /**
   * @internal
   */
  _hasActiveVolumetricLight(): boolean {
    if (this._scatteringIntensity <= 0) {
      return false;
    }
    const lightManager = this._scene._lightManager;
    const sun = lightManager._sunlight;
    if (sun && sun.volumetricScatteringIntensity > 0 && this._scene.castShadows && sun.shadowType !== ShadowType.None) {
      return true;
    }
    const pointLights = lightManager._pointLights;
    for (let i = 0, n = pointLights.length; i < n; i++) {
      if (pointLights.get(i).volumetricScatteringIntensity > 0) {
        return true;
      }
    }
    const spotLights = lightManager._spotLights;
    for (let i = 0, n = spotLights.length; i < n; i++) {
      if (spotLights.get(i).volumetricScatteringIntensity > 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * @internal
   */
  _is3DVolumetricGlobalActive(camera: Camera, depthReady: boolean): boolean {
    if (
      this._mode !== FogMode.Volumetric ||
      this._volumetricQuality === FogVolumetricQuality.Low ||
      !depthReady ||
      (camera.environmentFlags & CameraEnvironmentFlags.Fog) === 0 ||
      this._density <= 0 ||
      this._volumetricMaxDistance <= 0
    ) {
      return false;
    }
    if (this._maxOpacity <= 0 && !this._hasActiveVolumetricLight()) {
      return false;
    }
    const rhi = camera.engine._hardwareRenderer;
    return (
      rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat) ||
      (this._maxOpacity <= 0 && rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat))
    );
  }

  /**
   * @internal
   */
  _updateCameraShaderData(camera: Camera, allowVolumetric: boolean = true): void {
    const fogFlag = (camera.environmentFlags & CameraEnvironmentFlags.Fog) !== 0;
    const globalEnabled = this._mode !== FogMode.None && fogFlag;
    const depthReady = allowVolumetric && this._hasDepthTextureForVolumetric(camera);

    const global3DActive = allowVolumetric && this._is3DVolumetricGlobalActive(camera, depthReady);
    const local3DActive =
      allowVolumetric &&
      depthReady &&
      fogFlag &&
      camera.engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat) &&
      this._scene.environment._hasVisibleLocalFogVolumes(camera);
    const volumetric3DActive = global3DActive || local3DActive;

    const fogModeValue = volumetric3DActive ? 2 : globalEnabled ? 1 : 0;
    const isSkyColor = globalEnabled && this._colorMode === FogColorMode.Sky;
    const targetState = fogModeValue === 0 ? 0 : fogModeValue * 2 + (isSkyColor ? 1 : 0);
    const cameraShaderData = camera.shaderData;

    if (camera._appliedFogState !== targetState) {
      camera._appliedFogState = targetState;
      if (fogModeValue === 1) {
        cameraShaderData.enableMacro(Fog._heightFogMacro);
      } else if (fogModeValue === 2) {
        cameraShaderData.enableMacro(Fog._volumetricFogMacro);
      } else {
        cameraShaderData.disableMacro(Fog._heightFogMacro);
      }

      if (isSkyColor) {
        cameraShaderData.enableMacro(Fog._skyFogColorMacro);
      } else {
        cameraShaderData.disableMacro(Fog._skyFogColorMacro);
      }

      if (fogModeValue === 0) {
        cameraShaderData.setVector4(Fog._fogParamsProperty, null!);
        cameraShaderData.setVector4(Fog._fogColorProperty, null!);
        cameraShaderData.setVector4(Camera._cameraVolumetricParamsProperty, null!);
      }
    }

    if (fogModeValue === 0) {
      return;
    }

    if (isSkyColor) {
      const { ambientLight } = this._scene;
      const hasSkySource =
        ambientLight.specularTexture != null || ambientLight.diffuseMode === DiffuseMode.SphericalHarmonics;
      if (hasSkySource) {
        this._skyFallbackWarned = false;
      } else if (!this._skyFallbackWarned) {
        this._skyFallbackWarned = true;
        Logger.warn(
          "FogColorMode.Sky requires scene.ambientLight.specularTexture or SphericalHarmonics for directional sky color; falling back to ambientLight.diffuseSolidColor."
        );
      }
    }

    const shaderParams = (this._shaderParams ??= new Vector4());
    const shaderColor = (this._shaderColor ??= new Vector4());
    if (globalEnabled) {
      shaderParams.set(this._density, this._baseHeight, this._heightFalloff, this._startDistance);
      shaderColor.set(this._color.r, this._color.g, this._color.b, this._maxOpacity);
    } else {
      // Standalone LocalFogVolume mode with global FogMode.None: zero global density
      shaderParams.set(0, 0, 0, 0);
      shaderColor.set(0, 0, 0, 0);
    }
    cameraShaderData.setVector4(Fog._fogParamsProperty, shaderParams);
    cameraShaderData.setVector4(Fog._fogColorProperty, shaderColor);

    if (fogModeValue === 2) {
      const volParams = (this._volumetricParams ??= new Vector4());
      const effectiveVolMaxDist = global3DActive ? Math.min(this._volumetricMaxDistance, camera.farClipPlane) : 0;
      volParams.set(effectiveVolMaxDist, camera.nearClipPlane, camera.farClipPlane, 1);
      cameraShaderData.setVector4(Camera._cameraVolumetricParamsProperty, volParams);
    }
  }

  /**
   * @internal
   */
  _hasDepthTextureForVolumetric(camera: Camera): boolean {
    const effectiveDepthMode = this._scene.ambientOcclusion._isValid()
      ? DepthTextureMode.PrePass
      : camera.depthTextureMode;
    if (effectiveDepthMode === DepthTextureMode.PrePass) {
      return true;
    }
    if (effectiveDepthMode === DepthTextureMode.CopyAfterOpaque) {
      const depthFormat = camera._getActiveDepthFormat();
      const viewport = camera.pixelViewport;
      return (
        depthFormat != null &&
        depthFormat !== TextureFormat.Stencil &&
        Math.trunc(viewport.width) > 0 &&
        Math.trunc(viewport.height) > 0
      );
    }
    return false;
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._shaderParams = null;
    this._shaderColor = null;
    this._volumetricParams = null;
    this._scene = null!;
  }
}
