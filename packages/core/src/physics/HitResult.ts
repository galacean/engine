import { Vector3 } from "@galacean/engine-math";
import { DataObject } from "../base/DataObject";
import { Entity } from "../Entity";
import { Collider } from "./collider/Collider";

/**
 * The hit data written by a raycast or shape cast.
 */
export class HitResult extends DataObject {
  /** The hit collider's own entity, which may be a child of the RigidBody entity. Null on a miss. */
  entity: Entity | null = null;
  /** The distance the ray or cast shape traveled before impact, in world units. */
  distance: number = 0;
  /** The impact point in world space. */
  point: Vector3 = new Vector3();
  /** The surface normal at the impact point, in world space. */
  normal: Vector3 = new Vector3();
  /** The collider that was hit, or null on a miss. */
  collider: Collider | null = null;
}
