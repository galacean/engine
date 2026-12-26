import { Quaternion, Vector3 } from "@galacean/engine-math";
import { IPhysicsMaterial } from "../IPhysicsMaterial";

/**
 * A native shape that can be attached to a rigid actor.
 * @remarks New shapes start at identity in collider space with a contact offset of 0.02 and collision layer 0.
 * They participate in simulation and queries by default.
 */
export interface IPhysicsShape {
  /**
   * Set the pose of the shape relative to its actor.
   * @param position - The actor-relative position, with entity scale applied
   * @param rotation - The actor-relative rotation
   */
  setLocalPose(position: Vector3, rotation: Quaternion): void;

  /**
   * Sets the contact offset.
   * @param offset - Contact offset in world units that rounds to a positive, normal Float32
   */
  setContactOffset?(offset: number): void;

  /**
   * Set physics material on shape.
   * @param material - The physics material
   */
  setMaterial(material: IPhysicsMaterial): void;

  /**
   * Change the collision layer in place, preserving active pairs still allowed by the collision matrix.
   * @param layer - The collision layer index, from 0 to 31
   */
  setCollisionLayer(layer: number): void;

  /**
   * Set trigger or not.
   * @param value - True for TriggerShape, false for SimulationShape
   */
  setIsTrigger(value: boolean): void;

  /**
   * Query the closest point on the shape.
   * @param point - The point in world space
   * @param out - Receives the closest point in world space. Inside or on the shape, it receives the input point.
   * Left unchanged when the query is unavailable.
   * @returns The distance in world units, zero inside or on the surface, or -1 when unavailable
   */
  pointDistance(point: Vector3, out?: Vector3): number;

  /**
   * Release the native physics shape.
   */
  destroy(): void;
}
