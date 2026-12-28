import { Vector3 } from "@galacean/engine-math";
import { IPhysicsShape } from "./IPhysicsShape";

/**
 * Interface of a physics box shape.
 */
export interface IBoxPhysicsShape extends IPhysicsShape {
  /**
   * Set the half extents of the box with entity scale applied.
   */
  setHalfExtents(halfExtents: Vector3): void;
}
