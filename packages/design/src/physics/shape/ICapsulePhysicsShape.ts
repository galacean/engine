import { IPhysicsShape } from "./IPhysicsShape";

/**
 * Interface of a physics capsule shape.
 */
export interface ICapsulePhysicsShape extends IPhysicsShape {
  /**
   * Set the dimensions of the capsule aligned with the local +Y axis.
   * @param radius - Strictly positive radius with entity scale applied
   * @param halfHeight - Strictly positive half cylindrical height with entity scale applied; degenerate spheres are replaced with a sphere shape
   */
  setDimensions(radius: number, halfHeight: number): void;
}
