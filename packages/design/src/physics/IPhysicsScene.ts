import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ICharacterController, CharacterControllerOptions } from "./ICharacterController";
import { IDynamicActor } from "./IDynamicActor";
import { IPhysicsActor } from "./IPhysicsActor";
import { IPhysicsEvents } from "./IPhysicsEvents";
import { IHingeJoint, IJoint, ISpringJoint } from "./joints/index";

/**
 * A native simulation scene with joints, scene queries, and buffered events.
 * @remarks
 * - Scene queries include both solid and trigger shapes whose `1 << layer` bit matches `layerMask` (`((1 << layer) & layerMask) !== 0`).
 * - Cast queries (`raycast`, `raycastAll`, `boxCast`, `sphereCast`, `capsuleCast`) ignore initial overlaps
 *   (`distance <= 0`) and backfaces, and pack eight `Float64` values per hit (`length === hitCount * 8`): collider ID,
 *   distance, point XYZ, and normal XYZ.
 * - Overlap queries (`overlapBoxAll`, `overlapSphereAll`, `overlapCapsuleAll`) pack one collider ID per element
 *   (`length === hitCount`).
 * - Consume query results synchronously before another physics operation.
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
  createFixedJoint(actor: IPhysicsActor, connectedActor: IPhysicsActor | null): IJoint;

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
   * Get whether two collision layers can collide with each other (all pairs collide by default).
   * @param layer1 - The first collision layer index, from 0 to 31
   * @param layer2 - The second collision layer index, from 0 to 31
   * @returns Whether the layers should collide
   */
  getColliderLayerCollision(layer1: number, layer2: number): boolean;

  /**
   * Set whether two collision layers can collide with each other.
   * @param layer1 - The first collision layer index, from 0 to 31
   * @param layer2 - The second collision layer index, from 0 to 31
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

  /**
   * Set, update, or append a Rigidbody writeback slot, or pass `null` to remove the last slot.
   * @param index - Zero-based slot index (`0 .. slotCount - 1` to update, `slotCount` to append, or `slotCount - 1` with `null` to pop)
   * @param actor - Native dynamic actor for this slot, or `null` when shrinking the slot list from the tail
   * @internal
   */
  _setBodyPoseActor(index: number, actor: IDynamicActor | null): void;

  /**
   * Capture completed simulation poses starting from writeback slot `first`.
   * @param first - Zero-based starting slot index refreshed on this capture; slots `0 .. first - 1` are not refreshed
   * @returns Borrowed pose buffer whose {@link PhysicsBodyPoses.offset} points to **slot 0** in `Float32` elements
   * (not slot `first`). Each slot spans 8 `Float32` elements: world position `xyz` (0..2), world rotation `xyzw`
   * (3..6), and sleep flag (7, non-zero when sleeping). Calling `_readBodyPoses(2)` writes its first refreshed
   * record starting at `values[offset + 16]` (`offset + first * 8`).
   * @internal
   */
  _readBodyPoses(first: number): Readonly<PhysicsBodyPoses>;
}

/**
 * Borrowed slice of numeric query results, valid synchronously until the next physics operation on this scene.
 * @remarks Cast results pack 8 `Float64` values per hit (`length === hitCount * 8`), while overlap results store 1
 * collider ID per element (`length === hitCount`).
 * @internal
 */
export interface PhysicsQueryResult<T extends ArrayLike<number> = Readonly<Float64Array>> {
  /** Current backing memory, resolved live against any WASM memory growth. */
  readonly values: T;
  /** Zero-based element index of the first value in {@link values}. */
  readonly offset: number;
  /** Number of elements in the borrowed slice `[offset, offset + length)`. */
  readonly length: number;
}

/**
 * Captured dynamic body poses packed as 8 `Float32` elements per writeback slot: world position `xyz` (0..2), world
 * rotation `xyzw` (3..6), and sleep flag (7, non-zero when sleeping).
 * @internal
 */
export interface PhysicsBodyPoses {
  /** Current `Float32Array` backing memory, which may change on WASM growth between steps. */
  readonly values: Float32Array;
  /**
   * Zero-based `Float32` element index of **slot 0** in {@link values}, valid until the next
   * {@link IPhysicsScene._readBodyPoses} capture or scene destruction. Slot `i` begins at `values[offset + i * 8]`.
   */
  offset: number;
}
