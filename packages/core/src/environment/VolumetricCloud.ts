import { MathUtil, Vector2 } from "@galacean/engine-math";
import { Component } from "../Component";
import { Entity } from "../Entity";
import { ignoreClone } from "../clone/CloneDecorators";
import { Texture2D } from "../texture";
import { EnvironmentQuality } from "./enums/EnvironmentQuality";

/**
 * High-altitude volumetric cloud layer component with dynamic cloud shadows.
 *
 * @remarks
 * Operates independently of `Scene.background` and automatically consumes planetary atmosphere
 * transmittance and sky view when `scene.environment.atmosphere.enabled` is `true`.
 * Respects `entity.layer` vs `camera.cullingMask` and `CameraEnvironmentFlags.Clouds`.
 */
export class VolumetricCloud extends Component {
  /** Quality budget preset balancing mobile fillrate and cloud detail. @defaultValue `EnvironmentQuality.Medium` */
  quality = EnvironmentQuality.Medium;
  /** Whether clouds attenuate primary directional sunlight on scene surfaces and volumetric shafts. @defaultValue `true` */
  castShadows = true;
  /** Optional custom tileable weather map (R: coverage, G: cloud type). Uses procedural weather when `null`. */
  @ignoreClone
  weatherMap: Texture2D | null = null;

  private _altitude = 1500.0;
  private _thickness = 3000.0;
  private _coverage = 0.52;
  private _density = 1.0;
  private _cloudType = 0.45;
  private _erosion = 0.45;
  private _multiScattering = 1.0;
  private _windSpeed = 18.0;
  private readonly _windDirection = new Vector2(0.85, 0.52);
  private _shadowStrength = 0.65;

  /** @internal */
  @ignoreClone
  _windOffsetX = 0.0;
  /** @internal */
  @ignoreClone
  _windOffsetZ = 0.0;

  /** @internal */
  constructor(entity: Entity) {
    super(entity);
  }

  /** Cloud deck base altitude above sea level in meters. @defaultValue `1500` */
  get altitude(): number {
    return this._altitude;
  }
  set altitude(value: number) {
    this._altitude = Math.max(100.0, value);
  }

  /** Vertical thickness of the cloud layer in meters. @defaultValue `3000` */
  get thickness(): number {
    return this._thickness;
  }
  set thickness(value: number) {
    this._thickness = Math.max(100.0, value);
  }

  /** Global cloud coverage ratio in `[0, 1]`. @defaultValue `0.52` */
  get coverage(): number {
    return this._coverage;
  }
  set coverage(value: number) {
    this._coverage = MathUtil.clamp(value, 0.0, 1.0);
  }

  /** Extinction density multiplier (`>= 0`). @defaultValue `1.0` */
  get density(): number {
    return this._density;
  }
  set density(value: number) {
    this._density = Math.max(0.0, value);
  }

  /** Cloud morphology selector (`0`: stratus, `0.5`: cumulus, `1`: cumulonimbus). @defaultValue `0.45` */
  get cloudType(): number {
    return this._cloudType;
  }
  set cloudType(value: number) {
    this._cloudType = MathUtil.clamp(value, 0.0, 1.0);
  }

  /** High-frequency billowy edge erosion intensity in `[0, 1]`. @defaultValue `0.45` */
  get erosion(): number {
    return this._erosion;
  }
  set erosion(value: number) {
    this._erosion = MathUtil.clamp(value, 0.0, 1.0);
  }

  /** Multiple-scattering intensity (bright tops and silver-lining) in `[0, 2]`. @defaultValue `1.0` */
  get multiScattering(): number {
    return this._multiScattering;
  }
  set multiScattering(value: number) {
    this._multiScattering = MathUtil.clamp(value, 0.0, 2.0);
  }

  /** Horizontal wind drift speed in meters per second. @defaultValue `18` */
  get windSpeed(): number {
    return this._windSpeed;
  }
  set windSpeed(value: number) {
    this._windSpeed = value;
  }

  /** Horizontal wind direction vector `(x, z)`. */
  get windDirection(): Vector2 {
    return this._windDirection;
  }
  set windDirection(value: Vector2) {
    if (value !== this._windDirection) this._windDirection.copyFrom(value);
  }

  /** Maximum shadow attenuation strength on sunlit terrain in `[0, 1]`. @defaultValue `0.65` */
  get shadowStrength(): number {
    return this._shadowStrength;
  }
  set shadowStrength(value: number) {
    this._shadowStrength = MathUtil.clamp(value, 0.0, 1.0);
  }

  /** @internal */
  override _onEnable(): void {
    this.scene?.environment._addVolumetricCloud(this);
  }

  /** @internal */
  override _onDisable(): void {
    this.scene?.environment._removeVolumetricCloud(this);
  }

  /** @internal */
  override _onDestroy(): void {
    this.scene?.environment._removeVolumetricCloud(this);
    this.weatherMap = null;
    super._onDestroy();
  }
}
