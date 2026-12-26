import {
  IPhysicsEvents,
  IPhysicsScene,
  IPhysicsShape,
  ITriggerEvent,
  PhysicsEventState,
  PhysicsQueryResult
} from "@galacean/engine-design";
import { Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import { Layer } from "../Layer";
import { Scene } from "../Scene";
import { Script } from "../Script";
import { UpdateFlagManager } from "../UpdateFlagManager";
import type { DisorderedArray } from "../utils/DisorderedArray";
import type { Collider } from "./collider/Collider";
import { Collision } from "./Collision";
import { HitResult } from "./HitResult";
import type { IShapeOwner } from "./interface/IShapeOwner";
import type { Joint } from "./joint/Joint";
import { PhysicsUtils } from "./PhysicsUtils";
import type { Rigidbody } from "./Rigidbody";

/**
 * Simulates colliders, rigidbodies, and constraints in a scene.
 * @remarks {@link Script.onPhysicsUpdate} runs before each fixed step. Collision and trigger callbacks observe the
 * completed step, and {@link Script.onUpdate} runs after the frame's physics steps. Scene queries apply pending
 * Transform edits before testing colliders.
 * Casts normalize world-space directions internally and only report hits at positive distances.
 * An invalid direction or a non-positive distance is a miss. Single-hit casts clear a supplied {@link HitResult}
 * on a miss.
 */
export class PhysicsScene implements IShapeOwner {
  private static readonly _identityQuaternion = new Quaternion(0, 0, 0, 1);
  private static readonly _defaultTriggerStay = Script.prototype.onTriggerStay;
  private static readonly _tempDirection = new Vector3();
  private static readonly _tempPosition = new Vector3();
  private static readonly _tempRotation = new Quaternion();
  private static _castDistance = Number.MAX_VALUE;
  private static _castLayerMask = Layer.Everything;
  private static readonly _scriptIndexSetter = (element: Script, index: number) => {
    element._entityScriptsIndex = index;
  };

  /**
   * @internal
   */
  static _releaseStaticActor(collider: Collider): void {
    // The collider may already have left its scene.
    const actor = collider._staticActor;
    if (!actor) return;
    actor.destroy();
    collider._staticActor = undefined;
  }

  private static _findFirstTriggerStayScriptIndex(scripts: DisorderedArray<Script>): number {
    const count = scripts.length;
    const elements = scripts._elements;
    let first = 0;
    while (first < count) {
      const script = elements[first];
      if (script && script.onTriggerStay !== PhysicsScene._defaultTriggerStay) break;
      first++;
    }
    return first;
  }

  private static _parseCastArgs<T extends HitResult | HitResult[]>(
    distanceOrResult?: number | T,
    layerMaskOrResult?: Layer | T,
    outResult?: T
  ): T | undefined {
    // Keep the parsed arguments in static fields so each cast avoids a temporary object.
    if (typeof layerMaskOrResult !== "number") {
      outResult ??= layerMaskOrResult;
      layerMaskOrResult = Layer.Everything;
    }
    if (typeof distanceOrResult !== "number") {
      outResult ??= distanceOrResult;
      distanceOrResult = Number.MAX_VALUE;
    }
    PhysicsScene._castDistance = distanceOrResult;
    PhysicsScene._castLayerMask = layerMaskOrResult;
    return outResult;
  }

  private static _clearHitResult(hitResult: HitResult): void {
    hitResult.entity = null;
    hitResult.collider = null;
    hitResult.distance = 0;
    hitResult.point.set(0, 0, 0);
    hitResult.normal.set(0, 0, 0);
  }

  /** @internal */
  _nativePhysicsScene: IPhysicsScene;
  /** @internal */
  _writingBackBody: Rigidbody | null;

  private _scene: Scene;
  private _restTime: number = 0;
  private _fixedTimeStep: number = 1 / 60;

  private readonly _staticColliders: Collider[] = [];
  private _bodies: Rigidbody[] = [];
  private _bodyOrderDirty = false;
  private readonly _bodyPaths = new WeakMap<Entity, BodyPath>();
  private _dirtyBodies: Rigidbody[] = [];
  private _dirtyColliders: Collider[] = [];
  private _dirtyJoints: Joint[] = [];
  private _pendingMassUpdates: Rigidbody[] = [];
  private _collision: Collision;
  private _dispatchReceivers: (Rigidbody | Collider)[] = [];

  private readonly _gravity = new Vector3(0, -9.81, 0);
  private _contactEventConsumerCount = 0;

  /**
   * Scene gravity. Changes at Float32 precision immediately wake dynamic bodies that use gravity.
   * Components must fit in a finite Float32. Invalid edits log an error and remain in the vector
   * without changing the gravity used by the physics simulation.
   */
  get gravity(): Vector3 {
    return this._gravity;
  }

  set gravity(value: Vector3) {
    if (this._gravity !== value) this._gravity.copyFrom(value);
  }

  /**
   * The simulation step in seconds. Defaults to 1 / 60.
   * Values that do not round to a positive normal Float32 log an error and are ignored.
   */
  get fixedTimeStep(): number {
    return this._fixedTimeStep;
  }

  set fixedTimeStep(value: number) {
    if (!PhysicsUtils.validatePositiveFloat32(value, "PhysicsScene fixedTimeStep")) return;
    this._fixedTimeStep = value;
  }

  /**
   * @internal
   */
  constructor(scene: Scene) {
    this._scene = scene;
    const nativePhysics = scene.engine._nativePhysics;
    if (nativePhysics) {
      this._nativePhysicsScene = nativePhysics.createPhysicsScene();
      this._nativePhysicsScene.setContactEventEnabled(false);
      this._onBodyPathChanged = this._onBodyPathChanged.bind(this);
      (scene._entityParentChanged ||= new UpdateFlagManager()).addListener(this._onBodyPathChanged);
    }

    const gravity = this._gravity;
    const appliedGravity = nativePhysics ? gravity.clone() : null;
    gravity._onValueChanged = () => {
      if (!PhysicsUtils.validateFiniteVectorF32(gravity, "PhysicsScene gravity")) return;
      if (!appliedGravity || !PhysicsUtils.differsF32(gravity, appliedGravity)) return;

      this._nativePhysicsScene.setGravity(gravity);
      appliedGravity.copyFrom(gravity);
      this._wakeBodiesUsingGravity();
    };
  }

  /**
   * Get whether two colliders can collide with each other.
   * @param layer1 - The first collision layer
   * @param layer2 - The second collision layer
   * @returns Whether the colliders should collide
   * @throws When either layer is not a single layer (`Layer.Layer0` to `Layer.Layer31`).
   */
  getColliderLayerCollision(layer1: Layer, layer2: Layer): boolean {
    return this._nativePhysicsScene.getColliderLayerCollision(
      PhysicsUtils.getLayerIndex(layer1),
      PhysicsUtils.getLayerIndex(layer2)
    );
  }

  /**
   * Set whether two colliders can collide with each other.
   * @param layer1 - The first collision layer
   * @param layer2 - The second collision layer
   * @param isCollide - Whether the colliders should collide
   * @throws When either layer is not a single layer (`Layer.Layer0` to `Layer.Layer31`).
   */
  setColliderLayerCollision(layer1: Layer, layer2: Layer, isCollide: boolean): void {
    this._nativePhysicsScene.setColliderLayerCollision(
      PhysicsUtils.getLayerIndex(layer1),
      PhysicsUtils.getLayerIndex(layer2),
      isCollide
    );
  }

  /**
   * Tests whether a world-space ray hits a collider.
   * @param ray - World-space ray. The direction is normalized internally.
   * @param outHitResult - Receives the closest hit.
   */
  raycast(ray: Ray, outHitResult?: HitResult): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param ray - World-space ray. The direction is normalized internally.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  raycast(ray: Ray, distance: number, outHitResult?: HitResult): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param ray - World-space ray. The direction is normalized internally.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  raycast(ray: Ray, distance: number, layerMask: Layer, outHitResult?: HitResult): boolean;

  raycast(
    ray: Ray,
    distanceOrResult?: number | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const hitResult = PhysicsScene._parseCastArgs(distanceOrResult, layerMaskOrResult, outHitResult);
    const distance = PhysicsScene._castDistance;
    const layerMask = PhysicsScene._castLayerMask;

    const normalizedDirection = PhysicsScene._tempDirection;
    let hits: PhysicsQueryResult | undefined;
    if (distance > 0 && Vector3.normalize(ray.direction, normalizedDirection)) {
      this._syncBodiesAndColliders();
      hits = this._nativePhysicsScene.raycast(ray.origin, normalizedDirection, distance, layerMask);
    }
    return this._finishCast(hits, hitResult);
  }

  // Without strictNullChecks, an explicit undefined output would otherwise match the overload returning a count.
  /**
   * Finds all positive-distance hits along a world-space ray in unspecified order.
   * @param ray - World-space ray. The direction is normalized internally.
   * @param distance - Maximum distance in world units. Defaults to `Number.MAX_VALUE`.
   * @param layerMask - Collision layers to include. Defaults to `Layer.Everything`.
   * @returns A new array of hits, empty on a miss, invalid direction or non-positive distance.
   */
  raycastAll(ray: Ray, distance?: number, layerMask?: Layer, outHitResults?: undefined): HitResult[];

  /**
   * Writes all ray hits in unspecified order.
   * @param ray - World-space ray.
   * @param outHitResults - Reusable array. Grows as needed and never shrinks.
   * @returns The hit count, or zero on a miss. Only the first `count` entries are valid.
   */
  raycastAll(ray: Ray, outHitResults: HitResult[]): number;

  /**
   * Writes all ray hits within the given distance in unspecified order.
   * @param ray - World-space ray.
   * @param distance - Maximum distance in world units. Defaults to `Number.MAX_VALUE`.
   * @param outHitResults - Reusable array. Grows as needed and never shrinks.
   * @returns The hit count, or zero on a miss. Only the first `count` entries are valid.
   */
  raycastAll(ray: Ray, distance: number | undefined, outHitResults: HitResult[]): number;

  /**
   * Writes all matching ray hits in unspecified order.
   * @param ray - World-space ray. The direction is normalized internally.
   * @param distance - Maximum distance in world units. Defaults to `Number.MAX_VALUE`.
   * @param layerMask - Collision layers to include. Defaults to `Layer.Everything`.
   * @param outHitResults - Reusable array. Grows as needed and never shrinks.
   * @returns The hit count, or zero on a miss. Only the first `count` entries are valid.
   * @remarks Reusing the array overwrites its hits and clears entity and collider references in unused entries.
   */
  raycastAll(ray: Ray, distance: number | undefined, layerMask: Layer | undefined, outHitResults: HitResult[]): number;

  raycastAll(
    ray: Ray,
    distanceOrResults?: number | HitResult[],
    layerMaskOrResults?: Layer | HitResult[],
    outResults?: HitResult[]
  ): HitResult[] | number {
    const out = PhysicsScene._parseCastArgs(distanceOrResults, layerMaskOrResults, outResults);
    const distance = PhysicsScene._castDistance;
    const layerMask = PhysicsScene._castLayerMask;

    const normalizedDirection = PhysicsScene._tempDirection;
    let hits: PhysicsQueryResult | undefined;
    if (distance > 0 && Vector3.normalize(ray.direction, normalizedDirection)) {
      this._syncBodiesAndColliders();
      hits = this._nativePhysicsScene.raycastAll(ray.origin, normalizedDirection, distance, layerMask);
    }

    const results = out ?? [];
    const hitStride = 8;
    const hitCount = hits ? hits.length / hitStride : 0;

    // Clear spare slots first so a shared HitResult can't erase a new hit.
    for (let i = hitCount, n = results.length; i < n; i++) {
      const hit = results[i];
      if (hit) {
        hit.entity = null;
        hit.collider = null;
      }
    }

    if (hits) {
      const { values, offset } = hits;
      for (let i = 0, src = offset; i < hitCount; i++, src += hitStride) {
        const hit = (results[i] ||= new HitResult());
        this._writeHitResult(values, src, hit);
      }
    }
    return out ? hitCount : results;
  }

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(center: Vector3, halfExtents: Vector3, direction: Vector3, outHitResult?: HitResult): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    direction: Vector3,
    distance: number,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    direction: Vector3,
    distance: number,
    layerMask: Layer,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param orientation - Rotation of the box in world space.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    direction: Vector3,
    orientation: Quaternion,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param orientation - Rotation of the box in world space.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    direction: Vector3,
    orientation: Quaternion,
    distance: number,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param center - Initial center in world space.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param direction - Sweep direction in world space.
   * @param orientation - Rotation of the box in world space.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    direction: Vector3,
    orientation: Quaternion,
    distance: number,
    layerMask: Layer,
    outHitResult?: HitResult
  ): boolean;

  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    direction: Vector3,
    orientationOrDistanceOrResult: Quaternion | number | HitResult = PhysicsScene._identityQuaternion,
    distanceOrLayerMaskOrResult?: number | Layer | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const hasOrientation = orientationOrDistanceOrResult instanceof Quaternion;
    const orientation = hasOrientation ? orientationOrDistanceOrResult : PhysicsScene._identityQuaternion;
    const hitResult = hasOrientation
      ? PhysicsScene._parseCastArgs<HitResult>(distanceOrLayerMaskOrResult, layerMaskOrResult, outHitResult)
      : PhysicsScene._parseCastArgs<HitResult>(
          orientationOrDistanceOrResult,
          distanceOrLayerMaskOrResult,
          layerMaskOrResult as HitResult | undefined
        );
    const distance = PhysicsScene._castDistance;
    const mask = PhysicsScene._castLayerMask;

    const normalizedDirection = PhysicsScene._tempDirection;
    let hits: PhysicsQueryResult | undefined;
    if (
      distance > 0 &&
      PhysicsUtils.isValidVec3(halfExtents, PhysicsUtils.isValidPositiveFloat32) &&
      Vector3.normalize(direction, normalizedDirection)
    ) {
      this._syncBodiesAndColliders();
      hits = this._nativePhysicsScene.boxCast(center, orientation, halfExtents, normalizedDirection, distance, mask);
    }
    return this._finishCast(hits, hitResult);
  }

  /**
   * Tests whether sweeping a sphere hits a collider.
   * @param outHitResult - Receives the closest hit.
   */
  sphereCast(center: Vector3, radius: number, direction: Vector3, outHitResult?: HitResult): boolean;

  /**
   * Tests whether sweeping a sphere hits a collider.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  sphereCast(center: Vector3, radius: number, direction: Vector3, distance: number, outHitResult?: HitResult): boolean;

  /**
   * Tests whether sweeping a sphere hits a collider.
   * @param center - Initial center in world space.
   * @param radius - Radius in world units.
   * @param direction - Sweep direction in world space.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  sphereCast(
    center: Vector3,
    radius: number,
    direction: Vector3,
    distance: number,
    layerMask: Layer,
    outHitResult?: HitResult
  ): boolean;

  sphereCast(
    center: Vector3,
    radius: number,
    direction: Vector3,
    distanceOrResult?: number | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const hitResult = PhysicsScene._parseCastArgs(distanceOrResult, layerMaskOrResult, outHitResult);
    const distance = PhysicsScene._castDistance;
    const layerMask = PhysicsScene._castLayerMask;

    const normalizedDirection = PhysicsScene._tempDirection;
    let hits: PhysicsQueryResult | undefined;
    if (
      distance > 0 &&
      PhysicsUtils.isValidPositiveFloat32(radius) &&
      Vector3.normalize(direction, normalizedDirection)
    ) {
      this._syncBodiesAndColliders();
      hits = this._nativePhysicsScene.sphereCast(center, radius, normalizedDirection, distance, layerMask);
    }
    return this._finishCast(hits, hitResult);
  }

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(center: Vector3, radius: number, height: number, direction: Vector3, outHitResult?: HitResult): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(
    center: Vector3,
    radius: number,
    height: number,
    direction: Vector3,
    distance: number,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(
    center: Vector3,
    radius: number,
    height: number,
    direction: Vector3,
    distance: number,
    layerMask: Layer,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param orientation - World-space rotation of the capsule, whose local long axis is Y.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(
    center: Vector3,
    radius: number,
    height: number,
    direction: Vector3,
    orientation: Quaternion,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param orientation - World-space rotation of the capsule, whose local long axis is Y.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(
    center: Vector3,
    radius: number,
    height: number,
    direction: Vector3,
    orientation: Quaternion,
    distance: number,
    outHitResult?: HitResult
  ): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param center - Initial center in world space.
   * @param radius - Radius in world units.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param direction - Sweep direction in world space.
   * @param orientation - World-space rotation of the capsule, whose local long axis is Y.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(
    center: Vector3,
    radius: number,
    height: number,
    direction: Vector3,
    orientation: Quaternion,
    distance: number,
    layerMask: Layer,
    outHitResult?: HitResult
  ): boolean;

  capsuleCast(
    center: Vector3,
    radius: number,
    height: number,
    direction: Vector3,
    orientationOrDistanceOrResult: Quaternion | number | HitResult = PhysicsScene._identityQuaternion,
    distanceOrLayerMaskOrResult?: number | Layer | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const hasOrientation = orientationOrDistanceOrResult instanceof Quaternion;
    const orientation = hasOrientation ? orientationOrDistanceOrResult : PhysicsScene._identityQuaternion;
    const hitResult = hasOrientation
      ? PhysicsScene._parseCastArgs<HitResult>(distanceOrLayerMaskOrResult, layerMaskOrResult, outHitResult)
      : PhysicsScene._parseCastArgs<HitResult>(
          orientationOrDistanceOrResult,
          distanceOrLayerMaskOrResult,
          layerMaskOrResult as HitResult | undefined
        );
    const distance = PhysicsScene._castDistance;
    const mask = PhysicsScene._castLayerMask;

    const halfHeight = PhysicsUtils.getCapsuleHalfHeight(radius, height);
    const normalizedDirection = PhysicsScene._tempDirection;
    let hits: PhysicsQueryResult | undefined;
    if (distance > 0 && halfHeight >= 0 && Vector3.normalize(direction, normalizedDirection)) {
      this._syncBodiesAndColliders();
      const nativeScene = this._nativePhysicsScene;
      hits =
        halfHeight > 0
          ? nativeScene.capsuleCast(center, radius, halfHeight, orientation, normalizedDirection, distance, mask)
          : nativeScene.sphereCast(center, radius, normalizedDirection, distance, mask);
    }
    return this._finishCast(hits, hitResult);
  }

  /**
   * Finds the colliders overlapping a box.
   * @param center - Center in world space.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param orientation - Rotation of the box in world space. Defaults to the identity rotation.
   * @param layerMask - Collision layers to include. Defaults to `Layer.Everything`.
   * @param colliders - Output array whose contents are replaced. Omit to allocate an array.
   * @returns The output array, emptied when the dimensions are invalid or there are no overlaps.
   */
  overlapBoxAll(
    center: Vector3,
    halfExtents: Vector3,
    orientation: Quaternion = PhysicsScene._identityQuaternion,
    layerMask: Layer = Layer.Everything,
    colliders?: Collider[]
  ): Collider[] {
    let ids: PhysicsQueryResult<ArrayLike<number>> | undefined;
    if (PhysicsUtils.isValidVec3(halfExtents, PhysicsUtils.isValidPositiveFloat32)) {
      this._syncBodiesAndColliders();
      ids = this._nativePhysicsScene.overlapBoxAll(center, orientation, halfExtents, layerMask);
    }
    return this._collectColliders(ids, colliders);
  }

  /**
   * Finds the colliders overlapping a sphere.
   * @param center - Center in world space.
   * @param radius - Radius in world units.
   * @param layerMask - Collision layers to include. Defaults to `Layer.Everything`.
   * @param colliders - Output array whose contents are replaced. Omit to allocate an array.
   * @returns The output array, emptied when the dimensions are invalid or there are no overlaps.
   */
  overlapSphereAll(
    center: Vector3,
    radius: number,
    layerMask: Layer = Layer.Everything,
    colliders?: Collider[]
  ): Collider[] {
    let ids: PhysicsQueryResult<ArrayLike<number>> | undefined;
    if (PhysicsUtils.isValidPositiveFloat32(radius)) {
      this._syncBodiesAndColliders();
      ids = this._nativePhysicsScene.overlapSphereAll(center, radius, layerMask);
    }
    return this._collectColliders(ids, colliders);
  }

  /**
   * Finds the colliders overlapping a capsule.
   * @param center - Center in world space.
   * @param radius - Radius in world units.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param orientation - World-space rotation of the capsule, whose local long axis is Y. Defaults to the identity rotation.
   * @param layerMask - Collision layers to include. Defaults to `Layer.Everything`.
   * @param colliders - Output array whose contents are replaced. Omit to allocate an array.
   * @returns The output array, emptied when the dimensions are invalid or there are no overlaps.
   */
  overlapCapsuleAll(
    center: Vector3,
    radius: number,
    height: number,
    orientation: Quaternion = PhysicsScene._identityQuaternion,
    layerMask: Layer = Layer.Everything,
    colliders?: Collider[]
  ): Collider[] {
    const halfHeight = PhysicsUtils.getCapsuleHalfHeight(radius, height);
    let ids: PhysicsQueryResult<ArrayLike<number>> | undefined;
    if (halfHeight >= 0) {
      this._syncBodiesAndColliders();
      const nativeScene = this._nativePhysicsScene;
      ids =
        halfHeight > 0
          ? nativeScene.overlapCapsuleAll(center, radius, halfHeight, orientation, layerMask)
          : nativeScene.overlapSphereAll(center, radius, layerMask);
    }
    return this._collectColliders(ids, colliders);
  }

  /**
   * @internal
   */
  _update(deltaTime: number): void {
    const fixedTimeStep = this._fixedTimeStep;
    const simulateTime = this._restTime + deltaTime;
    const step = Math.floor(simulateTime / fixedTimeStep);
    this._restTime = simulateTime - step * fixedTimeStep;
    if (step === 0) return;

    const scene = this._scene;
    const componentsManager = scene._componentsManager;
    const nativePhysicsScene = this._nativePhysicsScene;
    const pendingMassUpdates = this._pendingMassUpdates;
    const dirtyJoints = this._dirtyJoints;
    for (let i = 0; i < step; i++) {
      if (!scene.isActive) return;
      componentsManager.callScriptOnPhysicsUpdate();
      if (!scene.isActive) return;
      this._syncBodiesAndColliders();
      while (pendingMassUpdates.length) {
        const body = pendingMassUpdates.pop()!;
        body._massUpdateIndex = -1;
        body._syncMass();
      }
      // Only the solver consumes joint parameters. Scene queries need poses and shapes only.
      while (dirtyJoints.length) {
        const joint = dirtyJoints.pop()!;
        joint._dirtyIndex = -1;
        joint._syncDirtyParameters();
      }
      const events = nativePhysicsScene.update(fixedTimeStep);
      this._writeBackPoses();
      this._dispatchEvents(events);
    }
  }

  /**
   * @internal
   */
  _syncBodiesAndColliders(): void {
    // Apply Rigidbody poses first, then collider geometry and relative poses.
    const dirtyBodies = this._dirtyBodies;
    while (dirtyBodies.length) {
      const body = dirtyBodies.pop()!;
      body._dirtyIndex = -1;
      body._syncPose();
    }
    const dirtyColliders = this._dirtyColliders;
    while (dirtyColliders.length) {
      const collider = dirtyColliders.pop()!;
      collider._dirtyIndex = -1;
      collider._sync();
    }
  }

  /**
   * @internal
   */
  _syncStaticActorPose(collider: Collider): boolean {
    const transform = collider.entity.transform;
    const position = transform.worldPosition;
    const rotation = transform.worldRotationQuaternion;
    if (!PhysicsUtils.isValidPose(position, rotation)) return false;

    const nativePosition = (collider._nativeWorldPosition ||= new Vector3());
    const nativeRotation = (collider._nativeWorldRotation ||= new Quaternion());
    if (!PhysicsUtils.poseDiffersF32(position, rotation, nativePosition, nativeRotation)) return true;

    nativePosition.copyFrom(position);
    nativeRotation.copyFrom(rotation);
    // A cached actor also needs edits made while the collider was disabled.
    collider._staticActor?.setWorldTransform(position, rotation);
    return true;
  }

  /**
   * @internal
   */
  _addShape(collider: Collider, shape: IPhysicsShape, previous: IPhysicsShape | null): void {
    if (previous) return collider._staticActor!.replaceShape(previous, shape);

    let actor = collider._staticActor;
    if (!actor) {
      // The first attachment always syncs the static pose before creating the actor.
      actor = this._scene.engine._nativePhysics!.createStaticActor(
        collider._nativeWorldPosition!,
        collider._nativeWorldRotation!
      );
      collider._staticActor = actor;
    }
    actor.addShape(shape);
    this._nativePhysicsScene.addActor(actor);
    collider._ownerIndex = this._staticColliders.push(collider) - 1;
    collider._owner = this;
  }

  /**
   * @internal
   */
  _removeShape(collider: Collider, shape: IPhysicsShape): void {
    const actor = collider._staticActor!;
    actor.removeShape(shape);
    this._nativePhysicsScene.removeActor(actor);
    PhysicsUtils.removeIndexed(this._staticColliders, collider, "_ownerIndex");
    collider._owner = null;
  }

  /**
   * @internal
   */
  _removeDirtyCollider(collider: Collider): void {
    PhysicsUtils.removeIndexed(this._dirtyColliders, collider, "_dirtyIndex");
  }

  /**
   * @internal
   */
  _markColliderDirty(collider: Collider): void {
    if (collider._dirtyIndex === -1) collider._dirtyIndex = this._dirtyColliders.push(collider) - 1;
  }

  /**
   * @internal
   */
  _addRigidbody(body: Rigidbody): void {
    this._nativePhysicsScene.addActor(body._nativeActor!);
    this._setBodySlot(this._bodies.length, body);
    const path = this._retainBodyPath(body.entity);
    path.body = body;
    // A path already in use has descendants that precede this newly appended body.
    if (path.references > 1) this._bodyOrderDirty = true;
    this._markBodyDirty(body);
  }

  /**
   * @internal
   */
  _removeRigidbody(body: Rigidbody): void {
    PhysicsUtils.removeIndexed(this._dirtyBodies, body, "_dirtyIndex");
    PhysicsUtils.removeIndexed(this._pendingMassUpdates, body, "_massUpdateIndex");

    const bodies = this._bodies;
    const index = body._bodyIndex;
    // After a scene change in onDisable, the old index may point to another body here.
    // Clear it so this body ignores move() even when we leave the slot untouched.
    body._bodyIndex = -1;
    if (index === -1 || bodies[index] !== body) return;

    const path = this._bodyPaths.get(body.entity)!;
    path.body = null;
    this._releaseBodyPath(path);
    const last = bodies.pop()!;
    if (last !== body) {
      this._setBodySlot(index, last);
      if (!this._bodyOrderDirty) {
        const parent = this._findParentBody(last.entity);
        this._bodyOrderDirty = !!parent && parent._bodyIndex > index;
      }
    }
    this._nativePhysicsScene.setBodyPoseSlot(bodies.length, null);
    this._nativePhysicsScene.removeActor(body._nativeActor!);
  }

  /**
   * @internal
   */
  _markBodyDirty(body: Rigidbody): void {
    if (body._dirtyIndex === -1) body._dirtyIndex = this._dirtyBodies.push(body) - 1;
  }

  /**
   * @internal
   */
  _syncBodyPose(body: Rigidbody): void {
    PhysicsUtils.removeIndexed(this._dirtyBodies, body, "_dirtyIndex");
    body._syncPose();
  }

  /**
   * @internal
   */
  _markJointDirty(joint: Joint): void {
    if (joint._dirtyIndex === -1) joint._dirtyIndex = this._dirtyJoints.push(joint) - 1;
  }

  /**
   * @internal
   */
  _removeDirtyJoint(joint: Joint): void {
    PhysicsUtils.removeIndexed(this._dirtyJoints, joint, "_dirtyIndex");
  }

  /**
   * @internal
   */
  _queueMassUpdate(body: Rigidbody): void {
    if (body._massUpdateIndex === -1) body._massUpdateIndex = this._pendingMassUpdates.push(body) - 1;
  }

  /**
   * @internal
   */
  _addContactEventConsumer(delta: 1 | -1): void {
    const wasEnabled = this._contactEventConsumerCount > 0;
    this._contactEventConsumerCount += delta;
    const enabled = this._contactEventConsumerCount > 0;
    wasEnabled !== enabled && this._nativePhysicsScene?.setContactEventEnabled(enabled);
  }

  /**
   * @internal
   */
  _gc(): void {
    this._dispatchReceivers.length = 0;
    this._nativePhysicsScene?.gc();
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._scene._entityParentChanged?.removeListener(this._onBodyPathChanged);
    this._dispatchReceivers.length = 0;
    this._gravity._onValueChanged = null;
    // A lifecycle callback can leave a shape registered after its entity has gone.
    const colliders = this._staticColliders;
    for (let i = colliders.length - 1; i >= 0; i--) {
      const collider = colliders[i];
      collider._removeShape();
      PhysicsScene._releaseStaticActor(collider);
    }
    this._nativePhysicsScene?.destroy();
    this._nativePhysicsScene = null!;
  }

  private _writeHitResult(hits: Readonly<Float64Array>, offset: number, outHitResult: HitResult): void {
    const collider = this._scene.engine._collidersById[hits[offset]];
    outHitResult.entity = collider.entity;
    outHitResult.collider = collider;
    outHitResult.distance = hits[offset + 1];
    outHitResult.point.copyFromArray(hits, offset + 2);
    outHitResult.normal.copyFromArray(hits, offset + 5);
  }

  private _finishCast(hits: PhysicsQueryResult | undefined, outHitResult?: HitResult): boolean {
    if (outHitResult) {
      if (hits) this._writeHitResult(hits.values, hits.offset, outHitResult);
      else PhysicsScene._clearHitResult(outHitResult);
    }
    return !!hits;
  }

  private _collectColliders(ids: PhysicsQueryResult<ArrayLike<number>> | undefined, out?: Collider[]): Collider[] {
    const result = out ?? [];
    if (ids) {
      const { values, offset, length } = ids;
      const colliders = this._scene.engine._collidersById;
      for (let i = 0; i < length; i++) result[i] = colliders[values[offset + i]];
      result.length = length;
    } else {
      result.length = 0;
    }
    return result;
  }

  private _wakeBodiesUsingGravity(): void {
    const bodies = this._bodies;
    for (let i = 0, n = bodies.length; i < n; i++) {
      const body = bodies[i];
      if (body.useGravity && !body.isKinematic) body.wakeUp();
    }
  }

  private _writeBackPoses(): void {
    if (this._bodyOrderDirty) this._sortBodies();
    const bodies = this._bodies;
    const count = bodies.length;
    let first = 0;
    // Only settled kinematic bodies can skip the native read. A sleeping body may wake during this step.
    while (first < count && bodies[first].isKinematic && bodies[first]._hasSettledPose) first++;
    if (first === count) return;

    const position = PhysicsScene._tempPosition;
    const rotation = PhysicsScene._tempRotation;
    const { offset, values } = this._nativePhysicsScene.readBodyPoses(first);
    for (let i = first; i < count; i++) {
      const body = bodies[i];
      const bodyOffset = offset + i * 8;
      const sleeping = values[bodyOffset + 7] !== 0;
      if (body._hasSettledPose && (sleeping || body.isKinematic)) continue;
      position.copyFromArray(values, bodyOffset);
      rotation.copyFromArray(values, bodyOffset + 3);
      this._writingBackBody = body;
      body._writeBack(position, rotation, sleeping);
      this._writingBackBody = null;
    }
  }

  private _setBodySlot(index: number, body: Rigidbody): void {
    this._bodies[index] = body;
    body._bodyIndex = index;
    this._nativePhysicsScene.setBodyPoseSlot(index, body._nativeActor!);
  }

  private _retainBodyPath(entity: Entity): BodyPath {
    let path = this._bodyPaths.get(entity);
    if (path) {
      path.references++;
    } else {
      const parent = entity.parent;
      path = {
        entity,
        parent: parent?.scene === this._scene ? this._retainBodyPath(parent) : null,
        body: null,
        references: 1
      };
      this._bodyPaths.set(entity, path);
    }
    return path;
  }

  private _releaseBodyPath(path: BodyPath | null): void {
    while (path && --path.references === 0) {
      this._bodyPaths.delete(path.entity);
      path = path.parent;
    }
  }

  private _onBodyPathChanged(_: number, entity: Entity): void {
    if (!this._bodies.length) return;
    const path = this._bodyPaths.get(entity);
    if (!path) return;

    // The parent changes before the entity's scene is updated.
    const parent = entity.parent;
    const nextParent = parent?.scene === this._scene ? parent : null;
    const previousParentPath = path.parent;
    if (nextParent === (previousParentPath?.entity ?? null)) return;

    // Retain first to keep the shared part of the path alive.
    path.parent = nextParent ? this._retainBodyPath(nextParent) : null;
    this._releaseBodyPath(previousParentPath);

    if (!nextParent || this._bodyOrderDirty) return;
    const ancestor = this._findParentBody(entity);
    if (ancestor && ancestor._bodyIndex > 0) {
      this._bodyOrderDirty = this._hasEarlierBody(path, ancestor._bodyIndex);
    }
  }

  private _getRegisteredBody(path: BodyPath): Rigidbody | null {
    // During an onDisable transfer a body's slot can already belong to another scene.
    const body = path.body;
    return body && body._bodyIndex !== -1 && this._bodies[body._bodyIndex] === body ? body : null;
  }

  private _findParentBody(entity: Entity): Rigidbody | null {
    for (let path = this._bodyPaths.get(entity)!.parent; path; path = path.parent) {
      const body = this._getRegisteredBody(path);
      if (body) return body;
    }
    return null;
  }

  private _hasEarlierBody(path: BodyPath, ancestorIndex: number): boolean {
    const body = this._getRegisteredBody(path);
    // The subtree is already ordered, so no descendant can precede this body.
    if (body) return body._bodyIndex < ancestorIndex;

    const children = path.entity._children;
    for (let i = 0, n = children.length; i < n; i++) {
      const child = this._bodyPaths.get(children[i]);
      if (child && this._hasEarlierBody(child, ancestorIndex)) return true;
    }
    return false;
  }

  private _sortBodies(): void {
    this._bodyOrderDirty = false;
    const bodies = this._bodies;
    // Publish ancestors first so each body's world pose is converted against its parent's simulated pose.
    for (let i = 0, n = bodies.length - 1; i < n; i++) {
      let body = bodies[i];
      let parent = this._findParentBody(body.entity);
      while (parent && parent._bodyIndex > i) {
        this._setBodySlot(parent._bodyIndex, body);
        this._setBodySlot(i, parent);
        body = parent;
        parent = this._findParentBody(body.entity);
      }
    }
  }

  private _dispatchEvents(events: IPhysicsEvents): void {
    const { contactEvents, contactEventCount, triggerEvents } = events;
    const triggerCount = triggerEvents.length;
    const firstTriggerIndex = this._findFirstDispatchableTriggerIndex(triggerEvents);
    if (firstTriggerIndex === triggerCount && !contactEventCount) return;

    // A callback can change the owner of a collider in a later event of this step.
    const receivers = this._dispatchReceivers;
    const contactOffset = this._snapshotReceivers(triggerEvents, firstTriggerIndex, triggerCount, receivers, 0);
    this._snapshotReceivers(contactEvents, 0, contactEventCount, receivers, contactOffset);

    for (let i = firstTriggerIndex, offset = 0; i < triggerCount; i++, offset += 4) {
      this._dispatchPair(triggerEvents[i].state, receivers, offset);
    }
    if (contactEventCount > 0) {
      const collision = (this._collision ||= new Collision());
      for (let i = 0, offset = contactOffset; i < contactEventCount; i++, offset += 4) {
        const event = contactEvents[i];
        collision._nativeCollision = event;
        this._dispatchPair(event.state, receivers, offset, collision);
      }
      collision._nativeCollision = collision.collider = collision.selfCollider = null!;
    }
  }

  // Only skip the leading silent stays. Earlier callbacks may add listeners for later events.
  private _findFirstDispatchableTriggerIndex(events: readonly ITriggerEvent[]): number {
    const colliders = this._scene.engine._collidersById;
    for (let i = 0, count = events.length; i < count; i++) {
      const event = events[i];
      if (event.state !== PhysicsEventState.Stay) return i;
      const collider0 = colliders[event.shape0Id];
      const collider1 = colliders[event.shape1Id];
      const scripts0 = (collider0._attachedRigidbody ?? collider0).entity._scripts;
      const scripts1 = (collider1._attachedRigidbody ?? collider1).entity._scripts;
      if (
        PhysicsScene._findFirstTriggerStayScriptIndex(scripts0) !== scripts0.length ||
        PhysicsScene._findFirstTriggerStayScriptIndex(scripts1) !== scripts1.length
      ) {
        return i;
      }
    }
    return events.length;
  }

  private _snapshotReceivers(
    events: readonly ITriggerEvent[],
    first: number,
    endExclusive: number,
    out: (Rigidbody | Collider)[],
    offset: number
  ): number {
    // Each event occupies four slots: [collider0, receiver0, collider1, receiver1].
    const colliders = this._scene.engine._collidersById;
    for (let i = first; i < endExclusive; i++, offset += 4) {
      const event = events[i];
      const collider0 = colliders[event.shape0Id];
      const collider1 = colliders[event.shape1Id];
      out[offset] = collider0;
      out[offset + 1] = collider0._attachedRigidbody ?? collider0;
      out[offset + 2] = collider1;
      out[offset + 3] = collider1._attachedRigidbody ?? collider1;
    }
    return offset;
  }

  private _dispatchPair(
    state: PhysicsEventState,
    receivers: (Rigidbody | Collider)[],
    offset: number,
    collision?: Collision
  ): void {
    const collider0 = <Collider>receivers[offset];
    const receiver0 = receivers[offset + 1];
    const collider1 = <Collider>receivers[offset + 2];
    const receiver1 = receivers[offset + 3];
    receivers[offset] = receivers[offset + 1] = receivers[offset + 2] = receivers[offset + 3] = null!;
    this._dispatchScripts(state, receiver0, collider0, collider1, collision);
    this._dispatchScripts(state, receiver1, collider1, collider0, collision);
  }

  private _dispatchScripts(
    state: PhysicsEventState,
    receiver: Rigidbody | Collider,
    self: Collider,
    other: Collider,
    collision?: Collision
  ): void {
    const entity = receiver.entity;
    const scripts = entity._scripts;
    const count = scripts.length;
    const elements = scripts._elements;
    const first =
      !collision && state === PhysicsEventState.Stay ? PhysicsScene._findFirstTriggerStayScriptIndex(scripts) : 0;
    if (first === count) return;
    scripts._startLoop();
    // A previous callback can deactivate this scene or move the receiver to another scene.
    for (let i = first; i < count && entity._isActiveInHierarchy && entity._scene === this._scene; i++) {
      const script = elements[i];
      if (!script) continue;
      if (collision) {
        collision.collider = other;
        collision.selfCollider = self;
        if (state === PhysicsEventState.Stay) script.onCollisionStay(collision);
        else if (state === PhysicsEventState.Enter) script.onCollisionEnter(collision);
        else script.onCollisionExit(collision);
      } else {
        if (state === PhysicsEventState.Stay) script.onTriggerStay(other, self);
        else if (state === PhysicsEventState.Enter) script.onTriggerEnter(other, self);
        else script.onTriggerExit(other, self);
      }
    }
    scripts._endLoop(PhysicsScene._scriptIndexSetter);
  }
}

// Sibling branches share the same path to the scene root.
interface BodyPath {
  entity: Entity;
  parent: BodyPath | null;
  body: Rigidbody | null;
  // One reference for the local body, plus one for each tracked child.
  references: number;
}
