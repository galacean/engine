import { Color, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../Camera";
import type { Scene } from "../Scene";
import { Logger } from "../base/Logger";
import { CameraEnvironmentFlags } from "../enums/CameraEnvironmentFlags";
import { DiffuseMode } from "../lighting/enums/DiffuseMode";
import { ShaderMacro } from "../shader/ShaderMacro";
import { ShaderProperty } from "../shader/ShaderProperty";
import { FogColorMode } from "./enums/FogColorMode";
import { FogMode } from "./enums/FogMode";

/**
 * Physical height fog settings for a scene.
 */
export class Fog {
  private static _heightFogMacro = ShaderMacro.getByName("CAMERA_FOG_MODE", "1");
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

  private _shaderParams: Vector4 | null = null;
  private _shaderColor: Vector4 | null = null;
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
   * @internal
   */
  constructor(scene: Scene) {
    this._scene = scene;
  }

  /**
   * @internal
   */
  _updateCameraShaderData(camera: Camera): void {
    const fogActive = this._mode === FogMode.Height && (camera.environmentFlags & CameraEnvironmentFlags.Fog) !== 0;
    const isSkyColor = this._colorMode === FogColorMode.Sky;
    const targetState = fogActive ? (isSkyColor ? 2 : 1) : 0;
    const cameraShaderData = camera.shaderData;

    if (camera._appliedFogState !== targetState) {
      camera._appliedFogState = targetState;
      if (fogActive) {
        cameraShaderData.enableMacro(Fog._heightFogMacro);
        if (isSkyColor) {
          cameraShaderData.enableMacro(Fog._skyFogColorMacro);
        } else {
          cameraShaderData.disableMacro(Fog._skyFogColorMacro);
        }
      } else {
        cameraShaderData.disableMacro(Fog._heightFogMacro);
        cameraShaderData.disableMacro(Fog._skyFogColorMacro);
        cameraShaderData.setVector4(Fog._fogParamsProperty, null!);
        cameraShaderData.setVector4(Fog._fogColorProperty, null!);
      }
    }

    if (!fogActive) {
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
    shaderParams.set(this._density, this._baseHeight, this._heightFalloff, this._startDistance);
    shaderColor.set(this._color.r, this._color.g, this._color.b, this._maxOpacity);
    cameraShaderData.setVector4(Fog._fogParamsProperty, shaderParams);
    cameraShaderData.setVector4(Fog._fogColorProperty, shaderColor);
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._shaderParams = null;
    this._shaderColor = null;
    this._scene = null!;
  }
}
