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
 * Transform edits before testing colliders.
 * Casts normalize world-space directions internally and only report hits at positive distances.
 * An invalid direction or a non-positive distance is a miss. Single-hit casts clear a supplied {@link HitResult}
 * on a miss.
 */
export class PhysicsScene {
  private static readonly _identityQuaternion = new Quaternion(0, 0, 0, 1);
  private static readonly _defaultTriggerStay = Script.prototype.onTriggerStay;
  private static readonly _tempDirection = new Vector3();
  private static readonly _raycastHitPool: HitResult[] = [];
  private static readonly _raycastSeenHits = new Set<HitResult>();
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

  private static _oldTriggerReceiver(
    current: Rigidbody | Collider,
    previous: unknown
  ): Rigidbody | Collider | undefined {
    const old = previous as Rigidbody | Collider | undefined;
    return old && old !== current && old.entity !== current.entity ? old : undefined;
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
      const current0 = collider0._attachedBody ?? collider0;
      const current1 = collider1._attachedBody ?? collider1;
      const scripts0 = current0.entity._scripts;
      const scripts1 = current1.entity._scripts;
      if (
        PhysicsScene._oldTriggerReceiver(current0, event._previousReceiver0) ||
        PhysicsScene._oldTriggerReceiver(current1, event._previousReceiver1) ||
        PhysicsScene._firstTriggerStayScript(scripts0) !== scripts0.length ||
        PhysicsScene._firstTriggerStayScript(scripts1) !== scripts1.length
      ) {
        return i;
      }
      if (event._previousReceiver0 !== current0) event._previousReceiver0 = current0;
      if (event._previousReceiver1 !== current1) event._previousReceiver1 = current1;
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
    distanceOrResult?: number | HitResult,
    layerMask?: Layer,
    outHitResult?: HitResult
  ) {
    let orientation = PhysicsScene._identityQuaternion;
    if (layerMask !== undefined || orientationOrDistanceOrResult instanceof Quaternion) {
      orientation = (orientationOrDistanceOrResult as Quaternion) ?? orientation;
      orientationOrDistanceOrResult = distanceOrResult;
      distanceOrResult = layerMask;
    }
    const args = PhysicsScene._parseCastArgs(orientationOrDistanceOrResult, distanceOrResult, outHitResult);
    args.orientation = orientation;
    return args;
  }

  private static _writeHitResult(
    hits: Readonly<Float64Array>,
    offset: number,
    collider: Collider,
    outHitResult: HitResult
  ): void {
    // Read all scalars before writing output vectors; listeners can run another query or grow WASM memory.
    const distance = hits[offset];
    const px = hits[offset + 1];
    const py = hits[offset + 2];
    const pz = hits[offset + 3];
    const nx = hits[offset + 4];
    const ny = hits[offset + 5];
    const nz = hits[offset + 6];
    outHitResult.entity = collider.entity;
    outHitResult.collider = collider;
    outHitResult.distance = distance;
    outHitResult.point.set(px, py, pz);
    outHitResult.normal.set(nx, ny, nz);
  }

  private static _finishCast(hits: PhysicsQueryResult | undefined, outHitResult?: HitResult): boolean {
    if (hits) {
      if (outHitResult) {
        const { values, offset } = hits;
        PhysicsScene._writeHitResult(values, offset + 1, Engine._physicalObjectsMap[values[offset]], outHitResult);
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

  /** @internal */
  _nativePhysicsScene: IPhysicsScene;
  /** @internal */
  _writingBackBody: Rigidbody | null = null;
  /** @internal Identifies the native pose snapshot currently being published. */
  _writeBackVersion = 0;

  private _scene: Scene;
  private _restTime: number = 0;
  private _fixedTimeStep: number = 1 / 60;

  private _bodies: Rigidbody[] = [];
  private _bodyOrderDirty = false;
  private _dirtyBodies: Rigidbody[] = [];
  private _dirtyColliders: Collider[] = [];
  private _pendingBodyUpdates: Rigidbody[] = [];
  private _postWriteBack?: (() => void)[];
  private _collision: Collision;

  private _gravity: Vector3 = new Vector3(0, -9.81, 0);
  private _contactEventConsumerCount = 0;
  private _raycastSnapshots?: { values: Float64Array; colliders: (Collider | undefined)[] }[];

  /**
   * The gravity of physics scene.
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
   */
  get fixedTimeStep(): number {
    return this._fixedTimeStep;
  }

  set fixedTimeStep(value: number) {
    this._fixedTimeStep = Math.max(value, MathUtil.zeroTolerance);
  }

  constructor(scene: Scene) {
    this._scene = scene;

    if (scene.engine._physicsInitialized) {
      this._gravity._onValueChanged = () => this._nativePhysicsScene.setGravity(this._gravity);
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
   * @param outHitResults - Reusable array, resized to the hit count. Discard references to recycled entries.
   */
  raycastAll(ray: Ray, outHitResults: HitResult[]): boolean;

  /**
   * Writes ray hits in unspecified order and returns whether any hit was found.
   * @param distance - Maximum distance in world units.
   * @param outHitResults - Reusable array, resized to the hit count. Discard references to recycled entries.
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
   * Keep result objects in a single output array. Duplicate entries show the last hit written to the shared object.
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
        const { values: heap, offset, length } = hits;
        const objects = Engine._physicalObjectsMap;
        hitCount = length / 9;
        if (hitCount === 1) {
          const hit = (outHitResults[0] ||= pool.pop() ?? new HitResult());
          PhysicsScene._writeHitResult(heap, offset + 1, objects[heap[offset]], hit);
        } else {
          // Writing an output vector can run another query, grow WASM memory, or destroy a collider.
          const snapshots = (this._raycastSnapshots ??= []);
          const size = hitCount * 7;
          const snapshot = snapshots.pop() ?? { values: new Float64Array(size), colliders: [] };
          if (snapshot.values.length < size) {
            snapshot.values = new Float64Array(Math.max(size, snapshot.values.length * 2));
          }
          const { values, colliders } = snapshot;
          for (let i = 0, src = offset, dst = 0; i < hitCount; i++, src += 9, dst += 7) {
            colliders[i] = objects[heap[src]];
            values[dst] = heap[src + 1];
            values[dst + 1] = heap[src + 2];
            values[dst + 2] = heap[src + 3];
            values[dst + 3] = heap[src + 4];
            values[dst + 4] = heap[src + 5];
            values[dst + 5] = heap[src + 6];
            values[dst + 6] = heap[src + 7];
          }
          for (let i = 0, dst = 0; i < hitCount; i++, dst += 7) {
            const hit = (outHitResults[i] ||= pool.pop() ?? new HitResult());
            const collider = colliders[i]!;
            colliders[i] = undefined;
            PhysicsScene._writeHitResult(values, dst, collider, hit);
          }
          snapshots.push(snapshot);
        }
      }
    }
    const length = outHitResults.length;
    if (hitCount < length) {
      // Caller entries can alias retained hits or each other. Recycle only unreferenced objects once.
      const seenHits = PhysicsScene._raycastSeenHits;
      let recycleEnd = hitCount;
      for (let i = 0; i < hitCount; i++) {
        seenHits.add(outHitResults[i]);
      }
      for (let i = hitCount; i < length; i++) {
        const hitResult = outHitResults[i];
        if (hitResult && !seenHits.has(hitResult)) {
          seenHits.add(hitResult);
          outHitResults[recycleEnd++] = hitResult;
        }
      }
      seenHits.clear();
      for (let i = hitCount; i < recycleEnd; i++) {
        const hitResult = outHitResults[i];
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
    distanceOrResult?: number | HitResult,
    layerMask?: Layer,
    outHitResult?: HitResult
  ): boolean {
    const parsed = PhysicsScene._parseOrientedCastArgs(
      orientationOrDistanceOrResult,
      distanceOrResult,
      layerMask,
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
    distanceOrResult?: number | HitResult,
    layerMask?: Layer,
    outHitResult?: HitResult
  ): boolean {
    const parsed = PhysicsScene._parseOrientedCastArgs(
      orientationOrDistanceOrResult,
      distanceOrResult,
      layerMask,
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
      this._syncColliders();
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
      this._syncColliders();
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
      this._syncColliders();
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
      try {
        this._writeBackPoses();
      } finally {
        this._flushPostWriteBack();
      }
      this._dispatchEvents(nativePhysicsScene.updateEvents());
    }
  }

  /** @internal Queue work that needs the final poses of multiple bodies in this step. */
  _deferPostWriteBack(callback: () => void): void {
    (this._postWriteBack ??= []).push(callback);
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

  /**
   * @internal
   */
  _removeCollider(collider: Collider): void {
    PhysicsScene._removeIndexed(this._dirtyColliders, collider, "_dirtyIndex");
    collider._detach(this);
    this._nativePhysicsScene?.removeCollider(collider._id);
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
    PhysicsScene._raycastHitPool.length = PhysicsScene._dispatchReceivers.length = 0;
    this._raycastSnapshots = undefined;
    this._nativePhysicsScene?.gc();
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._gravity._onValueChanged = null;
    PhysicsScene._raycastHitPool.length = PhysicsScene._dispatchReceivers.length = 0;
    this._raycastSnapshots = undefined;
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

    const writeBackVersion = ++this._writeBackVersion;
    const position = PhysicsScene._tempPosition;
    const rotation = PhysicsScene._tempRotation;
    const poses = this._nativePhysicsScene._readBodyPoses(first);
    const offset = poses.offset;
    let values = poses.values;
    for (let i = first; i < count; i++) {
      const body = bodies[i];
      // A previous setter may have queued a teleport or already submitted it through a query.
      if (body._dirtyIndex !== -1) {
        body._syncPose();
        values = poses.values;
      }
      if (body._skipWriteBackVersion === writeBackVersion) continue;
      const bodyOffset = offset + i * 8;
      const sleeping = values[bodyOffset + 7] !== 0;
      if (body._poseSynced && (sleeping || body.isKinematic)) continue;
      position.copyFromArray(values, bodyOffset);
      rotation.copyFromArray(values, bodyOffset + 3);
      this._writingBackBody = body;
      try {
        body._writeBack(position, rotation, sleeping);
      } finally {
        this._writingBackBody = null;
      }
      // A custom Transform setter can grow WASM memory and detach the pose view.
      if (values.length === 0) values = poses.values;
    }
  }

  private _flushPostWriteBack(): void {
    const callbacks = this._postWriteBack;
    if (!callbacks?.length) return;
    let failure: { error: unknown } | undefined;
    while (callbacks.length) {
      const callback = callbacks.pop()!;
      try {
        callback();
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure) throw failure.error;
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
    const firstTrigger = contactEventCount ? 0 : PhysicsScene._skipSilentTriggerStays(triggerEvents);
    if (!contactEventCount && firstTrigger === triggerCount) return;

    const triggerOffset = contactEventCount * 4;
    // Once user callbacks can run, later events need their original colliders and receivers.
    const receivers = PhysicsScene._dispatchReceivers.pop() ?? [];
    for (let i = 0; i < contactEventCount; i++) {
      PhysicsScene._snapshotReceivers(contactEvents[i], receivers, i * 4);
    }
    for (let i = firstTrigger; i < triggerCount; i++) {
      const event = triggerEvents[i];
      const base = triggerOffset + (i - firstTrigger) * 6;
      PhysicsScene._snapshotReceivers(event, receivers, base);
      // Unregistering during a callback can retire a later pair in this batch.
      const current0 = receivers[base + 1];
      const current1 = receivers[base + 3];
      receivers[base + 4] = PhysicsScene._oldTriggerReceiver(current0, event._previousReceiver0) ?? current0;
      receivers[base + 5] = PhysicsScene._oldTriggerReceiver(current1, event._previousReceiver1) ?? current1;
      // Exit records are already pooled. Release their receivers before any user callback can throw.
      if (event.state === PhysicsEventState.Exit) event._previousReceiver0 = event._previousReceiver1 = undefined;
    }

    if (contactEventCount > 0) {
      const collision = (this._collision ||= new Collision());
      try {
        for (let i = 0; i < contactEventCount; i++) {
          const event = contactEvents[i];
          const base = i * 4;
          const collider0 = <Collider>receivers[base];
          const receiver0 = receivers[base + 1];
          const collider1 = <Collider>receivers[base + 2];
          const receiver1 = receivers[base + 3];
          collision._nativeCollision = event;
          const state = event.state;
          this._dispatchScripts(state, receiver0, collider0, collider1, collision);
          this._dispatchScripts(state, receiver1, collider1, collider0, collision);
        }
      } finally {
        collision._nativeCollision = null!;
        collision.collider = null!;
        collision.selfCollider = null!;
      }
    }

    for (let i = firstTrigger; i < triggerCount; i++) {
      const event = triggerEvents[i];
      const base = triggerOffset + (i - firstTrigger) * 6;
      const collider0 = <Collider>receivers[base];
      const current0 = receivers[base + 1];
      const collider1 = <Collider>receivers[base + 2];
      const current1 = receivers[base + 3];
      const state = event.state;
      // Commit only when dispatch reaches this pair. A callback may have retired it or thrown earlier.
      if (state !== PhysicsEventState.Exit && event._previousReceiver0 !== null) {
        event._previousReceiver0 = current0;
        event._previousReceiver1 = current1;
      }
      this._dispatchTrigger(state, current0, receivers[base + 4], collider0, collider1);
      this._dispatchTrigger(state, current1, receivers[base + 5], collider1, collider0);
    }

    const totalSlots = triggerOffset + (triggerCount - firstTrigger) * 6;
    for (let i = 0; i < totalSlots; i++) {
      receivers[i] = null!;
    }
    PhysicsScene._dispatchReceivers.push(receivers);
  }

  private _dispatchTrigger(
    state: PhysicsEventState,
    current: Rigidbody | Collider,
    previous: Rigidbody | Collider,
    self: Collider,
    other: Collider
  ): void {
    if (state === PhysicsEventState.Stay && previous !== current) {
      this._dispatchScripts(PhysicsEventState.Exit, previous, self, other);
      this._dispatchScripts(PhysicsEventState.Enter, current, self, other);
    } else {
      const receiver = state === PhysicsEventState.Exit ? previous : current;
      this._dispatchScripts(state, receiver, self, other);
    }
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
    try {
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
    } finally {
      scripts._endLoop(PhysicsScene._scriptIndexSetter);
    }
  }

  private _syncCastDirection(direction: Vector3): Vector3 | null {
    const out = PhysicsScene._tempDirection;
    if (!Vector3.normalize(direction, out)) return null;
    this._syncColliders();
    return out;
  }
}
