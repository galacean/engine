import { Vector3, Quaternion } from "@galacean/engine";
import {
  CharacterControllerOptions,
  IContactEvent,
  IContactPoint,
  IDynamicActor,
  IFixedJoint,
  IHingeJoint,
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
  private _contactSetPool: Set<number>[] = [];
  // Store each scene-local pair under its two collider IDs in ascending order.
  private _eventMap: Record<number, Record<number, TriggerEvent | undefined>> = Object.create(null);
  private _shapeChanges = new Map<number, ShapeChange>();
  // Active solid contact adjacency by collider ID while contact events are enabled.
  private _activeContacts = new Map<number, Set<number>>();
  // Canonical (small -> Set<big>) pairs from replaced shapes awaiting re-contact or synthetic exit.
  private _pendingReplacedContacts = new Map<number, Set<number>>();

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
    const sceneDesc = physX.getDefaultSceneDesc(pxPhysics.getTolerancesScale(), 0, this._pxSceneEvents);
    sceneDesc.setKinematicPairs(true, true);
    this._pxScene = pxPhysics.createScene(sceneDesc);
    sceneDesc.delete();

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
    const ids = actor._shapeIds;
    for (let i = 0, n = ids.length; i < n; i++) {
      this._addShape(ids[i]);
    }
  }

  /**
   * {@inheritDoc IPhysicsScene.removeActor }
   */
  removeActor(actor: PhysXActor): void {
    actor._scene = null;
    this._pxScene.removeActor(actor._pxActor, true);
    const ids = actor._shapeIds;
    for (let i = 0, n = ids.length; i < n; i++) {
      this._removeShape(ids[i]);
    }
  }

  /** {@inheritDoc IPhysicsScene.removeCollider} */
  removeCollider(id: number): void {
    // Detaching queues a shape change only when there are trigger pairs to retire.
    if (!this._shapeChanges.delete(id)) return;
    const active = this._activeTriggers;
    for (let i = active.length - 1; i >= 0; i--) {
      const event = active[i];
      if (event.shape0Id === id || event.shape1Id === id) {
        event._receiver0 = null;
        event._receiver1 = undefined;
        this._retireTrigger(event, i);
      }
    }
    delete this._eventMap[id];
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
  createFixedJoint(actor: PhysXActor, connectedActor: PhysXActor | null): IFixedJoint {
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
    this._syncShapeChanges();
    const header = this._pxSceneEvents.step(this._pxScene, elapsedTime) >>> 2;
    if (header) this._readEvents(header);
    this._flushReplacedContactExits();
  }

  /**
   * {@inheritDoc IPhysicsScene.setContactEventEnabled }
   */
  setContactEventEnabled(enabled: boolean): void {
    if (!enabled) {
      this._activeContacts.clear();
    }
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
    this._contactSetPool.length = 0;
    const events = this._physicsEvents;
    events.contactEvents.length = events.triggerEvents.length = events.contactEventCount = 0;
    this._pxSceneEvents.releaseMemory();
  }

  /**
   * {@inheritDoc IPhysicsScene.destroy }
   */
  destroy(): void {
    this._pxSceneQueries.delete();
    this._pxBodyPoses?.delete();
    // The controller manager releases its controllers through the scene.
    this._pxControllerManager?.release();
    this._pxScene.release();
    this._pxSceneEvents.delete();
  }

  /** @internal */
  _setBodyPoseActor(index: number, actor: IDynamicActor | null): void {
    const poses = (this._pxBodyPoses ??= new this._physXPhysics._physX.SceneBodyPoses());
    poses.setActor(index, (actor as PhysXActor | null)?._pxActor ?? null);
  }

  /** @internal */
  _readBodyPoses(first: number): Readonly<PhysicsBodyPoses> {
    const poses = this._bodyPoses;
    poses.offset = this._pxBodyPoses!.read(first) >>> 2;
    return poses;
  }

  /**
   * @internal
   */
  _addShape(id: number): void {
    const changes = this._shapeChanges;
    changes.has(id) && changes.set(id, ShapeChange.Reconciled);
  }

  /**
   * @internal
   * Queue removal for active trigger pairs. Pairs for a collider that stays removed end silently.
   * If the same collider ID returns before the step, rediscovered pairs continue and the others emit exits.
   */
  _removeShape(id: number): void {
    this._clearContactsForShape(id);
    if (this._hasActiveTrigger(id)) {
      this._shapeChanges.set(id, ShapeChange.Removed);
    } else {
      this._shapeChanges.delete(id);
      delete this._eventMap[id];
    }
  }

  /** @internal Reconcile active trigger and contact pairs across a same-actor shape replacement. */
  _replaceShape(id: number): void {
    if (this._activeContacts.has(id) || this._hasActiveTrigger(id)) {
      this._shapeChanges.set(id, ShapeChange.Reconciled);
    }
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
        let state: PhysicsEventState = type;
        if (state === PhysicsEventState.Exit) {
          this._removeActiveContact(first, second);
          this._consumePendingReplacedContact(first, second);
        } else if (state === PhysicsEventState.Enter && this._consumePendingReplacedContact(first, second)) {
          // A replacement shape can begin contact while its colliders are still touching.
          state = PhysicsEventState.Stay;
        } else {
          this._addActiveContact(first, second);
        }
        this._bufferContactEvent(first, second, heap[i + 3], contacts + heap[i + 4], state);
      } else if (type === SceneEventType.TriggerBegin) {
        this._beginTrigger(first, second);
      } else if (type === SceneEventType.TriggerEnd) {
        const pairs = this._eventMap[Math.min(first, second)];
        const big = Math.max(first, second);
        pairs[big]!._pendingState = PhysicsEventState.Exit;
        delete pairs[big];
      }
    }
  }

  private _beginTrigger(first: number, second: number): void {
    const small = Math.min(first, second);
    const big = Math.max(first, second);
    const pairs = (this._eventMap[small] ||= Object.create(null));
    const existing = pairs[big];
    if (existing) {
      // Treat a rediscovered pair as a continuous overlap.
      existing._pendingState = PhysicsEventState.Stay;
      return;
    }
    const event = this._triggerEventPool.pop() ?? new TriggerEvent();
    event._receiver0 = undefined;
    event.shape0Id = small;
    event.shape1Id = big;
    event._pendingState = PhysicsEventState.Enter;
    pairs[big] = event;
    this._activeTriggers.push(event);
  }

  private _hasActiveTrigger(id: number): boolean {
    const triggers = this._activeTriggers;
    for (let i = 0, n = triggers.length; i < n; i++) {
      const trigger = triggers[i];
      if (trigger.shape0Id === id || trigger.shape1Id === id) return true;
    }
    return false;
  }

  private _syncShapeChanges(): void {
    const changes = this._shapeChanges;
    if (changes.size === 0) {
      return;
    }
    const activeTriggers = this._activeTriggers;
    for (let i = 0; i < activeTriggers.length; ) {
      const event = activeTriggers[i];
      const first = changes.get(event.shape0Id);
      const second = changes.get(event.shape1Id);
      if (first === ShapeChange.Removed || second === ShapeChange.Removed) {
        event._receiver0 = event._receiver1 = undefined;
        this._retireTrigger(event, i);
        continue;
      } else if (first !== undefined || second !== undefined) {
        // Start with an exit and let PhysX restore the stay if it reports the pair again.
        event._pendingState = PhysicsEventState.Exit;
      }
      i++;
    }
    changes.forEach(this._applyShapeChange, this);
    changes.clear();
  }

  private _applyShapeChange(change: ShapeChange, id: number): void {
    if (change === ShapeChange.Removed) {
      delete this._eventMap[id];
      return;
    }
    const otherShapeIds = this._activeContacts.get(id);
    if (!otherShapeIds) return;
    const pending = this._pendingReplacedContacts;
    for (const otherId of otherShapeIds) {
      const small = id < otherId ? id : otherId;
      const big = id < otherId ? otherId : id;
      (pending.get(small) ?? this._acquireContactSet(pending, small)).add(big);
    }
  }

  private _retireTrigger(event: TriggerEvent, index: number): void {
    const activeTriggers = this._activeTriggers;
    const last = activeTriggers.pop()!;
    if (last !== event) activeTriggers[index] = last;
    this._triggerEventPool.push(event);
    const pairs = this._eventMap[event.shape0Id];
    if (pairs[event.shape1Id] === event) delete pairs[event.shape1Id];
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

  private _acquireContactSet(contacts: Map<number, Set<number>>, id: number): Set<number> {
    const otherShapeIds = this._contactSetPool.pop() ?? new Set<number>();
    contacts.set(id, otherShapeIds);
    return otherShapeIds;
  }

  private _deleteContactForShape(contacts: Map<number, Set<number>>, shapeId: number, otherShapeId: number): boolean {
    const otherShapeIds = contacts.get(shapeId);
    if (!otherShapeIds?.delete(otherShapeId)) return false;
    if (otherShapeIds.size === 0) {
      contacts.delete(shapeId);
      this._contactSetPool.push(otherShapeIds);
    }
    return true;
  }

  private _addActiveContact(a: number, b: number): void {
    const contacts = this._activeContacts;
    const otherShapeIds = contacts.get(a);
    if (otherShapeIds?.has(b)) return;
    (otherShapeIds ?? this._acquireContactSet(contacts, a)).add(b);
    (contacts.get(b) ?? this._acquireContactSet(contacts, b)).add(a);
  }

  private _removeActiveContact(a: number, b: number): void {
    const contacts = this._activeContacts;
    this._deleteContactForShape(contacts, a, b);
    this._deleteContactForShape(contacts, b, a);
  }

  private _clearContactsForShape(id: number): void {
    const contacts = this._activeContacts;
    const otherShapeIds = contacts.get(id);
    if (!otherShapeIds) return;
    contacts.delete(id);
    otherShapeIds.forEach((otherId) => {
      this._deleteContactForShape(contacts, otherId, id);
    });
    otherShapeIds.clear();
    this._contactSetPool.push(otherShapeIds);
  }

  // Mark a pre-replacement contact pair as reconciled in this step; returns true if it was still pending.
  private _consumePendingReplacedContact(a: number, b: number): boolean {
    const pending = this._pendingReplacedContacts;
    if (pending.size === 0) return false;
    const small = a < b ? a : b;
    const big = a < b ? b : a;
    return this._deleteContactForShape(pending, small, big);
  }

  // Emit synthetic Exit for replaced-shape pairs PhysX did not report as re-contacted or ended this step.
  private _flushReplacedContactExits(): void {
    const pending = this._pendingReplacedContacts;
    if (pending.size === 0) return;
    pending.forEach(this._flushContactExitsForShape, this);
    pending.clear();
  }

  private _flushContactExitsForShape(otherShapeIds: Set<number>, small: number): void {
    for (const big of otherShapeIds) {
      this._removeActiveContact(small, big);
      this._bufferContactEvent(small, big, 0, 0, PhysicsEventState.Exit);
    }
    otherShapeIds.clear();
    this._contactSetPool.push(otherShapeIds);
  }
}

/**
 * Tracks a trigger pair by collider ID.
 */
class TriggerEvent implements ITriggerEvent {
  shape0Id: number;
  shape1Id: number;
  state: PhysicsEventState;
  _receiver0?: unknown;
  _receiver1?: unknown;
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
    // Read all scalars before mutating output vectors; listeners can grow WASM memory and detach HEAPF32.
    const px = data[offset];
    const py = data[offset + 1];
    const pz = data[offset + 2];
    const nx = data[offset + 3];
    const ny = data[offset + 4];
    const nz = data[offset + 5];
    const ix = data[offset + 6];
    const iy = data[offset + 7];
    const iz = data[offset + 8];
    const separation = data[offset + 9];
    out.position.set(px, py, pz);
    out.normal.set(nx, ny, nz);
    out.impulse.set(ix, iy, iz);
    out.separation = separation;
  }
}

type QueryBuffer<T extends Float64Array | Uint32Array> = PhysicsQueryResult<T> & { offset: number; length: number };

// PxSceneEvents uses the PhysicsEventState values (0–2) for contacts, followed by the trigger tags.
const enum SceneEventType {
  TriggerBegin = 3,
  TriggerEnd
}

const enum ShapeChange {
  Removed = 0,
  Reconciled = 1
}
