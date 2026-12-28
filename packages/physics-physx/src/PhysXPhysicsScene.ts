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
  PhysicsBodyPoses,
  PhysicsEventState,
  PhysicsQueryResult
} from "@galacean/engine-design";
import { PhysXActor } from "./PhysXActor";
import { PhysXCharacterController } from "./PhysXCharacterController";
import { TriggerEvent, TriggerPairIndex } from "./TriggerPairIndex";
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
  private readonly _triggerPairs = new TriggerPairIndex();
  private readonly _triggerEventPool: TriggerEvent[] = [];
  private readonly _physicsEvents = {
    contactEvents: [] as ContactEvent[],
    contactEventCount: 0,
    triggerEvents: [] as TriggerEvent[],
    brokenJointIds: [] as number[]
  };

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
    if (this._triggerPairs._activePairs.length) {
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
    physicsEvents.brokenJointIds.length = 0;
    const header = this._physX._pxSceneStep(this._pxScene, elapsedTime);
    if (header) this._readEvents(header);
    const triggerEvents = physicsEvents.triggerEvents;
    const active = this._triggerPairs._activePairs;
    let count = 0;
    for (let i = 0; i < active.length; ) {
      const event = active[i];
      triggerEvents[count++] = event;
      const state = event._pendingState;
      event.state = state;
      if (state === PhysicsEventState.Exit) {
        // Only _readEvents borrows from the pool, so this exit stays valid until the next step.
        this._triggerEventPool.push(this._triggerPairs._removeAt(i));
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

  setColliderLayerCollision(layer1: number, layer2: number, enabled: boolean): void {
    this._physX._pxSceneSetGroupCollisionFlag(this._pxScene, layer1, layer2, enabled ? 1 : 0);
  }

  raycast(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._raycast(origin, direction, distance, layerMask, 0);
  }

  raycastAll(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._raycast(origin, direction, distance, layerMask, 1);
  }

  boxCast(
    center: Vector3,
    halfExtents: Vector3,
    orientation: Quaternion,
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
    halfExtents: Vector3,
    orientation: Quaternion,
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
    this._triggerPairs._gc();
    this._triggerEventPool.length = 0;
    const events = this._physicsEvents;
    events.contactEvents.length = events.triggerEvents.length = events.contactEventCount = 0;
    events.brokenJointIds.length = 0;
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
    let remaining = this._triggerPairs._getPairCount(id);
    if (!remaining) return;
    const active = this._triggerPairs._activePairs;
    for (let i = active.length - 1; i >= 0; i--) {
      const event = active[i];
      if (event.shape0Id !== id && event.shape1Id !== id) continue;
      this._triggerEventPool.push(this._triggerPairs._removeAt(i));
      if (--remaining === 0) break;
    }
  }

  /**
   * @internal
   */
  _markShapeTriggersExiting(id: number): void {
    // A same-actor replacement exits unless PhysX rediscovers the overlap next step.
    let remaining = this._triggerPairs._getPairCount(id);
    if (!remaining) return;
    const active = this._triggerPairs._activePairs;
    for (let i = 0, n = active.length; i < n; i++) {
      const event = active[i];
      if (event.shape0Id !== id && event.shape1Id !== id) continue;
      event._pendingState = PhysicsEventState.Exit;
      if (--remaining === 0) break;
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
    // Each five-word record starts with a tag. Joint breaks use only the first ID slot.
    for (let i = eventStart; i < eventEnd; i += 5) {
      const type = heap[i];
      const first = heap[i + 1];
      if (type === SceneEventType.JointBreak) {
        this._physicsEvents.brokenJointIds.push(first);
        continue;
      }
      const second = heap[i + 2];
      if (type < SceneEventType.TriggerBegin) {
        this._bufferContactEvent(first, second, heap[i + 3], contactFloatBase + heap[i + 4], type);
        continue;
      }

      const small = Math.min(first, second);
      const big = Math.max(first, second);
      if (type === SceneEventType.TriggerBegin) {
        this._beginTrigger(small, big);
      } else if (type === SceneEventType.TriggerEnd) {
        // PhysX can rediscover this pair later in the same step.
        this._triggerPairs._get(small, big)!._pendingState = PhysicsEventState.Exit;
      }
    }
  }

  private _beginTrigger(small: number, big: number): void {
    const existing = this._triggerPairs._get(small, big);
    if (existing) {
      // Treat a rediscovered pair as a continuous overlap.
      existing._pendingState = PhysicsEventState.Stay;
      return;
    }
    const event = this._triggerEventPool.pop() ?? new TriggerEvent();
    event.shape0Id = small;
    event.shape1Id = big;
    event._pendingState = PhysicsEventState.Enter;
    this._triggerPairs._add(event);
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
    out.position.copyFromArray(data, offset);
    out.normal.copyFromArray(data, offset + 3);
    out.impulse.copyFromArray(data, offset + 6);
    out.separation = data[offset + 9];
  }
}

type QueryBuffer<T extends Float64Array | Uint32Array> = PhysicsQueryResult<T> & { offset: number; length: number };

// PxSceneEvents uses the PhysicsEventState values (0–2) for contacts, followed by triggers and joint breaks.
const enum SceneEventType {
  TriggerBegin = 3,
  TriggerEnd,
  JointBreak
}
