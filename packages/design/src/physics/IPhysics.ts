import { Quaternion, Vector3 } from "@galacean/engine-math";
import { CapsuleColliderDirection, MeshColliderCookingFlag } from "./enums/index";
import { IDynamicActor } from "./IDynamicActor";
import { IPhysicsActor } from "./IPhysicsActor";
import { IPhysicsMaterial, IPhysicsMaterialProperties } from "./IPhysicsMaterial";
import { IPhysicsScene } from "./IPhysicsScene";
import { IBoxShape, ICapsuleShape, IMeshShape, IPhysicsShape, ISphereShape } from "./shape";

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
   * Create a dynamic rigid actor.
   * @remarks Fresh actors enter a scene awake. They start dynamic with CCD and constraints disabled, gravity enabled,
   * zero velocities and linear damping, angular damping of 0.05, unit mass and inertia, and an identity mass frame.
   * The speed limits are 1e16 linear and 100 angular, the sleep threshold is 0.005, and solver iterations are (4, 1).
   * The caller sets the initial depenetration limit.
   * @param position - The global position
   * @param rotation - The global rotation
   */
  createDynamicActor(position: Vector3, rotation: Quaternion): IDynamicActor;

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
   * Get the shared collider material for the lifetime of this runtime.
   * @param defaults - Engine defaults used to initialize the material on first use.
   */
  getDefaultMaterial(defaults: IPhysicsMaterialProperties): IPhysicsMaterial;

  /**
   * Create a box shape.
   * @param uniqueID - The collider ID reported by queries and events
   * @param halfExtents - Half the size along each box axis, with entity scale applied
   * @param material - The material of this shape
   */
  createBoxShape(uniqueID: number, halfExtents: Vector3, material: IPhysicsMaterial): IBoxShape;

  /**
   * Create a sphere shape.
   * @param uniqueID - The collider ID reported by queries and events
   * @param radius - The radius with entity scale applied
   * @param material - The material of this shape
   */
  createSphereShape(uniqueID: number, radius: number, material: IPhysicsMaterial): ISphereShape;

  /**
   * Create an infinite plane through the local origin with a +Y normal.
   * @remarks Backends with a different native normal must apply the axis offset when setting the local pose.
   * @param uniqueID - The collider ID reported by queries and events
   * @param material - The material of this shape
   */
  createPlaneShape(uniqueID: number, material: IPhysicsMaterial): IPhysicsShape;

  /**
   * Create a capsule shape.
   * @param uniqueID - The collider ID reported by queries and events
   * @param radius - Strictly positive radius with entity scale applied
   * @param halfHeight - Strictly positive half cylindrical height with entity scale applied; degenerate spheres use {@link createSphereShape}
   * @param material - The material of this shape
   * @param upAxis - The local up axis
   */
  createCapsuleShape(
    uniqueID: number,
    radius: number,
    halfHeight: number,
    material: IPhysicsMaterial,
    upAxis: CapsuleColliderDirection
  ): ICapsuleShape;

  /**
   * Create a shape from mesh data.
   * @param uniqueID - The collider ID reported by queries and events
   * @param positions - Unscaled vertices in mesh-local space
   * @param indices - Triangle indices, or null for a convex mesh
   * @param isConvex - Whether to create convex mesh (true) or triangle mesh (false)
   * @param material - The material of this shape
   * @param cookingFlags - Cooking flags
   * @param scale - The absolute world scale applied to the cooked mesh
   * @returns The shape, or null if mesh cooking or shape creation fails
   */
  createMeshShape(
    uniqueID: number,
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    material: IPhysicsMaterial,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): IMeshShape | null;

  /**
   * Release the physics backend.
   */
  destroy(): void;
}
