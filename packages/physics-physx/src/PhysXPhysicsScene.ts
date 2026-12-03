import { Vector3, Quaternion } from "@galacean/engine";
import {
  CharacterControllerOptions,
  IContactEvent,
  IContactPoint,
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
import { PhysXCharacterController } from "./PhysXCharacterController";
import { PhysXActor } from "./PhysXActor";
import type { PhysXDynamicActor } from "./PhysXDynamicActor";
import { PhysXPhysics } from "./PhysXPhysics";
import { PhysXHingeJoint } from "./joint/PhysXHingeJoint";
import { PhysXJoint } from "./joint/PhysXJoint";
import { PhysXSpringJoint } from "./joint/PhysXSpringJoint";

/**
 * Simulates actors and runs scene queries through PhysX.
 */
export class PhysXPhysicsScene implements IPhysicsScene {
  private _pxControllerManager: any = null;

  private _physXPhysics: PhysXPhysics;
  private _pxScene: any;
  private _pxSceneQueries: any;
  private _pxBodyPoses: {
    setActor(index: number, actor: unknown): void;
    read(first: number): number;
    delete(): void;
  } | null = null;
  private _poseActors: (PhysXDynamicActor | null)[] = [];
  private _lastPoseActors: readonly PhysXDynamicActor[] | null = null;
  private readonly _bodyPoses: PhysicsBodyPoses;
  private readonly _castResult: QueryBuffer<Float64Array>;
  private readonly _overlapResult: QueryBuffer<Uint32Array>;
  private readonly _pxSceneEvents: {
    step(scene: any, elapsedTime: number): number;
    releaseMemory(): void;
    delete(): void;
  };

  private _activeTriggers: TriggerEvent[] = [];
  private readonly _physicsEvents = {
    contactEvents: [] as ContactEvent[],
    contactEventCount: 0,
    triggerEvents: [] as TriggerEvent[]
  };

  private _triggerEventPool: TriggerEvent[] = [];
  // Both endpoints count live events. Only the smaller collider ID stores the pair.
  private _triggerPairs: Record<number, TriggerPairs> = Object.create(null);

  /**
   * Creates a PhysX scene with buffered collision and trigger events.
   * @param physXPhysics - The native physics implementation
   */
  constructor(physXPhysics: PhysXPhysics) {
    this._physXPhysics = physXPhysics;

    const physX = physXPhysics._physX;
    // Resolve HEAP* views through getters so WASM memory growth never leaves stale detached views.
    this._castResult = {
      get values(): Float64Array {
        return physX.HEAPF64;
      },
      offset: 0,
      length: 0
    };
    this._overlapResult = {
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

    const pxPhysics = physXPhysics._pxPhysics;
    this._pxSceneEvents = new physX.PxSceneEvents();
    const tolerances = pxPhysics.getTolerancesScale();
    const sceneDesc = physX.getDefaultSceneDesc(tolerances, 0, this._pxSceneEvents);
    sceneDesc.setKinematicPairs(true, true);
    this._pxScene = pxPhysics.createScene(sceneDesc);
    sceneDesc.delete();
    tolerances.delete();

    this._pxSceneQueries = new physX.PxSceneQueries(this._pxScene);
  }

  /**
   * {@inheritDoc IPhysicsScene.setGravity }
   */
  setGravity(value: Vector3): void {
    this._pxScene.setGravity(value);
  }

  /**
   * {@inheritDoc IPhysicsScene.addActor }
   */
  addActor(actor: PhysXActor): void {
    actor._scene = this;
    this._pxScene.addActor(actor._pxActor, null);
  }

  /**
   * {@inheritDoc IPhysicsScene.removeActor }
   */
  removeActor(actor: PhysXActor): void {
    const poseIndex = actor._poseIndex;
    if (poseIndex !== -1) {
      this._pxBodyPoses!.setActor(poseIndex, null);
      const poseActors = this._poseActors;
      poseActors[poseIndex] = null;
      actor._poseIndex = -1;
      this._lastPoseActors = null;
      while (poseActors.length > 0 && poseActors[poseActors.length - 1] === null) {
        poseActors.pop();
      }
    }
    actor._scene = null;
    this._pxScene.removeActor(actor._pxActor, true);
    const ids = actor._shapeIds;
    for (let i = 0, n = ids.length; i < n; i++) {
      this._removeShape(ids[i]);
    }
  }

  /**
   * {@inheritDoc IPhysicsScene.createCharacterController }
   */
  createCharacterController(options: CharacterControllerOptions): PhysXCharacterController | null {
    const manager = (this._pxControllerManager ??= this._pxScene.createControllerManager());
    return PhysXCharacterController._create(this, this._physXPhysics._physX, manager, options);
  }

  /**
   * {@inheritDoc IPhysicsScene.createFixedJoint }
   */
  createFixedJoint(actor: PhysXActor, connectedActor: PhysXActor | null): IJoint {
    return new PhysXJoint(this._physXPhysics, actor, connectedActor, "createFixedJoint");
  }

  /**
   * {@inheritDoc IPhysicsScene.createHingeJoint }
   */
  createHingeJoint(actor: PhysXActor, connectedActor: PhysXActor | null): IHingeJoint {
    return new PhysXHingeJoint(this._physXPhysics, actor, connectedActor);
  }

  /**
   * {@inheritDoc IPhysicsScene.createSpringJoint }
   */
  createSpringJoint(actor: PhysXActor, connectedActor: PhysXActor | null): ISpringJoint {
    return new PhysXSpringJoint(this._physXPhysics, actor, connectedActor);
  }

  /**
   * {@inheritDoc IPhysicsScene.update }
   */
  update(elapsedTime: number): void {
    this._physicsEvents.contactEventCount = 0;
    const header = this._pxSceneEvents.step(this._pxScene, elapsedTime) >>> 2;
    if (header) this._readEvents(header);
  }

  /**
   * {@inheritDoc IPhysicsScene.setContactEventEnabled }
   */
  setContactEventEnabled(enabled: boolean): void {
    this._pxScene.setContactEventEnabled(enabled);
  }

  /**
   * {@inheritDoc IPhysicsScene.updateEvents }
   */
  updateEvents(): IPhysicsEvents {
    const physicsEvents = this._physicsEvents;
    const triggerEvents = physicsEvents.triggerEvents;
    const active = this._activeTriggers;
    let count = 0;
    for (let i = 0; i < active.length; ) {
      const event = active[i];
      triggerEvents[count++] = event;
      if ((event.state = event._pendingState) === PhysicsEventState.Exit) {
        this._retireTrigger(event, i);
      } else {
        event._pendingState = PhysicsEventState.Stay;
        i++;
      }
    }
    triggerEvents.length = count;
    return physicsEvents;
  }

  /**
   * {@inheritDoc IPhysicsScene.getColliderLayerCollision }
   */
  getColliderLayerCollision(layer1: number, layer2: number): boolean {
    return this._pxScene.getGroupCollisionFlag(layer1, layer2);
  }

  /**
   * {@inheritDoc IPhysicsScene.setColliderLayerCollision }
   */
  setColliderLayerCollision(layer1: number, layer2: number, isCollide: boolean): void {
    this._pxScene.setGroupCollisionFlag(layer1, layer2, isCollide);
  }

  /**
   * {@inheritDoc IPhysicsScene.raycast }
   */
  raycast(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._pxSceneQueries.raycast(
        origin.x,
        origin.y,
        origin.z,
        direction.x,
        direction.y,
        direction.z,
        Math.min(distance, 3.4e38),
        layerMask
      ),
      this._castResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.raycastAll }
   */
  raycastAll(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._pxSceneQueries.raycastAll(
        origin.x,
        origin.y,
        origin.z,
        direction.x,
        direction.y,
        direction.z,
        Math.min(distance, 3.4e38),
        layerMask
      ),
      this._castResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.boxCast }
   */
  boxCast(
    center: Vector3,
    orientation: Quaternion,
    halfExtents: Vector3,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._pxSceneQueries.boxCast(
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
        Math.min(distance, 3.4e38),
        layerMask
      ),
      this._castResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.sphereCast }
   */
  sphereCast(
    center: Vector3,
    radius: number,
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._pxSceneQueries.sphereCast(
        center.x,
        center.y,
        center.z,
        radius,
        direction.x,
        direction.y,
        direction.z,
        Math.min(distance, 3.4e38),
        layerMask
      ),
      this._castResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.capsuleCast }
   */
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
      this._pxSceneQueries.capsuleCast(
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
        Math.min(distance, 3.4e38),
        layerMask
      ),
      this._castResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.overlapBoxAll }
   */
  overlapBoxAll(
    center: Vector3,
    orientation: Quaternion,
    halfExtents: Vector3,
    layerMask: number
  ): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(
      this._pxSceneQueries.overlapBox(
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
      this._overlapResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.overlapSphereAll }
   */
  overlapSphereAll(center: Vector3, radius: number, layerMask: number): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(
      this._pxSceneQueries.overlapSphere(center.x, center.y, center.z, radius, layerMask),
      this._overlapResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.overlapCapsuleAll }
   */
  overlapCapsuleAll(
    center: Vector3,
    radius: number,
    halfHeight: number,
    orientation: Quaternion,
    layerMask: number
  ): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(
      this._pxSceneQueries.overlapCapsule(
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
      this._overlapResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.gc }
   */
  gc(): void {
    this._triggerEventPool.length = 0;
    const events = this._physicsEvents;
    events.contactEvents.length = events.triggerEvents.length = events.contactEventCount = 0;
    this._releaseBodyPoses();
    this._pxSceneEvents.releaseMemory();
  }

  /**
   * {@inheritDoc IPhysicsScene.destroy }
   */
  destroy(): void {
    this._pxSceneQueries.delete();
    this._releaseBodyPoses();
    // The controller manager releases its controllers through the scene.
    this._pxControllerManager?.release();
    this._pxScene.release();
    this._pxSceneEvents.delete();
  }

  /** {@inheritDoc IPhysicsScene.readBodyPoses} */
  readBodyPoses(actors: readonly PhysXDynamicActor[], first: number): Readonly<PhysicsBodyPoses> {
    const native = (this._pxBodyPoses ??= new this._physXPhysics._physX.SceneBodyPoses());
    if (actors !== this._lastPoseActors) {
      const poseActors = this._poseActors;
      const nextLength = actors.length;
      for (let i = poseActors.length - 1; i >= nextLength; --i) {
        const prev = poseActors[i];
        if (prev) {
          if (prev._poseIndex === i) prev._poseIndex = -1;
          native.setActor(i, null);
        }
      }
      poseActors.length = nextLength;
      for (let i = 0; i < nextLength; ++i) {
        const next = actors[i];
        const prev = poseActors[i];
        if (next !== prev) {
          if (prev && prev._poseIndex === i) prev._poseIndex = -1;
          native.setActor(i, next._pxActor);
          poseActors[i] = next;
          next._poseIndex = i;
        }
      }
      this._lastPoseActors = actors;
    }
    this._bodyPoses.offset = native.read(first) >>> 2;
    return this._bodyPoses;
  }

  /** @internal Detaching from an actor ends its overlaps without an exit callback. */
  _removeShape(id: number): void {
    if (!this._triggerPairs[id]) return;
    const active = this._activeTriggers;
    for (let i = active.length - 1; i >= 0; i--) {
      const event = active[i];
      if (event.shape0Id === id || event.shape1Id === id) this._retireTrigger(event, i);
    }
  }

  /** @internal A same-actor replacement exits unless PhysX rediscovers the overlap next step. */
  _replaceShape(id: number): void {
    if (!this._triggerPairs[id]) return;
    const active = this._activeTriggers;
    for (let i = 0, n = active.length; i < n; i++) {
      const event = active[i];
      if (event.shape0Id === id || event.shape1Id === id) event._pendingState = PhysicsEventState.Exit;
    }
  }

  private _releaseBodyPoses(): void {
    if (!this._pxBodyPoses) return;
    const poseActors = this._poseActors;
    for (let i = 0, n = poseActors.length; i < n; i++) {
      const actor = poseActors[i];
      if (actor) actor._poseIndex = -1;
    }
    poseActors.length = 0;
    this._lastPoseActors = null;
    this._pxBodyPoses.delete();
    this._pxBodyPoses = null;
  }

  private _readQuery<T extends Float64Array | Uint32Array>(
    header: number,
    result: QueryBuffer<T>
  ): PhysicsQueryResult<T> | undefined {
    if (!header) return;
    const heap: Uint32Array = this._physXPhysics._physX.HEAPU32;
    const index = header >>> 2;
    result.offset = heap[index];
    result.length = heap[index + 1];
    return result;
  }

  private _readEvents(header: number): void {
    const heap: Uint32Array = this._physXPhysics._physX.HEAPU32;
    const start = heap[header];
    const end = start + heap[header + 1];
    const contacts = heap[header + 2];
    for (let i = start; i < end; i += 5) {
      const type = heap[i];
      const first = heap[i + 1];
      const second = heap[i + 2];
      if (type < SceneEventType.TriggerBegin) {
        this._bufferContactEvent(first, second, heap[i + 3], contacts + heap[i + 4], type);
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
    const event = (events.contactEvents[index] ||= new ContactEvent(this._physXPhysics._physX));
    event.shape0Id = shape0ID;
    event.shape1Id = shape1ID;
    event.state = state;
    event.contactCount = count;
    event._floatOffset = offset;
  }
}

/**
 * Tracks a trigger pair by collider ID.
 */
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

  constructor(private readonly _physX: any) {}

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
