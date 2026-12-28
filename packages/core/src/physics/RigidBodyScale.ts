import { Quaternion, Vector3 } from "@galacean/engine-math";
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

  // Direct component reads stay fast when successive anchors use different pivot rows.
  private static _at(column: Vector3, row: number): number {
    return row === 0 ? column.x : row === 1 ? column.y : column.z;
  }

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
    const [a, b, c] = this._axes;
    const at = RigidBodyScale._at;

    // Solve a*x + b*y + c*z = point. The largest coefficient of x keeps the elimination factors bounded.
    let pivot = Math.abs(a.y) > Math.abs(a.x) ? 1 : 0;
    if (Math.abs(a.z) > Math.abs(at(a, pivot))) pivot = 2;
    const a0 = at(a, pivot);
    if (!a0) return false;
    const b0 = at(b, pivot);
    const c0 = at(c, pivot);
    const p0 = at(point, pivot);

    // Eliminate x from the other two rows, leaving a 2x2 system for y and z.
    const i = pivot === 0 ? 1 : 0;
    const u = at(a, i) / a0;
    const b1 = at(b, i) - u * b0;
    const c1 = at(c, i) - u * c0;
    const p1 = at(point, i) - u * p0;

    const j = pivot === 2 ? 1 : 2;
    const v = at(a, j) / a0;
    const b2 = at(b, j) - v * b0;
    const c2 = at(c, j) - v * c0;
    const p2 = at(point, j) - v * p0;

    const det = b1 * c2 - b2 * c1;
    if (!det) return false;

    const y = (p1 * c2 - p2 * c1) / det;
    const z = (b1 * p2 - b2 * p1) / det;
    const x = (p0 - b0 * y - c0 * z) / a0;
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
