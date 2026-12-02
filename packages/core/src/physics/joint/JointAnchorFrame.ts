import { Vector3 } from "@galacean/engine-math";
import type { Entity } from "../../Entity";

/** @internal */
export class JointAnchorFrame {
  static readonly singularTransformError =
    "Joint: a nonzero automatic connected anchor requires an invertible connected Transform. Set automaticConnectedAnchor to false and specify connectedAnchor.";

  private static readonly _a = new Vector3();
  private static readonly _b = new Vector3();
  private static readonly _c = new Vector3();
  private static readonly _cross = new Vector3();

  /** A rounded world matrix can appear invertible even when a local transform has lost an axis. */
  static getDeterminant(entity: Entity): number {
    const determinant = entity.transform.worldMatrix.determinant();
    if (determinant !== 0 && entity.parent) {
      for (let node: Entity | null = entity; node; node = node.parent) {
        if (node.transform.localMatrix.determinant() === 0) return 0;
      }
    }
    return determinant;
  }

  static requireCapture(captured: boolean): void {
    if (!captured) throw new Error(JointAnchorFrame.singularTransformError);
  }

  static worldOffsetToLocal(entity: Entity, offset: Vector3, determinant: number): void {
    const e = entity.transform.worldMatrix.elements;
    const a = JointAnchorFrame._a.copyFromArray(e, 0);
    const b = JointAnchorFrame._b.copyFromArray(e, 4);
    const c = JointAnchorFrame._c.copyFromArray(e, 8);
    const cross = JointAnchorFrame._cross;
    Vector3.cross(b, c, cross);
    const x = Vector3.dot(offset, cross) / determinant;
    Vector3.cross(c, a, cross);
    const y = Vector3.dot(offset, cross) / determinant;
    Vector3.cross(a, b, cross);
    offset.set(x, y, Vector3.dot(offset, cross) / determinant);
  }
}
