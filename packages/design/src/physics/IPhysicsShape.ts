import { Quaternion, Vector3 } from "@galacean/engine-math";
import { IPhysicsMaterial } from "./IPhysicsMaterial";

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
  setContactOffset(offset: number): void;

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

/**
 * Interface of a physics box shape.
 */
export interface IBoxShape extends IPhysicsShape {
  /**
   * Set the half extents of the box with entity scale applied.
   */
  setHalfExtents(halfExtents: Vector3): void;
}

/**
 * Interface of a physics sphere shape.
 */
export interface ISphereShape extends IPhysicsShape {
  /**
   * Set the radius of the sphere with entity scale applied.
   */
  setRadius(radius: number): void;
}

/**
 * Interface of a physics capsule shape.
 */
export interface ICapsuleShape extends IPhysicsShape {
  /**
   * Set the dimensions of the capsule aligned with the local +Y axis.
   * @param radius - Strictly positive radius with entity scale applied
   * @param halfHeight - Strictly positive half cylindrical height with entity scale applied; degenerate spheres are replaced with a sphere shape
   */
  setDimensions(radius: number, halfHeight: number): void;
}

/**
 * Interface of a physics mesh shape.
 */
export interface IMeshShape extends IPhysicsShape {
  /**
   * Update mesh data and scale without changing the geometry type.
   * @param positions - Unscaled vertices in mesh-local space
   * @param indices - Triangle indices, or null for a convex mesh
   * @param cookingFlags - Cooking flags
   * @param scale - Absolute world scale
   * @returns Whether cooking succeeded. A cooking failure preserves the previous geometry.
   */
  setMeshData(
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): boolean;

  /**
   * Change the scale without cooking new mesh data.
   * @param scale - Absolute world scale
   */
  setScale(scale: Vector3): void;
}

/**
 * Preprocessing flags for triangle mesh cooking. Convex hull cooking ignores these flags.
 */
export enum MeshColliderCookingFlag {
  /** Remove degenerate triangles and coincident vertices. */
  Cleaning = 0x1,
  /** Weld vertices that are close to each other. Requires {@link MeshColliderCookingFlag.Cleaning} to be enabled. */
  VertexWelding = 0x2
}
