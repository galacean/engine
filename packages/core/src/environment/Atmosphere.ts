import { Color, MathUtil } from "@galacean/engine-math";
import { EnvironmentQuality } from "./enums/EnvironmentQuality";

/**
 * Physical planetary atmosphere configuration.
 * @remarks
 * Drives scene-level Rayleigh/Mie/Ozone scattering, multi-scattering, celestial light transmittance,
 * procedural sky view, and opaque/transparent aerial perspective.
 */
export class Atmosphere {
  /** Whether planetary atmosphere rendering is enabled. @defaultValue `false` */
  enabled = false;
  /** Quality budget preset balancing mobile bandwidth and physical precision. @defaultValue `EnvironmentQuality.Medium` */
  quality = EnvironmentQuality.Medium;

  private _intensity = 1.0;
  private _planetRadius = 6360.0;
  private _atmosphereHeight = 100.0;
  private readonly _groundAlbedo = new Color(0.3, 0.3, 0.3, 1.0);

  private readonly _rayleighScattering = new Color(0.175287, 0.409607, 1.0, 1.0);
  private _rayleighScatteringScale = 0.0331;
  private _rayleighScaleHeight = 8.0;

  private readonly _mieScattering = new Color(1.0, 1.0, 1.0, 1.0);
  private _mieScatteringScale = 0.003996;
  private _mieAbsorptionScale = 0.00044;
  private _mieAnisotropy = 0.8;
  private _mieScaleHeight = 1.2;

  private readonly _ozoneAbsorption = new Color(0.345561, 1.0, 0.045189, 1.0);
  private _ozoneAbsorptionScale = 0.001881;

  private _multiScatteringFactor = 1.0;
  private _aerialPerspectiveScale = 1.0;
  private _aerialPerspectiveMaxDistance = 32000.0;

  /** Global scattering radiance multiplier. @defaultValue `1.0` */
  get intensity(): number {
    return this._intensity;
  }
  set intensity(value: number) {
    this._intensity = Math.max(0.0, value);
  }

  /** Planet radius in kilometers. @defaultValue `6360` */
  get planetRadius(): number {
    return this._planetRadius;
  }
  set planetRadius(value: number) {
    this._planetRadius = Math.max(100.0, value);
  }

  /** Atmosphere shell thickness above planet surface in kilometers. @defaultValue `100` */
  get atmosphereHeight(): number {
    return this._atmosphereHeight;
  }
  set atmosphereHeight(value: number) {
    this._atmosphereHeight = MathUtil.clamp(value, 1.0, 1000.0);
  }

  /** Average planet surface albedo for multi-scattering bounce and below-horizon shading. */
  get groundAlbedo(): Color {
    return this._groundAlbedo;
  }
  set groundAlbedo(value: Color) {
    if (value !== this._groundAlbedo) this._groundAlbedo.copyFrom(value);
  }

  /** Normalized Rayleigh scattering tint color. */
  get rayleighScattering(): Color {
    return this._rayleighScattering;
  }
  set rayleighScattering(value: Color) {
    if (value !== this._rayleighScattering) this._rayleighScattering.copyFrom(value);
  }

  /** Rayleigh scattering density scale in km^-1. @defaultValue `0.0331` */
  get rayleighScatteringScale(): number {
    return this._rayleighScatteringScale;
  }
  set rayleighScatteringScale(value: number) {
    this._rayleighScatteringScale = Math.max(0.0, value);
  }

  /** Rayleigh exponential density scale height in kilometers. @defaultValue `8.0` */
  get rayleighScaleHeight(): number {
    return this._rayleighScaleHeight;
  }
  set rayleighScaleHeight(value: number) {
    this._rayleighScaleHeight = Math.max(0.1, value);
  }

  /** Normalized Mie aerosol scattering tint color. */
  get mieScattering(): Color {
    return this._mieScattering;
  }
  set mieScattering(value: Color) {
    if (value !== this._mieScattering) this._mieScattering.copyFrom(value);
  }

  /** Mie aerosol scattering scale in km^-1. @defaultValue `0.003996` */
  get mieScatteringScale(): number {
    return this._mieScatteringScale;
  }
  set mieScatteringScale(value: number) {
    this._mieScatteringScale = Math.max(0.0, value);
  }

  /** Mie aerosol absorption scale in km^-1. @defaultValue `0.00044` */
  get mieAbsorptionScale(): number {
    return this._mieAbsorptionScale;
  }
  set mieAbsorptionScale(value: number) {
    this._mieAbsorptionScale = Math.max(0.0, value);
  }

  /** Henyey-Greenstein phase anisotropy factor for Mie scattering, in `[-0.99, 0.99]`. @defaultValue `0.8` */
  get mieAnisotropy(): number {
    return this._mieAnisotropy;
  }
  set mieAnisotropy(value: number) {
    this._mieAnisotropy = MathUtil.clamp(value, -0.99, 0.99);
  }

  /** Mie aerosol exponential density scale height in kilometers. @defaultValue `1.2` */
  get mieScaleHeight(): number {
    return this._mieScaleHeight;
  }
  set mieScaleHeight(value: number) {
    this._mieScaleHeight = Math.max(0.05, value);
  }

  /** Normalized ozone absorption tint color. */
  get ozoneAbsorption(): Color {
    return this._ozoneAbsorption;
  }
  set ozoneAbsorption(value: Color) {
    if (value !== this._ozoneAbsorption) this._ozoneAbsorption.copyFrom(value);
  }

  /** Ozone absorption scale in km^-1. @defaultValue `0.001881` */
  get ozoneAbsorptionScale(): number {
    return this._ozoneAbsorptionScale;
  }
  set ozoneAbsorptionScale(value: number) {
    this._ozoneAbsorptionScale = Math.max(0.0, value);
  }

  /** Multiple scattering contribution factor, in `[0, 2]`. @defaultValue `1.0` */
  get multiScatteringFactor(): number {
    return this._multiScatteringFactor;
  }
  set multiScatteringFactor(value: number) {
    this._multiScatteringFactor = MathUtil.clamp(value, 0.0, 2.0);
  }

  /** Optical distance scale for aerial perspective. Set to `0` to disable aerial perspective. @defaultValue `1.0` */
  get aerialPerspectiveScale(): number {
    return this._aerialPerspectiveScale;
  }
  set aerialPerspectiveScale(value: number) {
    this._aerialPerspectiveScale = Math.max(0.0, value);
  }

  /** Maximum world distance (in meters) covered by aerial perspective. @defaultValue `32000` */
  get aerialPerspectiveMaxDistance(): number {
    return this._aerialPerspectiveMaxDistance;
  }
  set aerialPerspectiveMaxDistance(value: number) {
    this._aerialPerspectiveMaxDistance = Math.max(100.0, value);
  }
}
