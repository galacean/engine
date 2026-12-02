import { Matrix, Quaternion, Vector3 } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import type { Layer } from "../Layer";

/**
 * @internal
 */
export class PhysicsUtils {
  private static readonly _trsMatrix = new Matrix();
  private static readonly _frameRotation = new Quaternion();

  private static readonly _tempAxisX = new Vector3();
  private static readonly _tempAxisY = new Vector3();
  private static readonly _tempAxisZ = new Vector3();
  private static readonly _tempCross = new Vector3();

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
    if (scale) {
      Vector3.multiply(local, scale, out);
      return;
    }
    const transform = entity.transform;
    Vector3.transformNormal(local, transform.worldMatrix, out);
    const rotation = PhysicsUtils._frameRotation;
    Quaternion.normalize(transform.worldRotationQuaternion, rotation);
    rotation.conjugate();
    Vector3.transformByQuat(out, rotation, out);
  }

  /** Recover a local offset for automatic joint capture. A nonzero offset requires an invertible transform. */
  static tryUnscaleFromActorFrame(entity: Entity, offset: Vector3): boolean {
    if (offset.x === 0 && offset.y === 0 && offset.z === 0) {
      return true;
    }
    const determinant = PhysicsUtils._getWorldDeterminant(entity);
    if (determinant === 0) return false;
    const scale = PhysicsUtils._getDiagonalScale(entity);
    if (scale) {
      offset.divide(scale);
    } else {
      const transform = entity.transform;
      Quaternion.normalize(transform.worldRotationQuaternion, PhysicsUtils._frameRotation);
      Vector3.transformByQuat(offset, PhysicsUtils._frameRotation, offset);
      PhysicsUtils._worldOffsetToLocal(entity, offset, determinant);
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

  /** A rounded world matrix can appear invertible even when a local transform has lost an axis. */
  private static _getWorldDeterminant(entity: Entity): number {
    const determinant = entity.transform.worldMatrix.determinant();
    if (determinant !== 0 && entity.parent) {
      for (let node: Entity | null = entity; node; node = node.parent) {
        if (node.transform.localMatrix.determinant() === 0) return 0;
      }
    }
    return determinant;
  }

  private static _worldOffsetToLocal(entity: Entity, offset: Vector3, determinant: number): void {
    const e = entity.transform.worldMatrix.elements;
    const a = PhysicsUtils._tempAxisX.copyFromArray(e, 0);
    const b = PhysicsUtils._tempAxisY.copyFromArray(e, 4);
    const c = PhysicsUtils._tempAxisZ.copyFromArray(e, 8);
    const cross = PhysicsUtils._tempCross;
    Vector3.cross(b, c, cross);
    const x = Vector3.dot(offset, cross) / determinant;
    Vector3.cross(c, a, cross);
    const y = Vector3.dot(offset, cross) / determinant;
    Vector3.cross(a, b, cross);
    offset.set(x, y, Vector3.dot(offset, cross) / determinant);
  }

  private static _getDiagonalScale(entity: Entity): Vector3 | null {
    const transform = entity.transform;
    // Consume WorldScale so a subsequent edit can notify the joint again.
    const scale = transform.lossyWorldScale;
    if (PhysicsUtils.matchesTRS(transform.worldMatrix, scale, transform.worldRotationQuaternion)) return scale;
    const parent = entity.parent;
    if (!parent || !parent.transform._getWorldUniformScaling()) return null;

    // Products of ordinary rotations can round a near-zero coefficient differently from their quaternion product.
    // Uniform ancestors still cancel in actor space if each local matrix actually represents its declared TRS.
    for (let node: Entity | null = entity; node; node = node.parent) {
      const local = node.transform;
      if (!PhysicsUtils.matchesTRS(local.localMatrix, local.scale, local.rotationQuaternion)) return null;
    }
    return scale;
  }

  /** Whether the linear part of the matrix matches its TRS scale and rotation. */
  static matchesTRS(matrix: Matrix, scale: Vector3, rotation: Quaternion): boolean {
    const trs = PhysicsUtils._trsMatrix;
    Matrix.affineTransformation(scale, rotation, Vector3._zero, trs);
    const expected = trs.elements,
      actual = matrix.elements;
    // Compare each coefficient at Float32 precision. A genuinely small axis must retain its own scale.
    for (let col = 0; col < 12; col += 4) {
      for (let row = 0; row < 3; row++) {
        const a = expected[col + row],
          b = actual[col + row];
        if (a !== b && Math.abs(a - b) > 4 * 2 ** -23 * Math.max(Math.abs(a), Math.abs(b))) return false;
      }
    }
    return true;
  }

  private static _componentDiffersF32(a: number, b: number): boolean {
    return a !== b && Math.fround(a) !== Math.fround(b);
  }
}
