import { Color, MathUtil, Vector3 } from "@galacean/engine-math";
import { Component } from "../Component";
import { ignoreClone } from "../clone/CloneDecorators";
import { LocalFogVolumeShape } from "./enums/LocalFogVolumeShape";

/**
 * Spatial 3D localized fog volume component.
 * @remarks
 * Operates independently of global `scene.environment.fog.mode` (remains active even when global fog is `FogMode.None`),
 * follows the entity's world transform, and is filtered by `camera.cullingMask` and `CameraEnvironmentFlags.Fog`.
 */
export class LocalFogVolume extends Component {
  /** @internal */
  @ignoreClone
  _volumeIndex: number = -1;

  private _shape: LocalFogVolumeShape = LocalFogVolumeShape.Sphere;
  private _size: Vector3 = new Vector3(10, 4, 10);
  private _density: number = 0.2;
  private _albedo: Color = new Color(1, 1, 1, 1);
  private _edgeFalloff: number = 0.5;
  private _heightFalloff: number = 0;
  private _scatteringAnisotropy: number = 0.5;

  /**
   * Volume shape (`Box` or `Sphere`).
   * @defaultValue `LocalFogVolumeShape.Sphere`
   */
  get shape(): LocalFogVolumeShape {
    return this._shape;
  }

  set shape(value: LocalFogVolumeShape) {
    this._shape = value;
  }

  /**
   * Local-space dimensions (width, height, depth) in meters before entity scale.
   * @defaultValue `new Vector3(10, 4, 10)`
   */
  get size(): Vector3 {
    return this._size;
  }

  set size(value: Vector3) {
    if (this._size !== value) {
      this._size.copyFrom(value);
    }
  }

  /**
   * Peak extinction density inside the volume (1 / meter).
   * @defaultValue `0.2`
   */
  get density(): number {
    return this._density;
  }

  set density(value: number) {
    this._density = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Single-scattering albedo and ambient tint (linear RGB).
   * @defaultValue `new Color(1, 1, 1, 1)`
   */
  get albedo(): Color {
    return this._albedo;
  }

  set albedo(value: Color) {
    if (this._albedo !== value) {
      this._albedo.copyFrom(value);
    }
  }

  /**
   * Normalized boundary feathering width in `[0, 1]`.
   * @remarks `0` produces a crisp volume boundary; `1` fades continuously from center to edge.
   * @defaultValue `0.5`
   */
  get edgeFalloff(): number {
    return this._edgeFalloff;
  }

  set edgeFalloff(value: number) {
    this._edgeFalloff = Number.isFinite(value) ? MathUtil.clamp(value, 0, 1) : 0;
  }

  /**
   * Exponential vertical density falloff from bottom to top inside the volume.
   * @defaultValue `0`
   */
  get heightFalloff(): number {
    return this._heightFalloff;
  }

  set heightFalloff(value: number) {
    this._heightFalloff = Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * Phase function anisotropy factor `g` in `[-0.85, 0.92]` for light scattered inside this volume.
   * @defaultValue `0.5`
   */
  get scatteringAnisotropy(): number {
    return this._scatteringAnisotropy;
  }

  set scatteringAnisotropy(value: number) {
    this._scatteringAnisotropy = Number.isFinite(value) ? MathUtil.clamp(value, -0.85, 0.92) : 0;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this.scene!.environment._attachLocalFogVolume(this);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this.scene!.environment._detachLocalFogVolume(this);
  }
}
