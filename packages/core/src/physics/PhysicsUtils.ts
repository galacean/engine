import { IPhysics } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import type { Engine } from "../Engine";
import type { Layer } from "../Layer";

/**
 * @internal
 */
export class PhysicsUtils {
  private static readonly _minNormalFloat32 = 2 ** -126;

  static requireNativePhysics(engine: Engine): IPhysics {
    const nativePhysics = engine._nativePhysics;
    if (!nativePhysics) throw new Error("Physics is not initialized on this Engine.");
    return nativePhysics;
  }

  static removeIndexed<K extends string>(list: Record<K, number>[], item: Record<K, number>, key: K): void {
    const index = item[key];
    if (index === -1) return;

    const last = list.pop()!;
    if (last !== item) {
      list[index] = last;
      last[key] = index;
    }
    item[key] = -1;
  }

  static copySilent(target: Vector3 | undefined, source: Vector3): void {
    if (!target) return;
    const notify = target._onValueChanged;
    target._onValueChanged = null;
    target.copyFrom(source);
    target._onValueChanged = notify;
  }

  static hasNonZeroComponents(value?: Vector3): value is Vector3 {
    return !!value && (value.x !== 0 || value.y !== 0 || value.z !== 0);
  }

  static isFiniteFloat32(value: number): boolean {
    return Number.isFinite(Math.fround(value));
  }

  static isFiniteVectorF32(value: Vector3): boolean {
    return (
      Number.isFinite(Math.fround(value.x)) &&
      Number.isFinite(Math.fround(value.y)) &&
      Number.isFinite(Math.fround(value.z))
    );
  }

  static validateFiniteVectorF32(value: Vector3, property: string): void {
    if (!PhysicsUtils.isFiniteVectorF32(value)) {
      throw new Error(`${property} must have finite Float32 components.`);
    }
  }

  static isValidPose(position: Vector3, rotation: Quaternion): boolean {
    const length = rotation.length();
    return PhysicsUtils.isFiniteVectorF32(position) && length > 1e-6 && Number.isFinite(length);
  }

  // Compare positions submitted directly as native Float32 vectors.
  static differsF32(a: Vector3, b: Vector3): boolean {
    return (
      PhysicsUtils._componentDiffersF32(a.x, b.x) ||
      PhysicsUtils._componentDiffersF32(a.y, b.y) ||
      PhysicsUtils._componentDiffersF32(a.z, b.z)
    );
  }

  // Compare positions at the native Float64 precision.
  static differsF64(a: Vector3, b: Vector3): boolean {
    return a.x !== b.x || a.y !== b.y || a.z !== b.z;
  }

  // Compare orientations after the same normalization and Float32 conversion as the native pose.
  static rotationDiffersF32(a: Quaternion, b: Quaternion): boolean {
    if (a.x === b.x && a.y === b.y && a.z === b.z && a.w === b.w) return false;
    const scaleA = 1 / a.length();
    const scaleB = (Quaternion.dot(a, b) < 0 ? -1 : 1) / b.length();
    return (
      PhysicsUtils._componentDiffersF32(a.x * scaleA, b.x * scaleB) ||
      PhysicsUtils._componentDiffersF32(a.y * scaleA, b.y * scaleB) ||
      PhysicsUtils._componentDiffersF32(a.z * scaleA, b.z * scaleB) ||
      PhysicsUtils._componentDiffersF32(a.w * scaleA, b.w * scaleB)
    );
  }

  static poseDiffersF32(pos: Vector3, rot: Quaternion, prevPos: Vector3, prevRot: Quaternion): boolean {
    return PhysicsUtils.differsF32(pos, prevPos) || PhysicsUtils.rotationDiffersF32(rot, prevRot);
  }

  static isValidPositiveFloat32(value: number): boolean {
    const f = Math.fround(value);
    return f >= PhysicsUtils._minNormalFloat32 && Number.isFinite(f);
  }

  static isZeroOrPositiveFloat32(value: number): boolean {
    return value === 0 || PhysicsUtils.isValidPositiveFloat32(value);
  }

  static isValidVec3(value: Vector3, validator: (component: number) => boolean): boolean {
    return validator(value.x) && validator(value.y) && validator(value.z);
  }

  // Returns the cylindrical half-height, zero for a sphere, or NaN for invalid dimensions.
  static getCapsuleHalfHeight(radius: number, totalHeight: number): number {
    if (totalHeight < 0 || !PhysicsUtils.isValidPositiveFloat32(radius)) return NaN;
    const halfHeight = totalHeight * 0.5 - radius;
    const nativeHeight = Math.fround(halfHeight);
    if (!Number.isFinite(nativeHeight)) return NaN;
    return nativeHeight >= PhysicsUtils._minNormalFloat32 ? halfHeight : 0;
  }

  // Validate that a scalar parameter is finite and clamp negative values to 0.
  static clampNonNegative(value: number, property: string): number {
    if (!Number.isFinite(value)) throw new Error(`${property} must be finite.`);
    return Math.max(0, value);
  }

  static clampNonNegativeFloat32(value: number, property: string): number {
    if (!PhysicsUtils.isFiniteFloat32(value)) throw new Error(`${property} must fit in a finite Float32.`);
    if (value >= 0) return value;
    console.error(`${property} cannot be negative. Clamped ${value} to 0.`);
    return 0;
  }

  static validateNonNegative(value: number, property: string): void {
    if (!(value >= 0)) throw new Error(`${property} must be nonnegative.`);
  }

  static validateNonNegativeFloat32(value: number, property: string): void {
    if (value < 0 || !PhysicsUtils.isFiniteFloat32(value)) {
      throw new Error(`${property} must be nonnegative and fit in Float32.`);
    }
  }

  // Return the bit index (0-31) of a single collision layer, throwing if multiple or no bits are set.
  static getLayerIndex(layer: Layer): number {
    const index = 31 - Math.clz32(layer);
    if ((1 << index) >>> 0 !== layer) {
      throw new Error("Collision layer must be a single layer (Layer.Layer0 to Layer.Layer31)");
    }
    return index;
  }

  private static _componentDiffersF32(a: number, b: number): boolean {
    return a !== b && Math.fround(a) !== Math.fround(b);
  }
}
