import {
  IDynamicActor,
  IPhysicsEvents,
  IPhysicsScene,
  ITriggerEvent,
  PhysicsEventState,
  PhysicsQueryResult
} from "@galacean/engine-design";
import { MathUtil, Ray, Vector3, Quaternion } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Layer } from "../Layer";
import { Scene } from "../Scene";
import { Script } from "../Script";
import type { DisorderedArray } from "../utils/DisorderedArray";
import { Collider } from "./Collider";
import { Collision } from "./Collision";
import { HitResult } from "./HitResult";
import { PhysicsUtils } from "./PhysicsUtils";
import { Rigidbody } from "./Rigidbody";

/**
 * Simulates colliders, rigidbodies, and constraints in a scene.
 * @remarks {@link Script.onPhysicsUpdate} runs before each fixed step. Collision and trigger callbacks observe the
 * completed step, and {@link Script.onUpdate} runs after the frame's physics steps. Scene queries apply pending
 * Transform edits before testing colliders while {@link autoSyncTransforms} is enabled.
 * Casts normalize world-space directions internally and only report hits at positive distances.
 * An invalid direction or a non-positive distance is a miss. Single-hit casts clear a supplied {@link HitResult}
 * on a miss.
 */
export class PhysicsScene {
  private static readonly _identityQuaternion = new Quaternion(0, 0, 0, 1);
  private static readonly _defaultTriggerStay = Script.prototype.onTriggerStay;
  private static readonly _tempDirection = new Vector3();
  private static readonly _raycastHitPool: HitResult[] = [];
  private static readonly _tempPosition = new Vector3();
  private static readonly _tempRotation = new Quaternion();
  private static readonly _dispatchReceivers: (Rigidbody | Collider)[][] = [];
  private static readonly _parsedCastArgs = {
    orientation: PhysicsScene._identityQuaternion,
    distance: Number.MAX_VALUE,
    layerMask: Layer.Everything,
    hitResult: undefined as HitResult | undefined
  };
  private static readonly _scriptIndexSetter = (element: Script, index: number) => {
    element._entityScriptsIndex = index;
  };
  /** @internal */
  static _clearPools(): void {
    PhysicsScene._raycastHitPool.length = PhysicsScene._dispatchReceivers.length = 0;
  }
  private static _snapshotReceivers(
    event: { shape0Id: number; shape1Id: number },
    out: (Rigidbody | Collider)[],
    offset: number
  ): void {
    const objects = Engine._physicalObjectsMap;
    const collider0 = objects[event.shape0Id];
    const collider1 = objects[event.shape1Id];
    out[offset] = collider0;
    out[offset + 1] = collider0._attachedBody ?? collider0;
    out[offset + 2] = collider1;
    out[offset + 3] = collider1._attachedBody ?? collider1;
  }

  private static _firstTriggerStayScript(scripts: DisorderedArray<Script>): number {
    const count = scripts.length;
    if (count === 0) return 0;
    const elements = scripts._elements;
    let first = 0;
    while (first < count && elements[first]?.onTriggerStay === PhysicsScene._defaultTriggerStay) first++;
    return first;
  }

  private static _skipSilentTriggerStays(events: readonly ITriggerEvent[]): number {
    const objects = Engine._physicalObjectsMap;
    for (let i = 0, count = events.length; i < count; i++) {
      const event = events[i];
      if (event.state !== PhysicsEventState.Stay) return i;
      const collider0 = objects[event.shape0Id];
      const collider1 = objects[event.shape1Id];
      const scripts0 = (collider0._attachedBody ?? collider0).entity._scripts;
      const scripts1 = (collider1._attachedBody ?? collider1).entity._scripts;
      if (
        PhysicsScene._firstTriggerStayScript(scripts0) !== scripts0.length ||
        PhysicsScene._firstTriggerStayScript(scripts1) !== scripts1.length
      ) {
        return i;
      }
    }
    return events.length;
  }

  private static _addDirty<T extends { _dirtyIndex: number }>(list: T[], item: T): void {
    if (item._dirtyIndex === -1) item._dirtyIndex = list.push(item) - 1;
  }

  private static _removeIndexed<K extends string>(list: Record<K, number>[], item: Record<K, number>, key: K): void {
    const index = item[key];
    if (index !== -1) {
      const last = list.pop()!;
      if (last !== item) {
        list[index] = last;
        last[key] = index;
      }
      item[key] = -1;
    }
  }

  private static _collectColliders(
    ids: PhysicsQueryResult<ArrayLike<number>> | undefined,
    out?: Collider[]
  ): Collider[] {
    const result = out ?? [];
    if (ids) {
      const { values, offset, length } = ids;
      const objects = Engine._physicalObjectsMap;
      for (let i = 0; i < length; i++) result[i] = objects[values[offset + i]];
      result.length = length;
    } else {
      result.length = 0;
    }
    return result;
  }

  private static _capsuleHalfHeight(radius: number, height: number): number {
    const halfHeight = (height - 2 * radius) * 0.5;
    return PhysicsUtils.isValidPositiveFloat32(radius) && height >= 0 && Number.isFinite(Math.fround(halfHeight))
      ? halfHeight
      : NaN;
  }

  private static _parseCastArgs(
    distanceOrResult?: number | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ) {
    if (typeof layerMaskOrResult !== "number") {
      outHitResult ??= layerMaskOrResult;
      layerMaskOrResult = Layer.Everything;
    }
    if (typeof distanceOrResult !== "number") {
      outHitResult ??= distanceOrResult;
      distanceOrResult = Number.MAX_VALUE;
    }
    const args = PhysicsScene._parsedCastArgs;
    args.distance = distanceOrResult;
    args.layerMask = layerMaskOrResult;
    args.hitResult = outHitResult;
    return args;
  }

  private static _parseOrientedCastArgs(
    orientationOrDistanceOrResult?: Quaternion | number | HitResult,
    distanceOrLayerMaskOrResult?: number | Layer | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ) {
    let args: typeof PhysicsScene._parsedCastArgs;
    if (orientationOrDistanceOrResult instanceof Quaternion || orientationOrDistanceOrResult === undefined) {
      args = PhysicsScene._parseCastArgs(distanceOrLayerMaskOrResult, layerMaskOrResult, outHitResult);
      args.orientation = orientationOrDistanceOrResult ?? PhysicsScene._identityQuaternion;
    } else {
      args = PhysicsScene._parseCastArgs(
        orientationOrDistanceOrResult,
        distanceOrLayerMaskOrResult,
        layerMaskOrResult as HitResult | undefined
      );
      args.orientation = PhysicsScene._identityQuaternion;
    }
    return args;
  }

  private static _writeHitResult(hits: Readonly<Float64Array>, offset: number, outHitResult: HitResult): void {
    const collider = Engine._physicalObjectsMap[hits[offset]];
    outHitResult.entity = collider.entity;
    outHitResult.collider = collider;
    outHitResult.distance = hits[offset + 1];
    outHitResult.point.set(hits[offset + 2], hits[offset + 3], hits[offset + 4]);
    outHitResult.normal.set(hits[offset + 5], hits[offset + 6], hits[offset + 7]);
  }

  private static _finishCast(hits: PhysicsQueryResult | undefined, outHitResult?: HitResult): boolean {
    if (hits) {
      if (outHitResult) {
        PhysicsScene._writeHitResult(hits.values, hits.offset, outHitResult);
      }
      return true;
    }
    if (outHitResult) PhysicsScene._clearHitResult(outHitResult);
    return false;
  }

  private static _clearHitResult(hitResult: HitResult): void {
    hitResult.entity = null;
    hitResult.collider = null;
    hitResult.distance = 0;
    hitResult.point.set(0, 0, 0);
    hitResult.normal.set(0, 0, 0);
  }

  /**
   * Whether spatial queries and `CharacterController.move()` synchronize pending scene changes.
   * @defaultValue true
   * @remarks When disabled, queries read the last synchronized state and character moves synchronize their own
   * pending changes. Fixed simulation steps and mass-dependent Rigidbody operations still synchronize.
   */
  autoSyncTransforms = true;

  /** @internal */
  _nativePhysicsScene: IPhysicsScene;
  /** @internal */
  _writingBackBody: Rigidbody | null = null;

  private _scene: Scene;
  private _restTime: number = 0;
  private _fixedTimeStep: number = 1 / 60;

  private _bodies: Rigidbody[] = [];
  private _bodyOrderDirty = false;
  private _dirtyBodies: Rigidbody[] = [];
  private _dirtyColliders: Collider[] = [];
  private _pendingBodyUpdates: Rigidbody[] = [];
  private _collision: Collision;

  private _gravity: Vector3 = new Vector3(0, -9.81, 0);
  private _contactEventConsumerCount = 0;

  /**
   * The gravity of physics scene.
   * @remarks Edits retain their components, but only vectors with finite Float32 components are applied.
   */
  get gravity(): Vector3 {
    return this._gravity;
  }

  set gravity(value: Vector3) {
    const gravity = this._gravity;
    if (gravity !== value) {
      gravity.copyFrom(value);
    }
  }

  /**
   * The fixed time step in seconds at which physics are performed.
   * @throws When the value is not finite.
   */
  get fixedTimeStep(): number {
    return this._fixedTimeStep;
  }

  set fixedTimeStep(value: number) {
    if (!Number.isFinite(value)) {
      throw new Error("PhysicsScene fixedTimeStep must be finite.");
    }
    this._fixedTimeStep = Math.max(value, MathUtil.zeroTolerance);
  }

  constructor(scene: Scene) {
    this._scene = scene;

    if (scene.engine._physicsInitialized) {
      this._gravity._onValueChanged = () =>
        PhysicsUtils.isFiniteVectorF32(this._gravity) && this._nativePhysicsScene.setGravity(this._gravity);
      this._nativePhysicsScene = Engine._nativePhysics.createPhysicsScene();
      this._nativePhysicsScene.setContactEventEnabled(false);
    }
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
   * Applies pending Transform and Collider edits for active and enabled components.
   * @remarks Automatic mass properties are recomputed by simulation or mass-dependent operations.
   */
  syncTransforms(): void {
    this._syncColliders();
  }

  /**
   * Tests whether a world-space ray hits a collider.
   */
  raycast(ray: Ray): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param outHitResult - Receives the closest hit.
   */
  raycast(ray: Ray, outHitResult: HitResult): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param distance - Maximum distance in world units.
   */
  raycast(ray: Ray, distance: number): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  raycast(ray: Ray, distance: number, outHitResult: HitResult): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   */
  raycast(ray: Ray, distance: number, layerMask: Layer): boolean;

  /**
   * Tests whether a world-space ray hits a collider.
   * @param distance - Maximum distance in world units.
   * @param layerMask - Collision layers to include.
   * @param outHitResult - Receives the closest hit.
   */
  raycast(ray: Ray, distance: number, layerMask: Layer, outHitResult: HitResult): boolean;

  raycast(
    ray: Ray,
    distanceOrResult?: number | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const parsed = PhysicsScene._parseCastArgs(distanceOrResult, layerMaskOrResult, outHitResult);
    const { distance, layerMask, hitResult } = parsed;
    parsed.hitResult = undefined;

    const normalizedDirection = distance > 0 ? this._syncCastDirection(ray.direction) : null;
    const hits = normalizedDirection
      ? this._nativePhysicsScene.raycast(ray.origin, normalizedDirection, distance, layerMask)
      : undefined;
    return PhysicsScene._finishCast(hits, hitResult);
  }

  /**
   * Writes ray hits in unspecified order and returns whether any hit was found.
   * @param outHitResults - Reusable array with a distinct object per filled slot. Discard references to recycled entries.
   */
  raycastAll(ray: Ray, outHitResults: HitResult[]): boolean;

  /**
   * Writes ray hits in unspecified order and returns whether any hit was found.
   * @param distance - Maximum distance in world units.
   * @param outHitResults - Reusable array with a distinct object per filled slot. Discard references to recycled entries.
   */
  raycastAll(ray: Ray, distance: number, outHitResults: HitResult[]): boolean;

  /**
   * Tests a world-space ray and optionally writes all hits in unspecified order.
   * @param ray - World-space ray. The direction is normalized internally.
   * @param distance - Maximum distance in world units. Defaults to `Number.MAX_VALUE`.
   * @param layerMask - Collision layers to include. Defaults to `Layer.Everything`.
   * @param outHitResults - Reusable output array, resized to the hit count. Omit to test for a hit only.
   * @returns Whether any hit was found.
   * @remarks Reuse the array as-is. This call overwrites existing entries and may recycle entries it trims,
   * including caller-supplied objects. Copy hit values to retain them and discard references to recycled entries.
   * Each result object must occupy only one slot in one output array.
   * Only positive-distance hits are reported. Invalid directions and non-positive distances empty the output.
   */
  raycastAll(ray: Ray, distance?: number, layerMask?: Layer, outHitResults?: HitResult[]): boolean;

  raycastAll(
    ray: Ray,
    distance: number | HitResult[] = Number.MAX_VALUE,
    layerMask: Layer | HitResult[] = Layer.Everything,
    outHitResults?: HitResult[]
  ): boolean {
    if (typeof layerMask !== "number") {
      outHitResults ||= layerMask;
      layerMask = Layer.Everything;
    }
    if (typeof distance !== "number") {
      outHitResults ||= distance;
      distance = Number.MAX_VALUE;
    }
    if (!outHitResults) {
      return this.raycast(ray, distance, layerMask);
    }

    const pool = PhysicsScene._raycastHitPool;
    let hitCount = 0;
    const normalizedDirection = distance > 0 ? this._syncCastDirection(ray.direction) : null;
    if (normalizedDirection) {
      const hits = this._nativePhysicsScene.raycastAll(ray.origin, normalizedDirection, distance, layerMask);
      if (hits) {
        const { values, offset, length } = hits;
        hitCount = length / 8;
        for (let i = 0, src = offset; i < hitCount; i++, src += 8) {
          const hit = (outHitResults[i] ||= pool.pop() ?? new HitResult());
          PhysicsScene._writeHitResult(values, src, hit);
        }
      }
    }
    for (let i = hitCount, n = outHitResults.length; i < n; i++) {
      const hitResult = outHitResults[i];
      if (hitResult) {
        PhysicsScene._clearHitResult(hitResult);
        pool.push(hitResult);
      }
    }
    outHitResults.length = hitCount;
    return hitCount > 0;
  }

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   */
  boxCast(center: Vector3, halfExtents: Vector3, direction: Vector3): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param outHitResult - Receives the closest hit.
   */
  boxCast(center: Vector3, halfExtents: Vector3, direction: Vector3, outHitResult: HitResult): boolean;

  /**
   * Tests whether sweeping a box hits a collider.
   * @param halfExtents - Half the box size along each of its axes, in world units.
   * @param distance - Maximum distance in world units.
   */
  boxCast(center: Vector3, halfExtents: Vector3, direction: Vector3, distance: number): boolean;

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
    outHitResult: HitResult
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
    orientationOrDistanceOrResult?: Quaternion | number | HitResult,
    distanceOrLayerMaskOrResult?: number | Layer | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const parsed = PhysicsScene._parseOrientedCastArgs(
      orientationOrDistanceOrResult,
      distanceOrLayerMaskOrResult,
      layerMaskOrResult,
      outHitResult
    );
    const { orientation, distance, layerMask: mask, hitResult } = parsed;
    parsed.hitResult = undefined;
    parsed.orientation = PhysicsScene._identityQuaternion;

    const normalizedDirection =
      distance > 0 && PhysicsUtils.isValidBoxExtents(halfExtents) ? this._syncCastDirection(direction) : null;
    const hits = normalizedDirection
      ? this._nativePhysicsScene.boxCast(center, orientation, halfExtents, normalizedDirection, distance, mask)
      : undefined;
    return PhysicsScene._finishCast(hits, hitResult);
  }

  /**
   * Tests whether sweeping a sphere hits a collider.
   */
  sphereCast(center: Vector3, radius: number, direction: Vector3): boolean;

  /**
   * Tests whether sweeping a sphere hits a collider.
   * @param outHitResult - Receives the closest hit.
   */
  sphereCast(center: Vector3, radius: number, direction: Vector3, outHitResult: HitResult): boolean;

  /**
   * Tests whether sweeping a sphere hits a collider.
   * @param distance - Maximum distance in world units.
   */
  sphereCast(center: Vector3, radius: number, direction: Vector3, distance: number): boolean;

  /**
   * Tests whether sweeping a sphere hits a collider.
   * @param distance - Maximum distance in world units.
   * @param outHitResult - Receives the closest hit.
   */
  sphereCast(center: Vector3, radius: number, direction: Vector3, distance: number, outHitResult: HitResult): boolean;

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
    const parsed = PhysicsScene._parseCastArgs(distanceOrResult, layerMaskOrResult, outHitResult);
    const { distance, layerMask, hitResult } = parsed;
    parsed.hitResult = undefined;

    const normalizedDirection =
      distance > 0 && PhysicsUtils.isValidPositiveFloat32(radius) ? this._syncCastDirection(direction) : null;
    const hits = normalizedDirection
      ? this._nativePhysicsScene.sphereCast(center, radius, normalizedDirection, distance, layerMask)
      : undefined;
    return PhysicsScene._finishCast(hits, hitResult);
  }

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   */
  capsuleCast(center: Vector3, radius: number, height: number, direction: Vector3): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param outHitResult - Receives the closest hit.
   */
  capsuleCast(center: Vector3, radius: number, height: number, direction: Vector3, outHitResult: HitResult): boolean;

  /**
   * Tests whether sweeping a capsule hits a collider.
   * @param height - Total height in world units, including both caps. Values at or below twice the radius degenerate to a sphere.
   * @param distance - Maximum distance in world units.
   */
  capsuleCast(center: Vector3, radius: number, height: number, direction: Vector3, distance: number): boolean;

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
    outHitResult: HitResult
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
    orientationOrDistanceOrResult?: Quaternion | number | HitResult,
    distanceOrLayerMaskOrResult?: number | Layer | HitResult,
    layerMaskOrResult?: Layer | HitResult,
    outHitResult?: HitResult
  ): boolean {
    const parsed = PhysicsScene._parseOrientedCastArgs(
      orientationOrDistanceOrResult,
      distanceOrLayerMaskOrResult,
      layerMaskOrResult,
      outHitResult
    );
    const { orientation, distance, layerMask: mask, hitResult } = parsed;
    parsed.hitResult = undefined;
    parsed.orientation = PhysicsScene._identityQuaternion;

    const halfCylinderHeight = PhysicsScene._capsuleHalfHeight(radius, height);
    const normalizedDirection =
      distance > 0 && !Number.isNaN(halfCylinderHeight) ? this._syncCastDirection(direction) : null;
    if (!normalizedDirection) return PhysicsScene._finishCast(undefined, hitResult);

    const hits = PhysicsUtils.isValidPositiveFloat32(halfCylinderHeight)
      ? this._nativePhysicsScene.capsuleCast(
          center,
          radius,
          halfCylinderHeight,
          orientation,
          normalizedDirection,
          distance,
          mask
        )
      : this._nativePhysicsScene.sphereCast(center, radius, normalizedDirection, distance, mask);
    return PhysicsScene._finishCast(hits, hitResult);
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
    if (PhysicsUtils.isValidBoxExtents(halfExtents)) {
      this._syncForQuery();
      ids = this._nativePhysicsScene.overlapBoxAll(center, orientation, halfExtents, layerMask);
    }
    return PhysicsScene._collectColliders(ids, colliders);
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
      this._syncForQuery();
      ids = this._nativePhysicsScene.overlapSphereAll(center, radius, layerMask);
    }
    return PhysicsScene._collectColliders(ids, colliders);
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
    const halfCylinderHeight = PhysicsScene._capsuleHalfHeight(radius, height);
    let ids: PhysicsQueryResult<ArrayLike<number>> | undefined;
    if (!Number.isNaN(halfCylinderHeight)) {
      this._syncForQuery();
      ids = PhysicsUtils.isValidPositiveFloat32(halfCylinderHeight)
        ? this._nativePhysicsScene.overlapCapsuleAll(center, radius, halfCylinderHeight, orientation, layerMask)
        : this._nativePhysicsScene.overlapSphereAll(center, radius, layerMask);
    }
    return PhysicsScene._collectColliders(ids, colliders);
  }

  /**
   * Call on every frame to update pose of objects.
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
    for (let i = 0; i < step; i++) {
      if (!scene.isActive) return;
      componentsManager.callScriptOnPhysicsUpdate();
      if (!scene.isActive) return;
      this._syncColliders();
      const pendingBodies = this._pendingBodyUpdates;
      while (pendingBodies.length) {
        const body = pendingBodies.pop()!;
        body._pendingUpdateIndex = -1;
        body._prepareSimulation();
      }
      nativePhysicsScene.update(fixedTimeStep);
      this._writeBackPoses();
      this._dispatchEvents(nativePhysicsScene.updateEvents());
    }
  }

  /**
   * @internal
   * Apply pending component changes to the native scene: Rigidbody poses first, then Collider ownership and poses
   * relative to them.
   */
  _syncColliders(): void {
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

  /** @internal Synchronize pending changes for spatial queries when auto-sync is enabled. */
  _syncForQuery(): void {
    if (this.autoSyncTransforms) this._syncColliders();
  }

  /** @internal Synchronize one standalone Collider without flushing unrelated changes. */
  _syncCollider(collider: Collider): void {
    if (collider._dirtyIndex !== -1) {
      PhysicsScene._removeIndexed(this._dirtyColliders, collider, "_dirtyIndex");
      collider._sync();
    }
  }

  /**
   * @internal
   */
  _removeCollider(collider: Collider): void {
    PhysicsScene._removeIndexed(this._dirtyColliders, collider, "_dirtyIndex");
    collider._detach(this);
  }

  /**
   * @internal
   */
  _markColliderDirty(collider: Collider): void {
    PhysicsScene._addDirty(this._dirtyColliders, collider);
  }

  /**
   * @internal
   */
  _addRigidbody(body: Rigidbody, actor: IDynamicActor): void {
    this._nativePhysicsScene.addActor(actor);
    this._setBodySlot(this._bodies.length, body, actor);
    if (body.entity._children.length > 0) {
      this._bodyOrderDirty = true;
    }
    PhysicsScene._addDirty(this._dirtyBodies, body);
  }

  /**
   * @internal
   */
  _removeRigidbody(body: Rigidbody): void {
    PhysicsScene._removeIndexed(this._dirtyBodies, body, "_dirtyIndex");
    PhysicsScene._removeIndexed(this._pendingBodyUpdates, body, "_pendingUpdateIndex");
    const bodies = this._bodies;
    const last = bodies.pop()!;
    if (last !== body) {
      this._setBodySlot(body._index, last);
      this._checkBodyOrder(last);
    }
    this._nativePhysicsScene._setBodyPoseActor(bodies.length, null);
    body._index = -1;
    this._nativePhysicsScene.removeActor(body._getNativeActor());
  }

  /**
   * @internal
   */
  _markBodyDirty(body: Rigidbody): void {
    PhysicsScene._addDirty(this._dirtyBodies, body);
  }

  /** @internal Apply only the pending pose of a body before setting its kinematic target. */
  _syncBodyPose(body: Rigidbody): void {
    PhysicsScene._removeIndexed(this._dirtyBodies, body, "_dirtyIndex");
    body._syncPose();
  }

  /**
   * @internal
   * Reorder the writeback list when a dirty body now sits below a later-indexed ancestor body.
   */
  _checkBodyOrder(body: Rigidbody): void {
    const bodyIndex = body._index;
    if (this._bodyOrderDirty || bodyIndex === this._bodies.length - 1) return;
    for (let parent = body.entity.parent; parent; parent = parent.parent) {
      const ancestor = parent.getComponent(Rigidbody);
      if (ancestor && ancestor._index !== -1) {
        this._bodyOrderDirty = ancestor._index > bodyIndex;
        return;
      }
    }
  }

  /**
   * @internal
   */
  _queueBodyUpdate(body: Rigidbody): void {
    body._pendingUpdateIndex = this._pendingBodyUpdates.push(body) - 1;
  }

  /** @internal */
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
    const native = this._nativePhysicsScene;
    if (!native) return;
    native.gc();
    const bodies = this._bodies;
    for (let i = 0, n = bodies.length; i < n; i++) {
      native._setBodyPoseActor(i, bodies[i]._getNativeActor());
    }
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._gravity._onValueChanged = null;
    this._nativePhysicsScene?.destroy();
    this._nativePhysicsScene = null!;
  }

  private _writeBackPoses(): void {
    this._bodyOrderDirty && this._sortBodies();
    const bodies = this._bodies;
    const count = bodies.length;
    let first = 0;
    while (first < count && bodies[first].isKinematic && bodies[first]._poseSynced) first++;
    if (first === count) return;

    const position = PhysicsScene._tempPosition;
    const rotation = PhysicsScene._tempRotation;
    const { offset, values } = this._nativePhysicsScene._readBodyPoses(first);
    for (let i = first; i < count; i++) {
      const body = bodies[i];
      const bodyOffset = offset + i * 8;
      const sleeping = values[bodyOffset + 7] !== 0;
      if (body._poseSynced && (sleeping || body.isKinematic)) continue;
      position.copyFromArray(values, bodyOffset);
      rotation.copyFromArray(values, bodyOffset + 3);
      this._writingBackBody = body;
      body._writeBack(position, rotation, sleeping);
      this._writingBackBody = null;
    }
  }

  private _setBodySlot(index: number, body: Rigidbody, actor = body._getNativeActor()): void {
    this._bodies[index] = body;
    body._index = index;
    this._nativePhysicsScene._setBodyPoseActor(index, actor);
  }

  private _sortBodies(): void {
    this._bodyOrderDirty = false;
    const bodies = this._bodies;
    const length = bodies.length;
    // Publish ancestors first so each body's world pose is converted against its parent's simulated pose.
    for (let i = 0, n = length - 1; i < n; i++) {
      let body = bodies[i];
      for (let parent = body.entity.parent; parent; parent = parent.parent) {
        const ancestor = parent.getComponent(Rigidbody);
        if (ancestor) {
          const index = ancestor._index;
          if (index === -1) continue;
          if (index < i) break;
          this._setBodySlot(index, body);
          this._setBodySlot(i, ancestor);
          body = ancestor;
        }
      }
    }
  }

  private _dispatchEvents(events: IPhysicsEvents): void {
    const { contactEvents, contactEventCount, triggerEvents } = events;
    const triggerCount = triggerEvents.length;
    const firstTrigger = PhysicsScene._skipSilentTriggerStays(triggerEvents);
    if (firstTrigger === triggerCount && !contactEventCount) return;

    // A callback can change the owner of a collider in a later event of this step.
    const receivers = PhysicsScene._dispatchReceivers.pop() ?? [];
    let offset = 0;
    for (let i = firstTrigger; i < triggerCount; i++, offset += 4) {
      PhysicsScene._snapshotReceivers(triggerEvents[i], receivers, offset);
    }
    for (let i = 0; i < contactEventCount; i++, offset += 4) {
      PhysicsScene._snapshotReceivers(contactEvents[i], receivers, offset);
    }

    offset = 0;
    for (let i = firstTrigger; i < triggerCount; i++, offset += 4) {
      this._dispatchPair(triggerEvents[i].state, receivers, offset);
    }
    if (contactEventCount > 0) {
      const collision = (this._collision ||= new Collision());
      for (let i = 0; i < contactEventCount; i++, offset += 4) {
        const event = contactEvents[i];
        collision._nativeCollision = event;
        this._dispatchPair(event.state, receivers, offset, collision);
      }
      collision._nativeCollision = collision.collider = collision.selfCollider = null!;
    }
    PhysicsScene._dispatchReceivers.push(receivers);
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
    if (receiver.destroyed) return;
    const entity = receiver.entity;
    const scripts = entity._scripts;
    const count = scripts.length;
    const elements = scripts._elements;
    const first = !collision && state === PhysicsEventState.Stay ? PhysicsScene._firstTriggerStayScript(scripts) : 0;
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

  private _syncCastDirection(direction: Vector3): Vector3 | null {
    const out = PhysicsScene._tempDirection;
    if (!Vector3.normalize(direction, out)) return null;
    this._syncForQuery();
    return out;
  }
}
