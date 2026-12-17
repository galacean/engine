import type { IPhysicsShape } from "@galacean/engine-design";
import type { Collider } from "../collider/Collider";
import type { OwnerType } from "../enums/OwnerType";

/** @internal */
export interface IColliderOwner {
  readonly _ownerType: OwnerType;

  /** Release the logical association after any attached shape has been removed. */
  _detachCollider(collider: Collider): void;

  /** Register a collider that has already left its previous owner. */
  _attachCollider?(collider: Collider): void;

  /** Attach a validated shape, or replace one already attached to this owner. */
  _attachShape?(collider: Collider, shape: IPhysicsShape, previous: IPhysicsShape | null): void;

  _detachShape?(collider: Collider, shape: IPhysicsShape): void;
}
