import { Quaternion, Vector3 } from "@galacean/engine-math";
import { MeshColliderCookingFlag } from "./enums/MeshColliderCookingFlag";
import { DynamicActorOptions, IDynamicActor } from "./IDynamicActor";
import { IPhysicsActor } from "./IPhysicsActor";
import { IPhysicsMaterial, IPhysicsMaterialProperties } from "./IPhysicsMaterial";
import { IPhysicsMesh, PhysicsMeshType } from "./IPhysicsMesh";
import { IPhysicsScene } from "./IPhysicsScene";
import {
  IBoxPhysicsShape,
  ICapsulePhysicsShape,
  IMeshPhysicsShape,
  IPhysicsShape,
  ISpherePhysicsShape
} from "./shape/index";

/**
 * Creates and configures objects for the physics backend.
 */
export interface IPhysics {
  /**
   * Initialize physics.
   * @returns A promise that will resolve when the physics is initialized
   */
  initialize(): Promise<void>;

  /**
   * Create a native simulation scene.
   */
  createPhysicsScene(): IPhysicsScene;

  /**
   * Create a detached dynamic actor. The backend may defer native body creation until scene registration.
   * @remarks The actor can be removed and added to another scene of this runtime without losing its
   * attached shapes, configuration or dynamic velocities.
   */
  createDynamicActor(options: DynamicActorOptions): IDynamicActor;

  /**
   * Create a static rigid actor.
   * @param position - The global position
   * @param rotation - The global rotation
   */
  createStaticActor(position: Vector3, rotation: Quaternion): IPhysicsActor;

  /**
   * Create physics material.
   * @param properties - Physics material properties
   */
  createPhysicsMaterial(properties: IPhysicsMaterialProperties): IPhysicsMaterial;

  /**
   * Create a box shape.
   * @param uniqueID - The collider ID reported by queries and events
   * @param halfExtents - Half the size along each box axis, with entity scale applied
   * @param material - The material of this shape
   */
  createBoxShape(uniqueID: number, halfExtents: Vector3, material: IPhysicsMaterial): IBoxPhysicsShape;

  /**
   * Create a sphere shape.
   * @param uniqueID - The collider ID reported by queries and events
   * @param radius - The radius with entity scale applied
   * @param material - The material of this shape
   */
  createSphereShape(uniqueID: number, radius: number, material: IPhysicsMaterial): ISpherePhysicsShape;

  /**
   * Create an infinite plane through the local origin with a +Y normal.
   * @remarks Backends with a different native normal must apply the axis offset when setting the local pose.
   * @param uniqueID - The collider ID reported by queries and events
   * @param material - The material of this shape
   */
  createPlaneShape(uniqueID: number, material: IPhysicsMaterial): IPhysicsShape;

  /**
   * Create a capsule shape aligned with the local +Y axis.
   * @remarks Backends with a different native axis must apply the axis offset when setting the local pose.
   * @param uniqueID - The collider ID reported by queries and events
   * @param radius - Strictly positive radius with entity scale applied
   * @param halfHeight - Strictly positive half cylindrical height with entity scale applied; degenerate spheres use {@link createSphereShape}
   * @param material - The material of this shape
   */
  createCapsuleShape(
    uniqueID: number,
    radius: number,
    halfHeight: number,
    material: IPhysicsMaterial
  ): ICapsulePhysicsShape;

  /**
   * Cook unscaled mesh geometry into a shared, scale-independent physics mesh.
   * @remarks The input arrays are borrowed for the duration of the call. Do not modify or retain them.
   * @param positions - Packed XYZ Float32 vertex coordinates in mesh-local space (`length === vertexCount * 3`)
   * @param indices - Triangle indices, or null for a convex hull
   * @param type - Geometry to cook. For `mirroredConvex`, negate the X coordinate before computing the hull.
   * @param cookingFlags - Triangle mesh cooking flags. Ignored for convex hulls
   * @returns The cooked mesh, or null if cooking fails
   */
  createPhysicsMesh(
    positions: Float32Array,
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    type: PhysicsMeshType,
    cookingFlags: MeshColliderCookingFlag
  ): IPhysicsMesh | null;

  /**
   * Create a shape referencing a cooked physics mesh.
   * @param uniqueID - The collider ID reported by queries and events
   * @param mesh - Cooked physics mesh created by {@link createPhysicsMesh}
   * @param material - The material of this shape
   * @param scale - Signed world scale for triangles, absolute world scale for convex hulls
   */
  createMeshShape(uniqueID: number, mesh: IPhysicsMesh, material: IPhysicsMaterial, scale: Vector3): IMeshPhysicsShape;

  /**
   * Release the physics backend.
   */
  destroy(): void;
}
