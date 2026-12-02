import { Vector3 } from "@galacean/engine-math";
import type { Entity } from "../../Entity";

/** @internal */
export class JointAnchorFrame {
  private static readonly _columns = [new Vector3(), new Vector3(), new Vector3()];
  private static readonly _cofactors = [new Vector3(), new Vector3(), new Vector3()];
  private static readonly _localCofactors = new Float64Array(12);

  /** Returns the shortest local anchor that reaches the nearest point to the given world displacement. */
  static worldOffsetToLocal(entity: Entity, offset: Vector3, out: Vector3): void {
    const columns = JointAnchorFrame._columns;
    const cofactors = JointAnchorFrame._cofactors;
    const det = JointAnchorFrame._readAnchorFrame(entity);
    const a = columns[0],
      b = columns[1],
      c = columns[2];
    const bc = cofactors[0],
      ca = cofactors[1],
      ab = cofactors[2];
    if (det !== 0) {
      out.set(Vector3.dot(offset, bc) / det, Vector3.dot(offset, ca) / det, Vector3.dot(offset, ab) / det);
      return;
    }
    const squaredArea = bc.lengthSquared() + ca.lengthSquared() + ab.lengthSquared();
    if (squaredArea > 0) {
      // For a plane, combine all column pairs to obtain the shortest local anchor for the projected world point.
      Vector3.cross(offset, a, a);
      Vector3.cross(offset, b, b);
      Vector3.cross(offset, c, c);
      out.set(
        (Vector3.dot(b, ab) - Vector3.dot(c, ca)) / squaredArea,
        (Vector3.dot(c, bc) - Vector3.dot(a, ab)) / squaredArea,
        (Vector3.dot(a, ca) - Vector3.dot(b, bc)) / squaredArea
      );
    } else {
      // On a line the pseudoinverse is the transpose divided by the sum of squared column lengths.
      const squaredLength = a.lengthSquared() + b.lengthSquared() + c.lengthSquared();
      const weight = squaredLength > 0 ? 1 / squaredLength : 0;
      out.set(Vector3.dot(a, offset) * weight, Vector3.dot(b, offset) * weight, Vector3.dot(c, offset) * weight);
    }
  }

  private static _readAnchorFrame(entity: Entity): number {
    const columns = JointAnchorFrame._columns;
    const cofactors = JointAnchorFrame._cofactors;
    let node: Entity | null = entity;
    while (node && node.transform.localMatrix.determinant() !== 0) node = node.parent;
    const world = entity.transform.worldMatrix.elements;
    if (!node) {
      for (let i = 0; i < 3; i++) columns[i].copyFromArray(world, i * 4);
      for (let i = 0; i < 3; i++) Vector3.cross(columns[(i + 1) % 3], columns[(i + 2) % 3], cofactors[i]);
      return Vector3.dot(columns[0], cofactors[0]);
    }

    // A collapsed layer has already lost a dimension. A rounded world matrix can falsely regain it.
    // Propagate directions and oriented areas separately: cof(A B) = cof(A) cof(B), even for singular A or B.
    for (let i = 0; i < 3; i++) {
      columns[i].set(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
      cofactors[i].copyFrom(columns[i]);
    }
    const firstCollapsed = node;
    const localCofactors = JointAnchorFrame._localCofactors;
    for (; node; node = node.parent) {
      const matrix = node.transform.localMatrix;
      const e = matrix.elements;
      const projectedAgain = node !== firstCollapsed && matrix.determinant() === 0;
      for (let i = 0; i < 3; i++) {
        const j = ((i + 1) % 3) * 4,
          k = ((i + 2) % 3) * 4;
        localCofactors[4 * i] = e[j + 1] * e[k + 2] - e[j + 2] * e[k + 1];
        localCofactors[4 * i + 1] = e[j + 2] * e[k] - e[j] * e[k + 2];
        localCofactors[4 * i + 2] = e[j] * e[k + 1] - e[j + 1] * e[k];
      }
      JointAnchorFrame._transformBasis(columns, e, projectedAgain);
      JointAnchorFrame._transformBasis(cofactors, localCofactors, projectedAgain);
    }
    // Use the same Float32 world columns as the forward map, restricted to the surviving plane or line.
    let axis = JointAnchorFrame._longest(cofactors);
    const plane = axis.lengthSquared() > 0;
    if (!plane) axis = JointAnchorFrame._longest(columns);
    const length = axis.length();
    if (length > 0) {
      const x = axis.x / length,
        y = axis.y / length,
        z = axis.z / length;
      for (let i = 0; i < 3; i++) {
        const v = columns[i].copyFromArray(world, i * 4);
        const dot = v.x * x + v.y * y + v.z * z;
        if (plane) v.set(v.x - dot * x, v.y - dot * y, v.z - dot * z);
        else v.set(dot * x, dot * y, dot * z);
      }
      if (plane) {
        for (let i = 0; i < 3; i++) Vector3.cross(columns[(i + 1) % 3], columns[(i + 2) % 3], cofactors[i]);
      }
    }
    return 0;
  }

  private static _longest(basis: Vector3[]): Vector3 {
    let longest = basis[0];
    for (let i = 1; i < 3; i++) if (basis[i].lengthSquared() > longest.lengthSquared()) longest = basis[i];
    return longest;
  }

  private static _transformBasis(basis: Vector3[], e: Float32Array | Float64Array, projectedAgain: boolean): void {
    // Successive projections can annihilate a direction or an entire plane. Discard only roundoff at that step.
    let roundoff = 0;
    if (projectedAgain) {
      for (let i = 0; i < 12; i += 4) roundoff += e[i] * e[i] + e[i + 1] * e[i + 1] + e[i + 2] * e[i + 2];
      roundoff *= (8 * Number.EPSILON) ** 2;
    }
    for (let i = 0; i < 3; i++) {
      const v = basis[i];
      const { x, y, z } = v;
      const tolerance = roundoff * v.lengthSquared();
      v.set(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z);
      if (projectedAgain && v.lengthSquared() <= tolerance) v.set(0, 0, 0);
    }
  }
}
