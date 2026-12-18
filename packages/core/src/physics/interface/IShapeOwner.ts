import type { IPhysicsShape } from "@galacean/engine-design";
import type { Collider } from "../collider/Collider";

/** @internal */
export interface IShapeOwner {
  /** Attach a compatible shape or replace one already attached to this owner. */
  _attachShape(collider: Collider, shape: IPhysicsShape, previous: IPhysicsShape | null): void;

  _detachShape(collider: Collider, shape: IPhysicsShape): void;

  _onShapeChanged?(collider: Collider, type?: ShapeModifyFlags): void;
}

/** @internal Changes to a shape reported to its owner. */
export const enum ShapeModifyFlags {
  IsTrigger = 0x1
}
