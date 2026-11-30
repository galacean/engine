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
import { PhysXShape } from "./shape/PhysXShape";

/**
 * Simulates actors and runs scene queries through PhysX.
 */
export class PhysXPhysicsScene implements IPhysicsScene {
  private static _tempPose: { translation: Vector3; rotation: Quaternion } = {
    translation: new Vector3(),
    rotation: new Quaternion()
  };

  private static _queryPose(
    center: Vector3,
    orientation?: Quaternion,
    axis?: Quaternion
  ): { translation: Vector3; rotation: Quaternion } {
    const pose = PhysXPhysicsScene._tempPose;
    pose.translation.copyFrom(center);
    const rotation = pose.rotation;
    if (orientation) {
      axis ? Quaternion.multiply(orientation, axis, rotation) : rotation.copyFrom(orientation);
      rotation.normalize();
    } else {
      rotation.set(0, 0, 0, 1);
    }
    return pose;
  }

  private static _applyShapeChange(this: PhysXPhysicsScene, change: ShapeChange, id: number): void {
    if (change === ShapeChange.Removed) {
      delete this._eventMap[id];
      return;
    }
    const neighbors = this._activeContacts.get(id);
    if (!neighbors) return;
    this._iterShapeId = id;
    neighbors.forEach(PhysXPhysicsScene._queuePendingReplacedContact, this);
  }

  private static _removeContactNeighbor(this: PhysXPhysicsScene, otherId: number): void {
    this._deleteContactNeighbor(this._activeContacts, otherId, this._iterShapeId);
  }

  private static _queuePendingReplacedContact(this: PhysXPhysicsScene, otherId: number): void {
    const id = this._iterShapeId;
    const small = id < otherId ? id : otherId;
    const big = id < otherId ? otherId : id;
    const pending = this._pendingReplacedContacts;
    (pending.get(small) ?? this._acquireContactSet(pending, small)).add(big);
  }

  private static _flushPendingReplacedSet(this: PhysXPhysicsScene, set: Set<number>, small: number): void {
    this._iterShapeId = small;
    set.forEach(PhysXPhysicsScene._flushPendingReplacedPair, this);
    set.clear();
    this._contactSetPool.push(set);
  }

  private static _flushPendingReplacedPair(this: PhysXPhysicsScene, big: number): void {
    const small = this._iterShapeId;
    this._removeActiveContact(small, big);
    this._bufferContactEvent(small, big, 0, 0, PhysicsEventState.Exit);
  }

  private _pxControllerManager: any = null;
  private _boxGeometry: any = null;
  private _sphereGeometry: any = null;
  private _capsuleGeometry: any = null;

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
    clear(): void;
    read(): number;
    releaseMemory(): void;
    delete(): void;
  };
  private _iterShapeId = 0;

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
    this._pxSceneEvents.clear();
    const scene = this._pxScene;
    scene.simulate(elapsedTime, true);
    scene.fetchResults(true);
    this._readEvents();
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
      this._pxSceneQueries.raycast(origin, direction, Math.min(distance, 3.4e38), layerMask, true, null, false),
      this._castResult
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.raycastAll }
   */
  raycastAll(origin: Vector3, direction: Vector3, distance: number, layerMask: number): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._pxSceneQueries.raycastAll(origin, direction, Math.min(distance, 3.4e38), layerMask, true, null, false),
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
    return this._sweepSingle(
      this._getBoxGeometry(halfExtents),
      PhysXPhysicsScene._queryPose(center, orientation),
      direction,
      distance,
      layerMask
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
    return this._sweepSingle(
      this._getSphereGeometry(radius),
      PhysXPhysicsScene._queryPose(center),
      direction,
      distance,
      layerMask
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
    return this._sweepSingle(
      this._getCapsuleGeometry(radius, halfHeight),
      PhysXPhysicsScene._queryPose(center, orientation, PhysXShape._yAxis),
      direction,
      distance,
      layerMask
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
    return this._overlap(
      this._getBoxGeometry(halfExtents),
      PhysXPhysicsScene._queryPose(center, orientation),
      layerMask
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.overlapSphereAll }
   */
  overlapSphereAll(center: Vector3, radius: number, layerMask: number): PhysicsQueryResult<Uint32Array> | undefined {
    return this._overlap(this._getSphereGeometry(radius), PhysXPhysicsScene._queryPose(center), layerMask);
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
    return this._overlap(
      this._getCapsuleGeometry(radius, halfHeight),
      PhysXPhysicsScene._queryPose(center, orientation, PhysXShape._yAxis),
      layerMask
    );
  }

  /**
   * {@inheritDoc IPhysicsScene.gc }
   */
  gc(liveColliders: Readonly<Record<number, unknown>>): void {
    const active = this._activeTriggers;
    for (let i = 0; i < active.length; ) {
      const event = active[i];
      if (liveColliders[event.shape0Id] && liveColliders[event.shape1Id]) {
        i++;
      } else {
        this._retireTrigger(event, i);
      }
    }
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
    this._boxGeometry?.delete();
    this._sphereGeometry?.delete();
    this._capsuleGeometry?.delete();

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

  private _getBoxGeometry(halfExtents: Vector3): any {
    const geometry = this._boxGeometry;
    if (geometry) {
      geometry.halfExtents = halfExtents;
      return geometry;
    }
    const { x, y, z } = halfExtents;
    return (this._boxGeometry = new this._physXPhysics._physX.PxBoxGeometry(x, y, z));
  }

  private _getSphereGeometry(radius: number): any {
    const geometry = this._sphereGeometry;
    if (geometry) {
      geometry.radius = radius;
      return geometry;
    }
    return (this._sphereGeometry = new this._physXPhysics._physX.PxSphereGeometry(radius));
  }

  private _getCapsuleGeometry(radius: number, halfHeight: number): any {
    const geometry = this._capsuleGeometry;
    if (geometry) {
      geometry.radius = radius;
      geometry.halfHeight = halfHeight;
      return geometry;
    }
    return (this._capsuleGeometry = new this._physXPhysics._physX.PxCapsuleGeometry(radius, halfHeight));
  }

  private _sweepSingle(
    geometry: any,
    pose: { translation: Vector3; rotation: Quaternion },
    direction: Vector3,
    distance: number,
    layerMask: number
  ): PhysicsQueryResult | undefined {
    return this._readQuery(
      this._pxSceneQueries.sweep(
        geometry,
        pose,
        direction,
        Math.min(distance, 3.4e38),
        layerMask,
        true,
        null,
        false,
        false
      ),
      this._castResult
    );
  }

  private _overlap(
    geometry: any,
    pose: { translation: Vector3; rotation: Quaternion },
    layerMask: number
  ): PhysicsQueryResult<Uint32Array> | undefined {
    return this._readQuery(this._pxSceneQueries.overlap(geometry, pose, layerMask, true, null), this._overlapResult);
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

  private _readEvents(): void {
    const header = this._pxSceneEvents.read() >>> 2;
    if (!header) return;
    const heap: Uint32Array = this._physXPhysics._physX.HEAPU32;
    const start = heap[header];
    const end = start + heap[header + 1];
    const contacts = heap[header + 2];
    for (let i = start; i < end; i += 5) {
      const type = heap[i];
      const first = heap[i + 1];
      const second = heap[i + 2];
      if (type < SceneEventType.TriggerBegin) {
        let state = PhysicsEventState.Stay;
        if (type === SceneEventType.ContactEnd) {
          this._removeActiveContact(first, second);
          this._consumePendingReplacedContact(first, second);
          state = PhysicsEventState.Exit;
        } else if (type !== SceneEventType.ContactBegin || !this._consumePendingReplacedContact(first, second)) {
          this._addActiveContact(first, second);
          if (type === SceneEventType.ContactBegin) state = PhysicsEventState.Enter;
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
    changes.forEach(PhysXPhysicsScene._applyShapeChange, this);
    changes.clear();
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
    const neighbors = this._contactSetPool.pop() ?? new Set<number>();
    contacts.set(id, neighbors);
    return neighbors;
  }

  private _deleteContactNeighbor(contacts: Map<number, Set<number>>, id: number, other: number): boolean {
    const neighbors = contacts.get(id);
    if (!neighbors?.delete(other)) return false;
    if (neighbors.size === 0) {
      contacts.delete(id);
      this._contactSetPool.push(neighbors);
    }
    return true;
  }

  private _addActiveContact(a: number, b: number): void {
    const contacts = this._activeContacts;
    const neighbors = contacts.get(a);
    if (neighbors?.has(b)) return;
    (neighbors ?? this._acquireContactSet(contacts, a)).add(b);
    (contacts.get(b) ?? this._acquireContactSet(contacts, b)).add(a);
  }

  private _removeActiveContact(a: number, b: number): void {
    const contacts = this._activeContacts;
    this._deleteContactNeighbor(contacts, a, b);
    this._deleteContactNeighbor(contacts, b, a);
  }

  private _clearContactsForShape(id: number): void {
    const neighbors = this._activeContacts.get(id);
    if (!neighbors) return;
    this._activeContacts.delete(id);
    this._iterShapeId = id;
    neighbors.forEach(PhysXPhysicsScene._removeContactNeighbor, this);
    neighbors.clear();
    this._contactSetPool.push(neighbors);
  }

  private _consumePendingReplacedContact(a: number, b: number): boolean {
    const pending = this._pendingReplacedContacts;
    if (pending.size === 0) return false;
    const small = a < b ? a : b;
    const big = a < b ? b : a;
    return this._deleteContactNeighbor(pending, small, big);
  }

  private _flushReplacedContactExits(): void {
    const pending = this._pendingReplacedContacts;
    if (pending.size === 0) return;
    pending.forEach(PhysXPhysicsScene._flushPendingReplacedSet, this);
    pending.clear();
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

// Mirrors the contact and trigger tags in PxSceneEvents.
const enum SceneEventType {
  ContactBegin,
  ContactPersist,
  ContactEnd,
  TriggerBegin,
  TriggerEnd
}

const enum ShapeChange {
  Removed = 0,
  Reconciled = 1
}
