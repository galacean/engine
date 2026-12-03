import { Quaternion, Vector3 } from "@galacean/engine-math";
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
    const scale = PhysicsUtils._getAlignedScale(entity);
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
    // A flattened ancestor can leave a nonzero determinant after Float32 matrix multiplication.
    for (let node: Entity | null = entity; node; node = node.parent) {
      const { x, y, z } = node.transform.scale;
      if (x === 0 || y === 0 || z === 0) return false;
    }
    const [ax, ay, az, , bx, by, bz, , cx, cy, cz] = entity.transform.worldMatrix.elements;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    const dx = ax * nx,
      dy = ay * ny,
      dz = az * nz;
    const det = dx + dy + dz;
    // Cancellation can leave a rounding residual even for identical columns.
    if (!(Math.abs(det) > Number.EPSILON * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz)))) return false;

    const scale = PhysicsUtils._getAlignedScale(entity);
    if (scale) {
      offset.transformByQuat(inverseActorRotation).divide(scale);
    } else {
      // Apply the reciprocal basis directly. Storing an inverse matrix rounds thin axes to Float32 too early.
      const { x, y, z } = offset;
      offset.set(
        (nx * x + ny * y + nz * z) / det,
        ((cy * az - cz * ay) * x + (cz * ax - cx * az) * y + (cx * ay - cy * ax) * z) / det,
        ((ay * bz - az * by) * x + (az * bx - ax * bz) * y + (ax * by - ay * bx) * z) / det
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

  private static _getAlignedScale(entity: Entity): Vector3 | null {
    // Reading the scale rearms WorldScale notifications even when a rotated child inherits shear.
    const scale = entity.transform.lossyWorldScale;
    while (entity.parent && !entity.parent.transform._getWorldUniformScaling()) {
      const { x, y, z } = entity.transform.rotationQuaternion;
      if (x !== 0 || y !== 0 || z !== 0) return null;
      entity = entity.parent;
    }
    return scale;
  }

  private static _componentDiffersF32(a: number, b: number): boolean {
    return a !== b && Math.fround(a) !== Math.fround(b);
  }
}
