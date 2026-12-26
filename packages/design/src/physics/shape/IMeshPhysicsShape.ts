import { Vector3 } from "@galacean/engine-math";
import { IPhysicsMesh } from "../IPhysicsMesh";
import { IPhysicsShape } from "./IPhysicsShape";

/**
 * Interface of a physics mesh shape.
 */
export interface IMeshPhysicsShape extends IPhysicsShape {
  /**
   * Replace the referenced cooked mesh and apply scale without changing the geometry type.
   * @param mesh - Cooked physics mesh with the same convex/triangle kind as this shape
   * @param scale - Signed world scale for triangles, absolute world scale for convex hulls
   */
  setMesh(mesh: IPhysicsMesh, scale: Vector3): void;

  /**
   * Change the scale without cooking new mesh data.
   * @param scale - Signed world scale for triangles, absolute world scale for convex hulls
   */
  setScale(scale: Vector3): void;
}
