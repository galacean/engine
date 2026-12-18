import { IPhysicsShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Entity } from "../../Entity";
import { EntityModifyFlags } from "../../enums/EntityModifyFlags";
import { TransformModifyFlags } from "../../Transform";
import type { IColliderOwner } from "../interface/IColliderOwner";
import { PhysicsUtils } from "../PhysicsUtils";
import { Rigidbody } from "../Rigidbody";
import { Collider } from "./Collider";

/**
 * A collision shape owned by a Rigidbody or the physics scene.
 * @remarks The nearest {@link Rigidbody} on the Entity or its ancestors owns the shape. Otherwise the scene owns
 * the static shape and it follows its Entity's transform. A disabled Rigidbody keeps its shapes out of simulation and queries.
 *
 * On PhysX, transferring a Collider to another actor silently ends its trigger pairs. Overlaps on the new actor
 * start with `onTriggerEnter` on the next step. Continuing contacts start a new collision pair.
 */
export abstract class ShapeCollider extends Collider {
  private static readonly _identityRotation = new Quaternion();
  private static readonly _tempPosition = new Vector3();
  private static readonly _tempRotation = new Quaternion();

  /** @internal */
  @ignoreClone
  _owner: IColliderOwner | null = null;
  /** @internal */
  @ignoreClone
  _nativeShape: IPhysicsShape | null;
  // A cached shape can survive removal from its owner.
  /** @internal */
  @ignoreClone
  _isShapeAttached = false;
  protected _isTrigger = false;
  /** @internal */
  @ignoreClone
  _dirtyFlags: ShapeColliderDirtyFlags = ShapeColliderDirtyFlags.All;

  @ignoreClone
  private _canAttach = true;
  @ignoreClone
  private _ownershipListeningEntities?: Entity[];
  @ignoreClone
  private _nativePosition?: Vector3;
  @ignoreClone
  private _nativeRotation?: Quaternion;
  @ignoreClone
  private _nativeWorldPosition: Vector3;
  @ignoreClone
  private _nativeWorldRotation: Quaternion;

  /**
   * The owning Rigidbody, even if disabled, or null if there is no owner.
   */
  override get attachedRigidbody(): Rigidbody | null {
    return this._findRigidbody();
  }

  /**
   * Whether this Collider is a trigger, which reports overlaps without a collision response.
   */
  override get isTrigger(): boolean {
    return this._isTrigger;
  }

  override set isTrigger(value: boolean) {
    this._setIsTrigger(value);
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    if (new.target === ShapeCollider) throw new Error("Add a concrete shape such as BoxCollider.");
    super(entity);
  }

  /**
   * Finds the closest point in this Collider's volume.
   * @param point - Point to measure from in world space.
   * @param outClosestPoint - Receives the closest point in world space. Left unchanged if the query fails.
   * @returns Distance in world units, 0 for a point inside or on the Collider, or -1 if the shape is unavailable.
   */
  getClosestPoint(point: Vector3, outClosestPoint: Vector3): number {
    if (!PhysicsUtils.isFiniteVectorF32(point)) {
      console.warn("ShapeCollider.getClosestPoint requires a finite point.");
      return -1;
    }
    if (this._phasedActiveInScene) this.scene!.physics._syncBodiesAndColliders();
    return this._getVolumeDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  _getVolumeDistance(point: Vector3, outClosestPoint?: Vector3): number {
    // A disabled Rigidbody is unregistered from the scene's enabled bodies but keeps its Colliders attached
    if (!this._isShapeAttached) return -1;
    if (this._ownerRigidbody?._bodyIndex === -1) return -1;
    return this._nativeShape!.pointDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this._dirtyFlags = ShapeColliderDirtyFlags.All;
    super._onEnableInScene();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._unRegisterListener();
    this._setOwner(null);
    super._onDisableInScene();
  }

  /** @internal */
  _setOwner(owner: IColliderOwner | null): void {
    const previous = this._owner;
    if (previous === owner) return;

    if (previous) {
      this._detachShape();
      previous._removeCollider(this);
    }
    owner?._addCollider(this);
    this._dirtyFlags |= ShapeColliderDirtyFlags.Attachment;
  }

  /** @internal */
  override _sync(): void {
    const transform = this.entity.transform;
    if (!this.entity._isActiveInScene) {
      // Re-arm notifications if the collider is reparented during onDisable.
      void transform.worldMatrix;
      return;
    }

    const previousOwner = this._owner;

    // Update owner
    if (this._dirtyFlags & ShapeColliderDirtyFlags.Owner) {
      this._updateOwner();
      this._dirtyFlags &= ~ShapeColliderDirtyFlags.Owner;
    }

    const owner = this._owner!;
    const body = this._ownerRigidbody;
    // Child shapes use local transforms and need the matrix to re-arm world change notifications.
    if (body && body.entity !== this.entity) void transform.worldMatrix;

    if (this._dirtyFlags & ShapeColliderDirtyFlags.Attachment) {
      this._updateAttachment(body, owner !== previousOwner);
      this._dirtyFlags &= ~ShapeColliderDirtyFlags.Attachment;
    }
    if (!this._canAttach) return this._detachShape();

    const previousShape = this._nativeShape;
    let shape = previousShape;
    if (this._dirtyFlags & ShapeColliderDirtyFlags.Geometry) {
      shape = this._syncGeometry(previousShape, Collider._getAbsoluteScale(transform.lossyWorldScale));
      if (shape) this._dirtyFlags &= ~ShapeColliderDirtyFlags.Geometry;
    }
    if (!shape) return this._detachShape();

    // Creating a shape above can mark its local pose dirty.
    const flags = this._dirtyFlags;
    let poseValid = true;
    if (!body && flags & ShapeColliderDirtyFlags.ActorPose) {
      poseValid = this.scene!.physics._syncStaticActorPose(this);
    }
    if (poseValid && flags & ShapeColliderDirtyFlags.ShapePose) {
      poseValid = this._syncShapePose(shape, body?.entity ?? this.entity);
    }

    if (poseValid) {
      this._dirtyFlags &= ~ShapeColliderDirtyFlags.Pose;
      const attachedShape = this._isShapeAttached ? previousShape : null;
      if (shape !== attachedShape) owner._attachShape(this, shape, attachedShape);
    } else {
      this._detachShape();
    }

    if (shape !== previousShape) {
      this._nativeShape = shape;
      previousShape?.destroy();
    }
  }

  /** @internal */
  _detachShape(): void {
    if (!this._isShapeAttached) return;
    this._owner!._detachShape(this, this._nativeShape!);
  }

  /**
   * @internal
   */
  _markDirty(flags: ShapeColliderDirtyFlags): void {
    if (flags & ShapeColliderDirtyFlags.Owner) this._unRegisterListener();
    this._dirtyFlags |= flags;
    this._queueSync();
  }

  /** @internal */
  _supportsDynamicBody(): boolean {
    return true;
  }

  /**
   * @internal
   */
  _nativeShapeSupportsDynamicBody(): boolean {
    return this._supportsDynamicBody();
  }

  private readonly _ownershipListener = (flag: EntityModifyFlags): void => {
    if (flag === EntityModifyFlags.Parent || flag === EntityModifyFlags.RigidbodyChanged) {
      this._markDirty(ShapeColliderDirtyFlags.OwnerChanged);
    }
  };

  private _registerListener(entity: Entity): void {
    (this._ownershipListeningEntities ||= []).push(entity);
    entity._registerModifyListener(this._ownershipListener);
  }

  private _unRegisterListener(): void {
    const path = this._ownershipListeningEntities;
    if (!path) return;
    while (path.length) path.pop()!._unRegisterModifyListener(this._ownershipListener);
  }

  private _findRigidbody(registerListeners = false): Rigidbody | null {
    let entity: Entity | null = this.entity;
    while (entity) {
      const body = entity.getComponent(Rigidbody);
      if (body) return body;
      if (registerListeners) this._registerListener(entity);
      entity = entity.parent;
    }
    return null;
  }

  private _updateOwner(): void {
    this._setOwner(this._findRigidbody(true) ?? this.scene!.physics);
  }

  private _updateAttachment(body: Rigidbody | null, ownerChanged: boolean): void {
    const canAttach = !body || body._canAttachShape(this);
    if (!canAttach && (this._canAttach || ownerChanged)) {
      console.error(
        `${this.constructor.name}: this geometry cannot belong to a non-kinematic Rigidbody, it is excluded from simulation until the Rigidbody is kinematic.`
      );
    }
    this._canAttach = canAttach;
  }

  protected override _onTransformChanged(flags: TransformModifyFlags): void {
    const scaleChanged = flags & TransformModifyFlags.WorldScale;
    // A child can report only WorldMatrix when its world position and rotation are already dirty.
    const poseChanged =
      flags & (TransformModifyFlags.WorldPosition | TransformModifyFlags.WorldQuat) ||
      (!scaleChanged && flags & TransformModifyFlags.WorldMatrix);

    let dirtyFlags = scaleChanged ? ShapeColliderDirtyFlags.Geometry | ShapeColliderDirtyFlags.ShapePose : 0;
    // A shape on the writing Rigidbody's own entity keeps its local pose.
    if (poseChanged && this.scene?.physics._writingBackBody?.entity !== this.entity) {
      dirtyFlags |= ShapeColliderDirtyFlags.Pose;
    }
    if (dirtyFlags) this._markDirty(dirtyFlags);
  }

  protected override _onPoseChanged(): void {
    this._markDirty(ShapeColliderDirtyFlags.ShapePose);
  }

  protected _markAutomaticMassDirty(): void {
    if (this._isShapeAttached) this._ownerRigidbody?._markAutomaticMassDirty();
  }

  protected _getLocalRotation?(): Quaternion | null;

  /** Return the reused, updated or new shape, or null if the geometry is invalid. */
  protected abstract _syncGeometry(shape: IPhysicsShape | null, scale: Vector3): IPhysicsShape | null;

  /** Finalize a new or resized shape. Skip this step when its dimensions are unchanged. */
  protected _commitGeometry<T extends IPhysicsShape>(shape: T): T {
    if (shape !== this._nativeShape) this._initializeNativeShape(shape);
    if (!this._isTrigger) this._markAutomaticMassDirty();
    return shape;
  }

  /**
   * Apply the fields shared by every ShapeCollider to a newly created native shape.
   */
  protected _initializeNativeShape<T extends IPhysicsShape>(shape: T): T {
    this._nativePosition?.set(0, 0, 0);
    this._nativeRotation?.set(0, 0, 0, 1);
    // Apply the local pose to the new shape later in this sync, without queuing another pass.
    this._dirtyFlags |= ShapeColliderDirtyFlags.ShapePose;
    if (this.contactOffset !== Collider._defaultContactOffset) shape.setContactOffset?.(this.contactOffset);
    if (this._isTrigger) shape.setIsTrigger(true);
    if (this._collisionLayerIndex !== 0) shape.setCollisionLayer(this._collisionLayerIndex);
    return shape;
  }

  protected override _getNative(): IPhysicsShape | null {
    return this._nativeShape;
  }

  protected _destroyNative(): void {
    this._nativeShape?.destroy();
    this._nativeShape = null;
  }

  protected _setIsTrigger(value: boolean): void {
    if (this._isTrigger !== value) {
      this._isTrigger = value;
      this._nativeShape?.setIsTrigger(value);
      this._markAutomaticMassDirty();
    }
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this._destroyNative();
  }

  /** @internal */
  _updateStaticPoseCache(position: Vector3, rotation: Quaternion): boolean {
    const nativePosition = (this._nativeWorldPosition ||= new Vector3());
    const nativeRotation = (this._nativeWorldRotation ||= new Quaternion());
    if (!PhysicsUtils.poseDiffersF32(position, rotation, nativePosition, nativeRotation)) return false;
    nativePosition.copyFrom(position);
    nativeRotation.copyFrom(rotation);
    return true;
  }

  /** @internal */
  _syncShapePose(shape: IPhysicsShape, actorEntity: Entity): boolean {
    const entity = this.entity;
    const position = ShapeCollider._tempPosition.copyFrom(this.center);
    const localRotation = this._getLocalRotation?.();
    const rotation = localRotation
      ? ShapeCollider._tempRotation.copyFrom(localRotation)
      : ShapeCollider._tempRotation.set(0, 0, 0, 1);
    // Carry the local center through the same transforms as a child placed at that point.
    let current = entity;
    while (current !== actorEntity) {
      const transform = current.transform;
      Vector3.transformToVec3(position, transform.localMatrix, position);
      Quaternion.multiply(transform.rotationQuaternion, rotation, rotation);
      current = current.parent!;
    }
    if (PhysicsUtils.hasNonZeroComponents(position)) {
      Vector3.multiply(position, actorEntity.transform.lossyWorldScale, position);
    }
    if (!PhysicsUtils.isValidPose(position, rotation)) return false;

    const nativePosition = this._nativePosition ?? Vector3._zero;
    const nativeRotation = this._nativeRotation ?? ShapeCollider._identityRotation;
    if (PhysicsUtils.poseDiffersF32(position, rotation, nativePosition, nativeRotation)) {
      (this._nativePosition ||= new Vector3()).copyFrom(position);
      (this._nativeRotation ||= new Quaternion()).copyFrom(rotation);
      shape.setLocalPose(position, rotation);
      if (!this._isTrigger) this._markAutomaticMassDirty();
    }
    return true;
  }
}

/** @internal */
export const enum ShapeColliderDirtyFlags {
  ActorPose = 0x1,
  ShapePose = 0x2,
  Geometry = 0x4,
  Owner = 0x8,
  Attachment = 0x10,
  Pose = ActorPose | ShapePose,
  OwnerChanged = Owner | Pose,
  All = OwnerChanged | Geometry | Attachment
}
