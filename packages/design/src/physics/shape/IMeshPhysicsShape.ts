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
   * @param scale - Absolute world scale
   */
  setMesh(mesh: IPhysicsMesh, scale: Vector3): void;

  /**
   * Change the scale without cooking new mesh data.
   * @param scale - Absolute world scale
   */
  setScale(scale: Vector3): void;
}
