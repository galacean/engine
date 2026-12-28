import { Quaternion, Vector3 } from "@galacean/engine-math";
import { MeshColliderCookingFlag } from "./enums/MeshColliderCookingFlag";
import { DynamicActorOptions, IDynamicActor } from "./IDynamicActor";
import { IPhysicsActor } from "./IPhysicsActor";
import { IPhysicsMaterial, IPhysicsMaterialProperties } from "./IPhysicsMaterial";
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
   * @param colliderId - The collider ID reported by queries and events
   * @param halfExtents - Half the size along each box axis, with entity scale applied
   * @param material - The material of this shape
   */
  createBoxShape(colliderId: number, halfExtents: Vector3, material: IPhysicsMaterial): IBoxPhysicsShape;

  /**
   * Create a sphere shape.
   * @param colliderId - The collider ID reported by queries and events
   * @param radius - The radius with entity scale applied
   * @param material - The material of this shape
   */
  createSphereShape(colliderId: number, radius: number, material: IPhysicsMaterial): ISpherePhysicsShape;

  /**
   * Create an infinite plane through the local origin with a +Y normal.
   * @remarks Backends with a different native normal must apply the axis offset when setting the local pose.
   * @param colliderId - The collider ID reported by queries and events
   * @param material - The material of this shape
   */
  createPlaneShape(colliderId: number, material: IPhysicsMaterial): IPhysicsShape;

  /**
   * Create a capsule shape aligned with the local +Y axis.
   * @remarks Backends with a different native axis must apply the axis offset when setting the local pose.
   * @param colliderId - The collider ID reported by queries and events
   * @param radius - Strictly positive radius with entity scale applied
   * @param halfHeight - Strictly positive half cylindrical height with entity scale applied; degenerate spheres use {@link createSphereShape}
   * @param material - The material of this shape
   */
  createCapsuleShape(
    colliderId: number,
    radius: number,
    halfHeight: number,
    material: IPhysicsMaterial
  ): ICapsulePhysicsShape;

  /**
   * Create a shape from mesh data.
   * @param colliderId - The collider ID reported by queries and events
   * @param positions - Unscaled vertices in mesh-local space
   * @param indices - Triangle indices, or null for a convex mesh
   * @param isConvex - Whether to create convex mesh (true) or triangle mesh (false)
   * @param material - The material of this shape
   * @param cookingFlags - Cooking flags
   * @param scale - The absolute world scale applied to the cooked mesh
   * @returns The shape, or null if mesh cooking or shape creation fails
   */
  createMeshShape(
    colliderId: number,
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    material: IPhysicsMaterial,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): IMeshPhysicsShape | null;

  /**
   * Release the physics backend.
   */
  destroy(): void;
}
