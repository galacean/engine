import { Quaternion, Vector3, Vector4 } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import type { Transform } from "../Transform";

// Recompute body-space scale on edits and preserve it during rigid motion.
/**
 * @internal
 */
export class RigidBodyScale {
  private static readonly _rotation = new Quaternion();
  private static readonly _columns = [new Vector3(), new Vector3(), new Vector3()];
  private static readonly _scale = new Vector3();
  private static readonly _rows = [new Vector4(), new Vector4(), new Vector4()];

  // Keep the columns in double precision. Rounding a thin axis to Float32 can move a captured anchor.
  private readonly _axes = [new Vector3(), new Vector3(), new Vector3()];
  private _hasAncestorStretch = false;
  private _singular = false;

  update(transform: Transform, hasAncestorStretch: boolean): void {
    this._hasAncestorStretch = hasAncestorStretch;
    const [x, y, z] = this._axes;
    transform._applyWorldScale(x.set(1, 0, 0), x);
    transform._applyWorldScale(y.set(0, 1, 0), y);
    transform._applyWorldScale(z.set(0, 0, 1), z);
    // Rounding can hide a collapsed axis in the combined matrix.
    this._singular = false;
    for (let node: Entity | null = transform.entity; node; node = node.parent) {
      const current = node.transform;
      const scale = current.scale;
      if (!scale.x || !scale.y || !scale.z || (!current._canUseTRS() && current.localMatrix.determinant() === 0)) {
        this._singular = true;
        break;
      }
    }
  }

  apply(input: Vector3, out: Vector3): void {
    const { x, y, z } = input;
    const [a, b, c] = this._axes;
    out.set(a.x * x + b.x * y + c.x * z, a.y * x + b.y * y + c.y * z, a.z * x + b.z * y + c.z * z);
  }

  tryInverse(point: Vector3): boolean {
    if (this._singular) return false;
    const axes = this._axes;
    const a = axes[0],
      b = axes[1],
      c = axes[2];
    // Pivot before eliminating. A determinant quotient loses precision when two axes are thin.
    const rows = RigidBodyScale._rows;
    let first = rows[0].set(a.x, b.x, c.x, point.x);
    let second = rows[1].set(a.y, b.y, c.y, point.y);
    let third = rows[2].set(a.z, b.z, c.z, point.z);
    let swap: Vector4;
    if (Math.abs(second.x) > Math.abs(first.x)) {
      swap = first;
      first = second;
      second = swap;
    }
    if (Math.abs(third.x) > Math.abs(first.x)) {
      swap = first;
      first = third;
      third = swap;
    }
    if (!first.x) return false;
    const u = second.x / first.x;
    const v = third.x / first.x;
    second.set(0, second.y - u * first.y, second.z - u * first.z, second.w - u * first.w);
    third.set(0, third.y - v * first.y, third.z - v * first.z, third.w - v * first.w);
    if (Math.abs(third.y) > Math.abs(second.y)) {
      swap = second;
      second = third;
      third = swap;
    }
    if (!second.y) return false;
    const w = third.y / second.y;
    const pivot = third.z - w * second.z;
    if (!pivot) return false;
    const z = (third.w - w * second.w) / pivot;
    const y = (second.w - second.z * z) / second.y;
    const x = (first.w - first.z * z - first.y * y) / first.x;
    point.set(x, y, z);
    return true;
  }

  getShapeScale(entity: Entity, owner: Entity): Vector3 {
    const { _scale: out, _columns: columns, _rotation: rotation } = RigidBodyScale;
    if (entity === owner) {
      // Match a static box's dimensions when only its own matrix has shear.
      if (!this._hasAncestorStretch) return owner.transform.lossyWorldScale;
      const axes = this._axes;
      return out.set(axes[0].x, axes[1].y, axes[2].z);
    }

    // This path skips lossyWorldScale, so observe the next edit even if zero scale prevents attachment.
    const local = entity.transform;
    local._observeScaleChanges();
    const elements = local.localMatrix.elements;
    for (let i = 0; i < 3; i++) columns[i].copyFromArray(elements, i * 4);
    rotation.copyFrom(local.rotationQuaternion);

    for (let node = entity.parent; node !== owner; node = node.parent) {
      if (!node) return local.lossyWorldScale;
      const transform = node.transform;
      const matrix = transform.localMatrix;
      for (let i = 0; i < 3; i++) Vector3.transformNormal(columns[i], matrix, columns[i]);
      Quaternion.multiply(transform.rotationQuaternion, rotation, rotation);
    }
    // Like lossyWorldScale, project each transformed axis onto the corresponding shape axis.
    rotation.normalize().conjugate();
    for (let i = 0; i < 3; i++) {
      this.apply(columns[i], columns[i]);
      columns[i].transformByQuat(rotation);
    }
    return out.set(columns[0].x, columns[1].y, columns[2].z);
  }
}
