import { Matrix3x3, Quaternion, Vector3 } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import type { Layer } from "../Layer";

/**
 * @internal
 */
export class PhysicsUtils {
  private static readonly _frameRotation = new Quaternion();
  private static readonly _rotationAxes = new Matrix3x3();
  private static readonly _anchorRows = [new Float64Array(4), new Float64Array(4), new Float64Array(4)];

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
    // Matrix multiplication can round a hierarchy with a flattened ancestor back to full rank.
    if (entity.parent) {
      for (let node: Entity | null = entity; node; node = node.parent) {
        if (!PhysicsUtils._solveBasis(node.transform.localMatrix.elements)) return false;
      }
    }
    const scale = PhysicsUtils._getDiagonalScale(entity);
    if (!PhysicsUtils._solveBasis(entity.transform.worldMatrix.elements, scale ? undefined : offset)) return false;
    if (scale) offset.transformByQuat(inverseActorRotation).divide(scale);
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

  /** Test the rank of a Float32 basis and optionally solve basis * local = offset. */
  private static _solveBasis(basis: Float32Array, offset?: Vector3): boolean {
    const rows = PhysicsUtils._anchorRows;
    for (let i = 0; i < 3; i++) {
      const row = rows[i];
      row[0] = basis[i];
      row[1] = basis[i + 4];
      row[2] = basis[i + 8];
    }
    if (offset) {
      rows[0][3] = offset.x;
      rows[1][3] = offset.y;
      rows[2][3] = offset.z;
    }
    const width = offset ? 4 : 3;
    for (let col = 0; col < 3; col++) {
      let pivot = col;
      for (let r = col + 1; r < 3; r++) {
        if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
      }
      const top = rows[pivot];
      const start = col * 4;
      // A thin independent axis has a small pivot and a proportionally small original column.
      const scale = Math.max(Math.abs(basis[start]), Math.abs(basis[start + 1]), Math.abs(basis[start + 2]));
      if (!(Math.abs(top[col]) > scale * 2 ** -24)) return false;
      rows[pivot] = rows[col];
      rows[col] = top;
      for (let r = col + 1; r < 3; r++) {
        const row = rows[r];
        const factor = row[col] / top[col];
        for (let j = col + 1; j < width; j++) row[j] -= factor * top[j];
      }
    }
    if (offset) {
      const [a, b, c] = rows;
      const z = c[3] / c[2];
      const y = (b[3] - b[2] * z) / b[1];
      offset.set((a[3] - a[1] * y - a[2] * z) / a[0], y, z);
    }
    return true;
  }

  private static _getDiagonalScale(entity: Entity): Vector3 | null {
    const transform = entity.transform;
    // Consume WorldScale so a subsequent edit can notify the joint again.
    const scale = transform.lossyWorldScale;
    const world = transform.worldMatrix.elements;
    const rotation = PhysicsUtils._rotationAxes;
    Matrix3x3.rotationQuaternion(transform.worldRotationQuaternion, rotation);
    const axes = rotation.elements;
    // A product of pure rotations can round a near-zero coefficient at the precision of the whole axis.
    const uniformParent = entity.parent?.transform._getWorldUniformScaling();
    for (let col = 0; col < 3; col++) {
      const length = col === 0 ? scale.x : col === 1 ? scale.y : scale.z;
      for (let row = 0; row < 3; row++) {
        const actual = world[col * 4 + row];
        const tolerance = 4 * 2 ** -23 * Math.abs(uniformParent ? length : actual);
        if (Math.abs(actual - axes[col * 3 + row] * length) > tolerance) return null;
      }
    }
    return scale;
  }

  private static _componentDiffersF32(a: number, b: number): boolean {
    return a !== b && Math.fround(a) !== Math.fround(b);
  }
}
