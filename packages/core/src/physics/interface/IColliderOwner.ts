import type { IPhysicsShape } from "@galacean/engine-design";
import type { ShapeCollider } from "../collider/ShapeCollider";

/** @internal */
export interface IColliderOwner {
  /** Release the logical association after any attached shape has been removed. */
  _removeCollider(collider: ShapeCollider): void;

  /** Register a collider that has already left its previous owner. */
  _addCollider(collider: ShapeCollider): void;

  /** Attach a validated shape, or replace one already attached to this owner. */
  _attachShape(collider: ShapeCollider, shape: IPhysicsShape, previous: IPhysicsShape | null): void;

  _detachShape(collider: ShapeCollider, shape: IPhysicsShape): void;
}
