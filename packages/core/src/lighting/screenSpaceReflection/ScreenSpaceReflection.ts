import { MathUtil } from "@galacean/engine-math";
import type { Scene } from "../../Scene";
import { ShaderProperty } from "../../shader/ShaderProperty";
import { ScreenSpaceReflectionResolution } from "../enums/ScreenSpaceReflectionResolution";

/**
 * Scene-wide screen-space reflection settings shared by cameras with `Camera.enableScreenSpaceReflection` enabled.
 */
export class ScreenSpaceReflection {
  private static readonly _maxRoughnessProp = ShaderProperty.getByName("scene_SSRMaxRoughness");

  /**
   * Resolution scale for screen-space reflection tracing and color history.
   * @defaultValue `ScreenSpaceReflectionResolution.Half`
   */
  resolution: ScreenSpaceReflectionResolution = ScreenSpaceReflectionResolution.Half;

  private readonly _scene: Scene;
  private _intensity: number = 1.0;
  private _maxRoughness: number = 0.5;
  private _maxDistance: number = 25;
  private _thickness: number = 0.15;
  private _edgeFade: number = 0.1;

  /**
   * Global intensity multiplier for screen-space reflections.
   * Valid range: `[0, 1]`
   * @remarks Setting this to `0` skips SSR execution without triggering shader recompilation.
   * @defaultValue `1.0`
   */
  get intensity(): number {
    return this._intensity;
  }

  set intensity(value: number) {
    if (Number.isNaN(value)) {
      return;
    }
    this._intensity = MathUtil.clamp(value, 0, 1);
  }

  /**
   * Maximum material roughness eligible to receive screen-space reflections.
   * Valid range: `[0, 1]`
   * @remarks Surfaces at or above this roughness receive no reflections; setting this to `0` skips SSR execution without triggering shader recompilation.
   * @defaultValue `0.5`
   */
  get maxRoughness(): number {
    return this._maxRoughness;
  }

  set maxRoughness(value: number) {
    if (Number.isNaN(value)) {
      return;
    }
    const clamped = MathUtil.clamp(value, 0, 1);
    if (this._maxRoughness !== clamped) {
      this._maxRoughness = clamped;
      this._scene.shaderData.setFloat(ScreenSpaceReflection._maxRoughnessProp, clamped);
    }
  }

  /**
   * Maximum ray-marching distance in world-space units.
   * Valid range: `[0.1, 1000]`
   * @remarks Effectively clamped to the camera's far clip plane at runtime.
   * @defaultValue `25`
   */
  get maxDistance(): number {
    return this._maxDistance;
  }

  set maxDistance(value: number) {
    if (Number.isNaN(value)) {
      return;
    }
    this._maxDistance = MathUtil.clamp(value, 0.1, 1000);
  }

  /**
   * Minimum depth-intersection thickness in world-space units.
   * Valid range: `[0.005, 5]`
   * @remarks Smaller values reduce bleeding behind foreground objects but may miss thin geometry.
   * @defaultValue `0.15`
   */
  get thickness(): number {
    return this._thickness;
  }

  set thickness(value: number) {
    if (Number.isNaN(value)) {
      return;
    }
    this._thickness = MathUtil.clamp(value, 0.005, 5);
  }

  /**
   * Screen-border confidence fade width in normalized UV units.
   * Valid range: `[0, 0.5]`
   * @remarks Value `0` disables screen-border fade.
   * @defaultValue `0.1`
   */
  get edgeFade(): number {
    return this._edgeFade;
  }

  set edgeFade(value: number) {
    if (Number.isNaN(value)) {
      return;
    }
    this._edgeFade = MathUtil.clamp(value, 0, 0.5);
  }

  constructor(scene: Scene) {
    this._scene = scene;
    scene.shaderData.setFloat(ScreenSpaceReflection._maxRoughnessProp, this._maxRoughness);
  }

  /**
   * @internal
   */
  _isValid(): boolean {
    return this._intensity > 0 && this._maxRoughness > 0;
  }
}
