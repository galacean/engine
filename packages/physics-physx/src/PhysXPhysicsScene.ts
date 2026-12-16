import type { PhysXApi, PxSceneHandle } from "./PhysXApi";
import type { PhysXDynamicActor } from "./PhysXDynamicActor";
import { Vector3, Quaternion } from "@galacean/engine";
import {
  CharacterControllerOptions,
  IContactEvent,
  IContactPoint,
  IDynamicActor,
  IHingeJoint,
  IJoint,
  IPhysicsEvents,
  IPhysicsScene,
  ISpringJoint,
  ITriggerEvent,
  PhysicsBodyPoses,
  PhysicsEventState,
  PhysicsQueryResult
} from "@galacean/engine-design";
import { PhysXActor } from "./PhysXActor";
import { PhysXCharacterController } from "./PhysXCharacterController";
import { PhysXHingeJoint } from "./joint/PhysXHingeJoint";
import { PhysXJoint } from "./joint/PhysXJoint";
import { PhysXSpringJoint } from "./joint/PhysXSpringJoint";

/**
 * Simulates actors and runs scene queries through PhysX.
 */
export class PhysXPhysicsScene implements IPhysicsScene {
  private readonly _physX: PhysXApi;
  private readonly _pxScene: PxSceneHandle;
  private readonly _bodyPoses: PhysicsBodyPoses;
  private readonly _castResult: QueryBuffer<Float64Array>;
  private readonly _shapeIdResult: QueryBuffer<Uint32Array>;
  private _activeTriggers: TriggerEvent[] = [];
  private readonly _physicsEvents = {
    contactEvents: [] as ContactEvent[],
    contactEventCount: 0,
    triggerEvents: [] as TriggerEvent[]
  };

  private _triggerEventPool: TriggerEvent[] = [];
  // Both endpoints count live events. Only the smaller collider ID stores the pair.
  private _triggerPairs: Record<number, TriggerPairs> = Object.create(null);

  constructor(physX: PhysXApi) {
    this._physX = physX;
    // Resolve HEAP* views through getters so WASM memory growth never leaves stale detached views.
    this._castResult = {
      get values(): Float64Array {
        return physX.HEAPF64;
      },
      offset: 0,
      length: 0
    };
    this._shapeIdResult = {
      get values(): Uint32Array {
        return physX.HEAPU32;
      },
      offset: 0,
      length: 0
    };
    this._bodyPoses = {
      get values(): Float32Array {
        return physX.HEAPF32;
      },
      offset: 0
    };

    const handle = physX._pxSceneCreate();
    if (!handle) throw new Error("Failed to create the PhysX scene.");
    this._pxScene = handle;
  }

  setGravity(value: Vector3): void {
    this._physX._pxSceneSetGravity(this._pxScene, value.x, value.y, value.z);
  }

  addActor(actor: PhysXActor): void {
    actor._scene = this;
    this._physX._pxSceneAddActor(this._pxScene, actor._pxActor);
  }

  removeActor(actor: PhysXActor): void {
    actor._scene = null;
    this._physX._pxSceneRemoveActor(this._pxScene, actor._pxActor);
    if (this._activeTriggers.length) {
      const ids = this._readQuery(
        this._physX._pxSceneGetActorShapeIDs(this._pxScene, actor._pxActor),
        this._shapeIdResult
      );
      if (ids) {
        const { values, offset, length } = ids;
        for (let i = offset, end = offset + length; i < end; i++) this._clearShapeTriggers(values[i]);
      }
    }
  }

  createCharacterController(options: CharacterControllerOptions): PhysXCharacterController | null {
    return PhysXCharacterController._create(this, this._physX, this._pxScene, options);
  }

  createFixedJoint(actor: PhysXActor, connectedActor: PhysXActor | null): IJoint {
    return new PhysXJoint(this._physX, this._physX._pxCreateFixedJoint(actor._pxActor, connectedActor?._pxActor ?? 0));
  }

  createHingeJoint(actor: PhysXActor, connectedActor: PhysXActor | null): IHingeJoint {
    return new PhysXHingeJoint(this._physX, actor, connectedActor);
  }

  createSpringJoint(actor: PhysXActor, connectedActor: PhysXActor | null): ISpringJoint {
    return new PhysXSpringJoint(this._physX, actor, connectedActor);
  }

  update(elapsedTime: number): IPhysicsEvents {
    const physicsEvents = this._physicsEvents;
    physicsEvents.contactEventCount = 0;
    const header = this._physX._pxSceneStep(this._pxScene, elapsedTime);
    if (header) this._readEvents(header);
    const triggerEvents = physicsEvents.triggerEvents;
    const active = this._activeTriggers;
    let count = 0;
    for (let i = 0; i < active.length; ) {
      const event = active[i];
      triggerEvents[count++] = event;
      const state = event._pendingState;
      event.state = state;
      if (state === PhysicsEventState.Exit) {
        // Only _readEvents borrows from the pool, so this exit stays valid until the next step.
        this._retireTrigger(event, i);
      } else {
        event._pendingState = PhysicsEventState.Stay;
        i++;
      }
    }
    triggerEvents.length = count;
    return physicsEvents;
  }

  setContactEventEnabled(enabled: boolean): void {
    this._physX._pxSceneSetContactEventEnabled(this._pxScene, enabled ? 1 : 0);
  }

  getColliderLayerCollision(layer1: number, layer2: number): boolean {
    return this._physX._pxSceneGetGroupCollisionFlag(this._pxScene, layer1, layer2) !== 0;
  }

  setColliderLayerCollision(layer1: number, layer2: number, isCollide: boolean): void {
    this._physX._pxSceneSetGroupCollisionFlag(this._pxScene, layer1, layer2, isCollide ? 1 : 0);
  }

  raycast(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._raycast(origin, direction, distance, layerMask, 0);
  }

  raycastAll(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._raycast(origin, direction, distance, layerMask, 1);
  }

  boxCast(
    center: Vector3,
    orientation: Quaternion,
    halfExtents: Vector3,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._physX._pxSceneBoxCast(
        this._pxScene,
        center.x,
        center.y,
        center.z,
        orientation.x,
        orientation.y,
        orientation.z,
        orientation.w,
        halfExtents.x,
        halfExtents.y,
        halfExtents.z,
        direction.x,
        direction.y,
        direction.z,
        distance,
        layerMask
      ),
      this._castResult
    );
  }

  sphereCast(
    center: Vector3,
    radius: number,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._physX._pxSceneSphereCast(
        this._pxScene,
        center.x,
        center.y,
        center.z,
        radius,
        direction.x,
        direction.y,
        direction.z,
        distance,
        layerMask
      ),
      this._castResult
    );
  }

  capsuleCast(
    center: Vector3,
    radius: number,
    halfHeight: number,
    orientation: Quaternion,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._physX._pxSceneCapsuleCast(
        this._pxScene,
        center.x,
        center.y,
        center.z,
        orientation.x,
        orientation.y,
        orientation.z,
        orientation.w,
        radius,
        halfHeight,
        direction.x,
        direction.y,
        direction.z,
        distance,
        layerMask
      ),
      this._castResult
    );
  }

  overlapBoxAll(
    center: Vector3,
    orientation: Quaternion,
    halfExtents: Vector3,
    layerMask: number
  ): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(
      this._physX._pxSceneOverlapBox(
        this._pxScene,
        center.x,
        center.y,
        center.z,
        orientation.x,
        orientation.y,
        orientation.z,
        orientation.w,
        halfExtents.x,
        halfExtents.y,
        halfExtents.z,
        layerMask
      ),
      this._shapeIdResult
    );
  }

  overlapSphereAll(center: Vector3, radius: number, layerMask: number): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(
      this._physX._pxSceneOverlapSphere(this._pxScene, center.x, center.y, center.z, radius, layerMask),
      this._shapeIdResult
    );
  }

  overlapCapsuleAll(
    center: Vector3,
    radius: number,
    halfHeight: number,
    orientation: Quaternion,
    layerMask: number
  ): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(
      this._physX._pxSceneOverlapCapsule(
        this._pxScene,
        center.x,
        center.y,
        center.z,
        orientation.x,
        orientation.y,
        orientation.z,
        orientation.w,
        radius,
        halfHeight,
        layerMask
      ),
      this._shapeIdResult
    );
  }

  gc(): void {
    this._triggerEventPool.length = 0;
    const events = this._physicsEvents;
    events.contactEvents.length = events.triggerEvents.length = events.contactEventCount = 0;
    this._physX._pxSceneGc(this._pxScene);
  }

  destroy(): void {
    this._physX._pxSceneDestroy(this._pxScene);
  }

  setBodyPoseSlot(index: number, actor: IDynamicActor | null): void {
    this._physX._pxSceneSetBody(this._pxScene, index, (actor as PhysXDynamicActor | null)?._pxActor ?? 0);
  }

  readBodyPoses(first: number): Readonly<PhysicsBodyPoses> {
    const poses = this._bodyPoses;
    poses.offset = this._physX._pxSceneReadBodies(this._pxScene, first) >>> 2;
    return poses;
  }

  /**
   * @internal
   */
  _clearShapeTriggers(id: number): void {
    // Detaching from an actor ends its overlaps without an exit callback.
    if (!this._triggerPairs[id]) return;
    const active = this._activeTriggers;
    for (let i = active.length - 1; i >= 0; i--) {
      const event = active[i];
      if (event.shape0Id === id || event.shape1Id === id) this._retireTrigger(event, i);
    }
  }

  /**
   * @internal
   */
  _markShapeTriggersExiting(id: number): void {
    // A same-actor replacement exits unless PhysX rediscovers the overlap next step.
    if (!this._triggerPairs[id]) return;
    const active = this._activeTriggers;
    for (let i = 0, n = active.length; i < n; i++) {
      const event = active[i];
      if (event.shape0Id === id || event.shape1Id === id) event._pendingState = PhysicsEventState.Exit;
    }
  }

  private _raycast(
    origin: Vector3,
    direction: Vector3,
    distance: number,
    layerMask: number,
    all: 0 | 1
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._physX._pxSceneRaycast(
        this._pxScene,
        origin.x,
        origin.y,
        origin.z,
        direction.x,
        direction.y,
        direction.z,
        distance,
        layerMask,
        all
      ),
      this._castResult
    );
  }

  private _readQuery<T extends Float64Array | Uint32Array>(
    header: number,
    result: QueryBuffer<T>
  ): PhysicsQueryResult<T> | undefined {
    if (!header) return;
    const heap: Uint32Array = this._physX.HEAPU32;
    const index = header >>> 2;
    result.offset = heap[index];
    result.length = heap[index + 1];
    return result;
  }

  private _readEvents(header: number): void {
    const heap: Uint32Array = this._physX.HEAPU32;
    const index = header >>> 2;
    const eventStart = heap[index];
    const eventEnd = eventStart + heap[index + 1];
    const contactFloatBase = heap[index + 2];
    // Each event occupies five Uint32s: type, two shape IDs, contact count and relative Float32 offset.
    for (let i = eventStart; i < eventEnd; i += 5) {
      const type = heap[i];
      const first = heap[i + 1];
      const second = heap[i + 2];
      if (type < SceneEventType.TriggerBegin) {
        this._bufferContactEvent(first, second, heap[i + 3], contactFloatBase + heap[i + 4], type);
      } else if (type === SceneEventType.TriggerBegin) {
        this._beginTrigger(first, second);
      } else if (type === SceneEventType.TriggerEnd) {
        // PhysX can rediscover this pair later in the same step.
        this._triggerPairs[Math.min(first, second)][Math.max(first, second)]!._pendingState = PhysicsEventState.Exit;
      }
    }
  }

  private _beginTrigger(first: number, second: number): void {
    const small = Math.min(first, second);
    const big = Math.max(first, second);
    const pairs = (this._triggerPairs[small] ||= { activeCount: 0 });
    const existing = pairs[big];
    if (existing) {
      // Treat a rediscovered pair as a continuous overlap.
      existing._pendingState = PhysicsEventState.Stay;
      return;
    }
    const event = this._triggerEventPool.pop() ?? new TriggerEvent();
    event.shape0Id = small;
    event.shape1Id = big;
    event._pendingState = PhysicsEventState.Enter;
    pairs[big] = event;
    pairs.activeCount++;
    (this._triggerPairs[big] ||= { activeCount: 0 }).activeCount++;
    this._activeTriggers.push(event);
  }

  private _retireTrigger(event: TriggerEvent, index: number): void {
    const activeTriggers = this._activeTriggers;
    const last = activeTriggers.pop()!;
    if (last !== event) activeTriggers[index] = last;
    this._triggerEventPool.push(event);
    const { shape0Id, shape1Id } = event;
    const pairs = this._triggerPairs[shape0Id];
    delete pairs[shape1Id];
    if (--pairs.activeCount === 0) delete this._triggerPairs[shape0Id];
    if (--this._triggerPairs[shape1Id].activeCount === 0) delete this._triggerPairs[shape1Id];
  }

  private _bufferContactEvent(
    shape0ID: number,
    shape1ID: number,
    count: number,
    offset: number,
    state: PhysicsEventState
  ): void {
    const events = this._physicsEvents;
    const index = events.contactEventCount++;
    const event = (events.contactEvents[index] ||= new ContactEvent(this._physX));
    event.shape0Id = shape0ID;
    event.shape1Id = shape1ID;
    event.state = state;
    event.contactCount = count;
    event._floatOffset = offset;
  }
}

class TriggerEvent implements ITriggerEvent {
  shape0Id: number;
  shape1Id: number;
  state: PhysicsEventState;
  _pendingState: PhysicsEventState;
}

class ContactEvent implements IContactEvent {
  state: PhysicsEventState;
  shape0Id: number;
  shape1Id: number;
  contactCount = 0;
  _floatOffset = 0;

  constructor(private readonly _physX: PhysXApi) {}

  getContact(index: number, out: IContactPoint): void {
    const data: Float32Array = this._physX.HEAPF32;
    const offset = this._floatOffset + index * 10;
    out.position.set(data[offset], data[offset + 1], data[offset + 2]);
    out.normal.set(data[offset + 3], data[offset + 4], data[offset + 5]);
    out.impulse.set(data[offset + 6], data[offset + 7], data[offset + 8]);
    out.separation = data[offset + 9];
  }
}

type QueryBuffer<T extends Float64Array | Uint32Array> = PhysicsQueryResult<T> & { offset: number; length: number };

// PxSceneEvents uses the PhysicsEventState values (0–2) for contacts, followed by the trigger tags.
const enum SceneEventType {
  TriggerBegin = 3,
  TriggerEnd
}

interface TriggerPairs {
  activeCount: number;
  [otherShapeId: number]: TriggerEvent | undefined;
}
