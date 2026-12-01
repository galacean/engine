import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ICharacterController, CharacterControllerOptions } from "./ICharacterController";
import { IDynamicActor } from "./IDynamicActor";
import { IPhysicsActor } from "./IPhysicsActor";
import { IPhysicsEvents } from "./IPhysicsEvents";
import { IFixedJoint, IHingeJoint, ISpringJoint } from "./joints";

/**
 * A native simulation scene with joints, scene queries, and buffered events.
 * @remarks
 * - Scene queries include shapes enabled for queries (including trigger shapes) matching the `layerMask`.
 * - Casts ignore initial overlaps (hits at distance <= 0) and backfaces.
 * - Cast results are borrowed records of nine floats in order: collider ID, distance, point XYZ, normal XYZ, face index.
 *   Consume them synchronously before another physics operation.
 */
export interface IPhysicsScene {
  /**
   * Set gravity.
   * @param gravity - Physics gravity
   */
  setGravity(gravity: Vector3): void;

  /**
   * Add a native actor and its attached shapes to the scene.
   * @param actor - The native static or dynamic actor
   */
  addActor(actor: IPhysicsActor): void;

  /**
   * Remove a native actor and its attached shapes from the scene.
   * @param actor - The native static or dynamic actor
   */
  removeActor(actor: IPhysicsActor): void;

  /**
   * End a collider's trigger pairs silently after it detaches and unregisters from this scene.
   * @param id - The collider ID
   */
  removeCollider(id: number): void;

  /**
   * Create a character controller attached to this scene.
   * @param options - Initial settings consumed synchronously.
   * @returns The attached controller, or null if creation fails.
   */
  createCharacterController(options: CharacterControllerOptions): ICharacterController | null;

  /**
   * Create a fixed joint bound to this scene.
   * @param actor - Owning actor of the joint
   * @param connectedActor - Connected actor, or null for a world connection
   */
  createFixedJoint(actor: IPhysicsActor, connectedActor: IPhysicsActor | null): IFixedJoint;

  /**
   * Create a hinge joint bound to this scene.
   * @param actor - Owning actor of the joint
   * @param connectedActor - Connected actor, or null for a world connection
   */
  createHingeJoint(actor: IPhysicsActor, connectedActor: IPhysicsActor | null): IHingeJoint;

  /**
   * Create a spring joint bound to this scene.
   * @param actor - Owning actor of the joint
   * @param connectedActor - Connected actor, or null for a world connection
   */
  createSpringJoint(actor: IPhysicsActor, connectedActor: IPhysicsActor | null): ISpringJoint;

  /**
   * Advance the simulation by one step.
   * @param elapsedTime - The step duration in seconds
   */
  update(elapsedTime: number): void;

  /**
   * Enable contact event delivery.
   * @param enabled - Whether collision contact events should be delivered for dispatch.
   */
  setContactEventEnabled(enabled: boolean): void;

  /**
   * Collect buffered collision and trigger events for the completed step.
   * @remarks Call once per step, after reading the new poses from physics.
   * @returns Borrowed event records for immediate dispatch, including rediscovered pairs after shape changes.
   */
  updateEvents(): IPhysicsEvents;

  /**
   * Get whether two collision layers can collide with each other.
   * @param layer1 - The first collision layer index
   * @param layer2 - The second collision layer index
   * @returns Whether the layers should collide
   */
  getColliderLayerCollision(layer1: number, layer2: number): boolean;

  /**
   * Set whether two collision layers can collide with each other.
   * @param layer1 - The first collision layer index
   * @param layer2 - The second collision layer index
   * @param isCollide - Whether the layers should collide
   */
  setColliderLayerCollision(layer1: number, layer2: number, isCollide: boolean): void;

  /**
   * Casts a ray and reports the nearest hit with a positive distance.
   * @param origin - The world-space ray origin
   * @param direction - The normalized world-space ray direction
   * @param distance - The maximum query distance
   * @param layerMask - The collision layers to include
   * @returns The borrowed hit record, or undefined on a miss.
   */
  raycast(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined;

  /**
   * Casts a ray and reports all hits with a positive distance, in unspecified order.
   * @param origin - The world-space ray origin
   * @param direction - The normalized world-space ray direction
   * @param distance - The maximum query distance
   * @param layerMask - The collision layers to include
   * @returns Borrowed hit records, or undefined on a miss.
   */
  raycastAll(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined;

  /**
   * Sweeps a box and reports the nearest hit with a positive distance.
   * @param center - The world-space box center
   * @param orientation - The world-space box rotation
   * @param halfExtents - The half size along each box axis
   * @param direction - The normalized world-space sweep direction
   * @param distance - The maximum sweep distance
   * @param layerMask - The collision layers to include
   * @returns The borrowed hit record, or undefined on a miss.
   */
  boxCast(
    center: Vector3,
    orientation: Quaternion,
    halfExtents: Vector3,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined;

  /**
   * Sweeps a sphere and reports the nearest hit with a positive distance.
   * @param center - The world-space sphere center
   * @param radius - The sphere radius
   * @param direction - The normalized world-space sweep direction
   * @param distance - The maximum sweep distance
   * @param layerMask - The collision layers to include
   * @returns The borrowed hit record, or undefined on a miss.
   */
  sphereCast(
    center: Vector3,
    radius: number,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined;

  /**
   * Sweeps a capsule and reports the nearest hit with a positive distance.
   * @param center - The world-space capsule center
   * @param radius - Strictly positive capsule radius
   * @param halfHeight - Strictly positive half cylindrical height between the capsule's hemisphere centers; degenerate spheres use {@link sphereCast}
   * @param orientation - World-space rotation of the capsule, whose local long axis is Y
   * @param direction - The normalized world-space sweep direction
   * @param distance - The maximum sweep distance
   * @param layerMask - The collision layers to include
   * @returns The borrowed hit record, or undefined on a miss.
   */
  capsuleCast(
    center: Vector3,
    radius: number,
    halfHeight: number,
    orientation: Quaternion,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined;

  /**
   * Finds query shapes overlapping a box, in unspecified order.
   * @param center - The world-space box center
   * @param orientation - The world-space box rotation
   * @param halfExtents - The half size along each box axis
   * @param layerMask - The collision layers to include
   * @returns Borrowed shape IDs, or undefined when none overlap.
   */
  overlapBoxAll(
    center: Vector3,
    orientation: Quaternion,
    halfExtents: Vector3,
    layerMask: number
  ): PhysicsQueryResult<ArrayLike<number>> | undefined;

  /**
   * Finds query shapes overlapping a sphere, in unspecified order.
   * @param center - The world-space sphere center
   * @param radius - The sphere radius
   * @param layerMask - The collision layers to include
   * @returns Borrowed shape IDs, or undefined when none overlap.
   */
  overlapSphereAll(
    center: Vector3,
    radius: number,
    layerMask: number
  ): PhysicsQueryResult<ArrayLike<number>> | undefined;

  /**
   * Finds query shapes overlapping a capsule, in unspecified order.
   * @param center - The world-space capsule center
   * @param radius - Strictly positive capsule radius
   * @param halfHeight - Strictly positive half cylindrical height between the capsule's hemisphere centers; degenerate spheres use {@link overlapSphereAll}
   * @param orientation - World-space rotation of the capsule, whose local long axis is Y
   * @param layerMask - The collision layers to include
   * @returns Borrowed shape IDs, or undefined when none overlap.
   */
  overlapCapsuleAll(
    center: Vector3,
    radius: number,
    halfHeight: number,
    orientation: Quaternion,
    layerMask: number
  ): PhysicsQueryResult<ArrayLike<number>> | undefined;

  /**
   * Release retired events and trim internal object pools during a GC cycle.
   */
  gc(): void;

  /**
   * Destroy the physics scene.
   */
  destroy(): void;

  /** @internal Set or append a writeback slot. Passing null removes the last slot. */
  _setBodyPoseActor(index: number, actor: IDynamicActor | null): void;

  /** @internal Capture completed poses from the first required writeback slot. */
  _readBodyPoses(first: number): Readonly<PhysicsBodyPoses>;
}

/** @internal A borrowed range of numeric query results, valid until the next physics operation. */
export interface PhysicsQueryResult<T extends ArrayLike<number> = Readonly<Float64Array>> {
  /** The current backing memory, including any WASM growth. */
  readonly values: T;
  /** The index of the first value. */
  readonly offset: number;
  /** The number of values in the range. */
  readonly length: number;
}

/** @internal Positions, rotations and sleep flags in eight Float32 lanes per Rigidbody. */
export interface PhysicsBodyPoses {
  /** Current memory, which may change on WASM growth during writeback. */
  readonly values: Float32Array;
  /** Float32 offset. Valid until the next capture or scene destruction. */
  offset: number;
}
