import { Matrix, Quaternion, Vector3, type Vector3Like } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import type { Layer } from "../Layer";
import { JointAnchorFrame } from "./joint/JointAnchorFrame";

/**
 * @internal
 */
export class PhysicsUtils {
  private static readonly _trsMatrix = new Matrix();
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

  /** Validate the whole input before replacing a unit direction snapshot. */
  static normalizeDirection(current: Vector3, value: Readonly<Vector3Like>, property: string): Vector3 {
    let { x, y, z } = value;
    const length = Math.hypot(x, y, z);
    if (!Number.isFinite(length)) {
      throw new Error(`${property} must be finite.`);
    }
    if (length === 0) return current;

    x /= length;
    y /= length;
    z /= length;
    return x === current.x && y === current.y && z === current.z ? current : Object.freeze(new Vector3(x, y, z));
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

  /** Recover the shortest local offset whose reachable world position is closest to the actor offset. */
  static unscaleFromActorFrame(entity: Entity, offset: Vector3, out: Vector3): void {
    if (offset.x === 0 && offset.y === 0 && offset.z === 0) {
      out.set(0, 0, 0);
      return;
    }
    const scale = PhysicsUtils._getDiagonalScale(entity);
    if (scale) {
      out.set(scale.x ? offset.x / scale.x : 0, scale.y ? offset.y / scale.y : 0, scale.z ? offset.z / scale.z : 0);
      return;
    }
    const transform = entity.transform;
    Quaternion.normalize(transform.worldRotationQuaternion, PhysicsUtils._frameRotation);
    Vector3.transformByQuat(offset, PhysicsUtils._frameRotation, out);
    JointAnchorFrame.worldOffsetToLocal(entity, out, out);
  }

  /** Return the bit index (0-31) of a single collision layer, throwing if multiple or no bits are set. */
  static getLayerIndex(layer: Layer): number {
    const index = 31 - Math.clz32(layer);
    if ((1 << index) >>> 0 !== layer) {
      throw new Error("Collision layer must be a single layer (Layer.Layer0 to Layer.Layer31)");
    }
    return index;
  }

  private static _getDiagonalScale(entity: Entity): Vector3 | null {
    const transform = entity.transform;
    // Consume WorldScale so a subsequent edit can notify the joint again.
    const scale = transform.lossyWorldScale;
    if (PhysicsUtils._matchesTRS(transform.worldMatrix, scale, transform.worldRotationQuaternion)) return scale;
    const parent = entity.parent;
    if (!parent || !parent.transform._getWorldUniformScaling()) return null;

    // Products of ordinary rotations can round a near-zero coefficient differently from their quaternion product.
    // Uniform ancestors still cancel in actor space if each local matrix actually represents its declared TRS.
    for (let node: Entity | null = entity; node; node = node.parent) {
      const local = node.transform;
      if (!PhysicsUtils._matchesTRS(local.localMatrix, local.scale, local.rotationQuaternion)) return null;
    }
    return scale;
  }

  private static _matchesTRS(matrix: Matrix, scale: Vector3, rotation: Quaternion): boolean {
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
