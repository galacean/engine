import { Matrix, Quaternion, Vector3 } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import type { Layer } from "../Layer";

/**
 * @internal
 */
export class PhysicsUtils {
  private static readonly _frameRotation = new Quaternion();

  static differsExact(a: Vector3, b: Vector3): boolean {
    return a.x !== b.x || a.y !== b.y || a.z !== b.z;
  }

  static isFiniteVectorF32(value: Vector3): boolean {
    return (
      Number.isFinite(Math.fround(value.x)) &&
      Number.isFinite(Math.fround(value.y)) &&
      Number.isFinite(Math.fround(value.z))
    );
  }

  /** Compare positions submitted directly as native Float32 vectors. */
  static differsF32(a: Vector3, b: Vector3): boolean {
    return (
      PhysicsUtils._componentDiffersF32(a.x, b.x) ||
      PhysicsUtils._componentDiffersF32(a.y, b.y) ||
      PhysicsUtils._componentDiffersF32(a.z, b.z)
    );
  }

  /** Compare orientations after the same normalization and Float32 conversion as the native pose. */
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

  /** Whether the value is a positive, normal, finite Float32 extent safe for native physics geometry. */
  static isValidPositiveFloat32(value: number): boolean {
    const f = Math.fround(value);
    return f >= 1.17549435e-38 && Number.isFinite(f);
  }

  static isValidBoxExtents(halfExtents: Vector3): boolean {
    return (
      PhysicsUtils.isValidPositiveFloat32(halfExtents.x) &&
      PhysicsUtils.isValidPositiveFloat32(halfExtents.y) &&
      PhysicsUtils.isValidPositiveFloat32(halfExtents.z)
    );
  }

  /** Validate that a scalar parameter is finite and clamp negative values to 0. */
  static clampNonNegative(value: number, property: string): number {
    if (!Number.isFinite(value)) {
      throw new Error(`${property} must be finite.`);
    }
    return Math.max(0, value);
  }

  /** Return the unit vector for a validated nonzero direction, including subnormal components. */
  static normalizeDirection(value: Vector3, out: Vector3): Vector3 {
    const scale = Math.max(Math.abs(value.x), Math.abs(value.y), Math.abs(value.z));
    const x = value.x / scale;
    const y = value.y / scale;
    const z = value.z / scale;
    const length = Math.sqrt(x * x + y * y + z * z);
    return out.set(x / length, y / length, z / length);
  }

  /** Validate component edits atomically before notifying a consumer of the new direction. */
  static observeDirection(value: Vector3, property: string, allowZero: boolean, apply: () => void): void {
    let { x: lastX, y: lastY, z: lastZ } = value;
    value._onValueChanged = () => {
      const { x, y, z } = value;
      if (x === lastX && y === lastY && z === lastZ) return;
      const length = Math.hypot(x, y, z);
      if (!Number.isFinite(length) || (!allowZero && length === 0)) {
        // Vector3 notifies after writing. Restore the last accepted input, including its magnitude.
        value.set(lastX, lastY, lastZ);
        throw new Error(`${property} must be ${allowZero ? "finite" : "finite and nonzero"}.`);
      }
      // A magnitude-only edit must not reposition a live controller or wake a joint.
      const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
      const previousScale = Math.max(Math.abs(lastX), Math.abs(lastY), Math.abs(lastZ));
      const changed =
        length !== 0 &&
        (previousScale === 0 ||
          x / scale !== lastX / previousScale ||
          y / scale !== lastY / previousScale ||
          z / scale !== lastZ / previousScale);
      lastX = x;
      lastY = y;
      lastZ = z;
      if (changed) apply();
    };
  }

  /** Scale a local offset into the Entity's rotation-aligned actor frame. */
  static scaleToActorFrame(entity: Entity, local: Vector3, out: Vector3): void {
    const scale = PhysicsUtils._getDiagonalScale(entity);
    if (scale) return Vector3.multiply(local, scale, out);
    const transform = entity.transform;
    Vector3.transformNormal(local, transform.worldMatrix, out);
    const rotation = PhysicsUtils._frameRotation;
    Quaternion.normalize(transform.worldRotationQuaternion, rotation);
    out.transformByQuat(rotation.conjugate());
  }

  /** Recover a local anchor from a world offset measured from the simulated actor's origin. */
  static tryWorldOffsetToLocal(entity: Entity, offset: Vector3, inverseActorRotation: Quaternion): boolean {
    if (offset.x === 0 && offset.y === 0 && offset.z === 0) return true;
    const basis = entity.transform.worldMatrix.elements;
    const determinant = PhysicsUtils._linearDeterminant(basis);
    if (!determinant) return false;
    // A rounded world matrix can regain rank after a local transform loses an axis.
    if (entity.parent) {
      for (let node: Entity | null = entity; node; node = node.parent) {
        if (!PhysicsUtils._linearDeterminant(node.transform.localMatrix.elements)) return false;
      }
    }
    const scale = PhysicsUtils._getDiagonalScale(entity);
    if (scale) {
      offset.transformByQuat(inverseActorRotation).divide(scale);
    } else {
      const { x, y, z } = offset;
      offset.set(
        PhysicsUtils._linearDeterminant(basis, 4, 8, x, y, z) / determinant,
        PhysicsUtils._linearDeterminant(basis, 8, 0, x, y, z) / determinant,
        PhysicsUtils._linearDeterminant(basis, 0, 4, x, y, z) / determinant
      );
    }
    return true;
  }

  /** Return the bit index (0-31) of a single collision layer, throwing if multiple or no bits are set. */
  static getLayerIndex(layer: Layer): number {
    const index = 31 - Math.clz32(layer);
    if ((1 << index) >>> 0 !== layer) {
      throw new Error("Collision layer must be a single layer (Layer.Layer0 to Layer.Layer31)");
    }
    return index;
  }

  private static _linearDeterminant(e: Float32Array, a = 4, b = 8, x = e[0], y = e[1], z = e[2]): number {
    const dx = x * (e[a + 1] * e[b + 2] - e[a + 2] * e[b + 1]);
    const dy = y * (e[a + 2] * e[b] - e[a] * e[b + 2]);
    const dz = z * (e[a] * e[b + 1] - e[a + 1] * e[b]);
    const det = dx + dy + dz;
    // Keep Float32 precision in the solve when the cofactor terms cancel.
    if (!(Math.abs(det) < 2 ** -24 * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz)))) return det;

    // One binary radix digit covers a Float32 fraction, two cover the smallest Float64 (2^-1074).
    const radix = 2 ** 537;
    const unit = BigInt(radix);
    const n = (i: number): bigint => BigInt(e[i] * radix);
    const fixed = (value: number): bigint => {
      if (Number.isInteger(value)) return BigInt(value) * unit * unit;
      const scaled = value * radix;
      return Number.isInteger(scaled) ? BigInt(scaled) * unit : BigInt(scaled * radix);
    };
    let sum =
      fixed(x) * (n(a + 1) * n(b + 2) - n(a + 2) * n(b + 1)) +
      fixed(y) * (n(a + 2) * n(b) - n(a) * n(b + 2)) +
      fixed(z) * (n(a) * n(b + 1) - n(a + 1) * n(b));
    // Divide out four radix digits without overflowing the intermediate Number.
    let fraction = 0;
    for (let i = 0; i < 4; i++) {
      fraction = (Number(sum % unit) + fraction) / radix;
      sum /= unit;
    }
    return Number(sum) + fraction;
  }

  private static _getDiagonalScale(entity: Entity): Vector3 | null {
    const transform = entity.transform;
    // Consume WorldScale so a subsequent edit can notify the joint again.
    const scale = transform.lossyWorldScale;
    if (Matrix._matchesTRS(transform.worldMatrix, scale, transform.worldRotationQuaternion)) return scale;
    // The parent's uniform classification already covers all ancestors, including authored local matrices.
    return entity.parent?.transform._getWorldUniformScaling() &&
      Matrix._matchesTRS(transform.localMatrix, transform.scale, transform.rotationQuaternion)
      ? scale
      : null;
  }

  private static _componentDiffersF32(a: number, b: number): boolean {
    return a !== b && Math.fround(a) !== Math.fround(b);
  }
}
