import { Vector3 } from "@galacean/engine-math";
import type { Entity } from "../Entity";

/** @internal */
export class PhysicsUtils {
  private static readonly _tempAxisX = new Vector3();
  private static readonly _tempAxisY = new Vector3();
  private static readonly _tempAxisZ = new Vector3();
  private static readonly _tempCross = new Vector3();

  /** Convert a world offset in place. A nonzero offset requires an invertible transform. */
  static tryWorldOffsetToLocal(entity: Entity, offset: Vector3): boolean {
    if (offset.x === 0 && offset.y === 0 && offset.z === 0) return true;
    const determinant = PhysicsUtils._getWorldDeterminant(entity);
    if (determinant === 0) return false;
    PhysicsUtils._worldOffsetToLocal(entity, offset, determinant);
    return true;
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
}
