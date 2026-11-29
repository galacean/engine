import { MathUtil } from "@galacean/engine-math";
import type { Scene } from "../../Scene";
import { ShaderMacro } from "../../shader/ShaderMacro";
import { ScreenSpaceReflectionQuality } from "./ScreenSpaceReflectionQuality";

/**
 * Screen-space reflection settings.
 */
export class ScreenSpaceReflection {
  private static readonly _enableMacro = ShaderMacro.getByName("SCENE_ENABLE_SSR");

  /**
   * Quality preset controlling trace resolution, tracing mode, ray-marching steps, temporal accumulation, and sampling reconstruction.
   * @defaultValue `ScreenSpaceReflectionQuality.Medium`
   */
  quality = ScreenSpaceReflectionQuality.Medium;

  private _scene: Scene;
  private _enabled: boolean = false;
  private _intensity: number = 1.0;
  private _maxRoughness: number = 0.6;
  private _maxDistance: number = 25;
  private _thickness: number = 0.15;
  private _edgeFade: number = 0.1;
  private _temporalBlend: number = 0.85;

  /**
   * Whether screen-space reflection is enabled.
   * @defaultValue `false`
   */
  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    if (this._enabled !== value) {
      this._enabled = value;
      this._toggleSSRMacro();
    }
  }

  /**
   * Global intensity multiplier for screen-space reflections.
   * Valid range: `[0, 1]`
   * @remarks Setting this to `0` disables reflections.
   * @defaultValue `1.0`
   */
  get intensity(): number {
    return this._intensity;
  }

  set intensity(value: number) {
    const clamped = MathUtil.clamp(value, 0, 1);
    if (this._intensity !== clamped) {
      this._intensity = clamped;
      this._toggleSSRMacro();
    }
  }

  /**
   * Maximum material roughness eligible to receive screen-space reflections.
   * Valid range: `[0, 1]`
   * @remarks Surfaces at or above this roughness receive no reflections; setting this to `0` disables reflections.
   * @defaultValue `0.6`
   */
  get maxRoughness(): number {
    return this._maxRoughness;
  }

  set maxRoughness(value: number) {
    const clamped = MathUtil.clamp(value, 0, 1);
    if (this._maxRoughness !== clamped) {
      this._maxRoughness = clamped;
      this._toggleSSRMacro();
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
    this._edgeFade = MathUtil.clamp(value, 0, 0.5);
  }

  /**
   * Maximum temporal history weight when temporal accumulation is enabled (`Medium`, `High`, and `VeryHigh` presets).
   * Valid range: `[0, 0.95]`
   * @remarks Higher values improve stability with slower response to motion; ignored on `Low`.
   * @defaultValue `0.85`
   */
  get temporalBlend(): number {
    return this._temporalBlend;
  }

  set temporalBlend(value: number) {
    this._temporalBlend = MathUtil.clamp(value, 0, 0.95);
  }

  constructor(scene: Scene) {
    this._scene = scene;
  }

  /**
   * @internal
   */
  _isValid(): boolean {
    return this._enabled && this._intensity > 0 && this._maxRoughness > 0;
  }

  private _toggleSSRMacro(): void {
    if (this._isValid()) {
      this._scene.shaderData.enableMacro(ScreenSpaceReflection._enableMacro);
    } else {
      this._scene.shaderData.disableMacro(ScreenSpaceReflection._enableMacro);
    }
  }
}
