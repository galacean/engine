import { ICharacterController, IPhysicsMaterial, IPhysicsShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Engine } from "../../Engine";
import { Entity } from "../../Entity";
import { EntityModifyFlags } from "../../enums/EntityModifyFlags";
import { Layer } from "../../Layer";
import { Transform, TransformModifyFlags } from "../../Transform";
import { OwnerType } from "../enums/OwnerType";
import type { IColliderOwner } from "../interface/IColliderOwner";
import { PhysicsMaterial } from "../PhysicsMaterial";
import { PhysicsUtils } from "../PhysicsUtils";
import { Rigidbody } from "../Rigidbody";

/**
 * A collision shape attached to an Entity.
 * @remarks The nearest {@link Rigidbody} on the Entity or its ancestors owns the shape. Otherwise the scene owns
 * the static shape and it follows its Entity's transform. A disabled Rigidbody keeps its shapes out of simulation and queries.
 * {@link CharacterController} moves independently of Rigidbody ownership.
 *
 * On PhysX, transferring a Collider to another actor silently ends its trigger pairs. Overlaps on the new actor
 * start with `onTriggerEnter` on the next step. Continuing contacts start a new collision pair.
 * @decorator `@dependentComponents(Transform, DependentMode.CheckOnly)`
 */
@dependentComponents(Transform, DependentMode.CheckOnly)
export class Collider extends Component {
  private static readonly _defaultMaterials = new WeakMap<Engine, IPhysicsMaterial>();
  private static _idGenerator = 0;
  private static readonly _defaultContactOffset = 0.02;
  private static readonly _identityRotation = new Quaternion();
  private static readonly _tempPosition = new Vector3();
  private static readonly _tempRotation = new Quaternion();
  private static readonly _tempScale = new Vector3();

  /**
   * @internal
   */
  static _clear(engine: Engine): void {
    const material = Collider._defaultMaterials.get(engine);
    if (material) {
      Collider._defaultMaterials.delete(engine);
      material.destroy();
    }
  }

  protected static _getAbsoluteScale(scale: Vector3): Vector3 {
    return Collider._tempScale.set(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
  }

  /** @internal */
  @ignoreClone
  _id: number;
  /** @internal */
  @ignoreClone
  _dirtyIndex = -1;
  @ignoreClone
  _owner: IColliderOwner | null = null;
  @ignoreClone
  _attachedRigidbody: Rigidbody | null = null;

  /** @internal The native shape, created from the current fields when first needed. */
  @ignoreClone
  _nativeShape: IPhysicsShape | null;
  /** @internal A cached shape can survive removal from its owner. */
  @ignoreClone
  _isShapeAttached = false;
  /** Index of the single collision layer. */
  protected _collisionLayerIndex = 0;
  protected _isTrigger = false;
  /** @internal */
  @ignoreClone
  _dirtyFlags: ColliderDirtyFlags = ColliderDirtyFlags.All;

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

  private _center = new Vector3();
  private _contactOffset = Collider._defaultContactOffset;
  private _material: PhysicsMaterial | null = null;

  /**
   * The owning Rigidbody, even if disabled, or null if there is no owner.
   */
  get attachedRigidbody(): Rigidbody | null {
    return this._findRigidbody();
  }

  /**
   * The center of the Collider in the Entity's local space.
   * @remarks The collider center follows the Entity pose, including offsets under negative scale.
   */
  get center(): Vector3 {
    return this._center;
  }

  set center(value: Vector3) {
    this._center !== value && this._center.copyFrom(value);
  }

  /**
   * Whether this Collider is a trigger, which reports overlaps without a collision response.
   */
  get isTrigger(): boolean {
    return this._isTrigger;
  }

  set isTrigger(value: boolean) {
    this._setIsTrigger(value);
  }

  /**
   * The contact offset in world units.
   * @defaultValue 0.02
   * @remarks For collider shapes, PhysX applies this setting. Other backends may support it only on character controllers.
   * @throws When the value does not round to a positive, normal Float32.
   */
  get contactOffset(): number {
    return this._contactOffset;
  }

  set contactOffset(value: number) {
    if (!PhysicsUtils.isValidPositiveFloat32(value)) {
      throw new Error("Collider contactOffset must round to a positive, normal Float32.");
    }
    if (this._contactOffset !== value) {
      this._contactOffset = value;
      this._getNative()?.setContactOffset?.(value);
    }
  }

  /**
   * The assigned material, or null to use the shared default material.
   * @defaultValue null
   * @remarks Retains an assigned material until replaced or the Collider is destroyed.
   * @throws When the material has been destroyed or belongs to another engine.
   */
  get material(): PhysicsMaterial | null {
    return this._material;
  }

  set material(value: PhysicsMaterial | null) {
    if (this._material !== value) {
      if (value) {
        if (value.destroyed) throw new Error("The physics material has been destroyed.");
        if (value.engine !== this.engine) throw new Error("The physics material belongs to another engine.");
      }
      this._material && this._addResourceReferCount(this._material, -1);
      value && this._addResourceReferCount(value, 1);
      this._material = value;
      this._getNative()?.setMaterial(this._getNativeMaterial());
    }
  }

  /**
   * The Collider's single collision layer, used for simulation filtering and scene queries.
   * @defaultValue `Layer.Layer0`
   * @remarks On PhysX, pairs that still pass the collision matrix continue, and trigger pairs that fail it exit.
   * @throws When assigned a value other than one of `Layer.Layer0` through `Layer.Layer31`.
   */
  get collisionLayer(): Layer {
    // Unsigned shift keeps Layer31 positive
    return ((1 << this._collisionLayerIndex) >>> 0) as Layer;
  }

  set collisionLayer(value: Layer) {
    const index = PhysicsUtils.getLayerIndex(value);
    if (this._collisionLayerIndex !== index) {
      this._collisionLayerIndex = index;
      this._getNative()?.setCollisionLayer(index);
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    PhysicsUtils.requireNativePhysics(entity.engine);
    super(entity);
    this._id = Collider._idGenerator++;

    this._onTransformChanged = this._onTransformChanged.bind(this);
    this._onShapePoseChanged = this._onShapePoseChanged.bind(this);
    entity._updateFlagManager.addListener(this._onTransformChanged);
    this._center._onValueChanged = this._onShapePoseChanged;
  }

  /**
   * Finds the closest point in this Collider's volume.
   * @param point - Point to measure from in world space.
   * @param outClosestPoint - Receives the closest point in world space. Left unchanged if the query fails.
   * @returns Distance in world units, 0 for a point inside or on the Collider, or -1 if the shape is unavailable.
   */
  getClosestPoint(point: Vector3, outClosestPoint: Vector3): number {
    if (!PhysicsUtils.isFiniteVectorF32(point)) {
      console.warn("Collider.getClosestPoint requires a finite point.");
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
    const owner = this._owner!;
    if (owner._ownerType === OwnerType.Rigidbody && (owner as Rigidbody)._bodyIndex === -1) return -1;
    return this._nativeShape!.pointDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    Engine._physicalObjectsMap[this._id] = this;
    this._markDirty(ColliderDirtyFlags.All);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._unRegisterListener();
    this.scene!.physics._removeDirtyCollider(this);
    this._setOwner(null);
    delete Engine._physicalObjectsMap[this._id];
  }

  /** @internal */
  _setOwner(owner: IColliderOwner | null): void {
    const previous = this._owner;
    if (previous === owner) return;

    if (previous) {
      this._detachShape();
      previous._detachCollider(this);
    }
    owner?._attachCollider?.(this);
    this._dirtyFlags |= ColliderDirtyFlags.Attachment;
  }

  /** @internal */
  _sync(): void {
    const transform = this.entity.transform;
    if (!this.entity._isActiveInScene) {
      // Re-arm notifications if the collider is reparented during onDisable.
      void transform.worldMatrix;
      return;
    }

    const previousOwner = this._owner;

    // Update owner
    if (this._dirtyFlags & ColliderDirtyFlags.Owner) {
      this._updateOwner();
      this._dirtyFlags &= ~ColliderDirtyFlags.Owner;
    }

    const owner = this._owner as IColliderOwner;
    const body = owner._ownerType === OwnerType.Rigidbody ? (owner as Rigidbody) : null;
    // Child shapes use local transforms and need the matrix to re-arm world change notifications.
    if (body && body.entity !== this.entity) void transform.worldMatrix;

    if (this._dirtyFlags & ColliderDirtyFlags.Attachment) {
      this._updateAttachment(body, owner !== previousOwner);
      this._dirtyFlags &= ~ColliderDirtyFlags.Attachment;
    }
    if (!this._canAttach) return this._detachShape();

    const previousShape = this._nativeShape;
    let shape = previousShape;
    if (this._dirtyFlags & ColliderDirtyFlags.Geometry) {
      shape = this._syncGeometry?.(previousShape, Collider._getAbsoluteScale(transform.lossyWorldScale)) ?? null;
      if (shape) this._dirtyFlags &= ~ColliderDirtyFlags.Geometry;
    }
    if (!shape) return this._detachShape();

    // Creating a shape above can mark its local pose dirty.
    const flags = this._dirtyFlags;
    let poseValid = true;
    if (!body && flags & ColliderDirtyFlags.ActorPose) {
      poseValid = this.scene!.physics._syncStaticActorPose(this);
    }
    if (poseValid && flags & ColliderDirtyFlags.ShapePose) {
      poseValid = this._syncShapePose(shape, body?.entity ?? this.entity);
    }

    if (poseValid) {
      this._dirtyFlags &= ~ColliderDirtyFlags.Pose;
      const attachedShape = this._isShapeAttached ? previousShape : null;
      if (shape !== attachedShape) owner._attachShape?.(this, shape, attachedShape);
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
    (this._owner as IColliderOwner)._detachShape?.(this, this._nativeShape!);
  }

  /**
   * @internal
   */
  _markDirty(flags: number): void {
    if (flags & ColliderDirtyFlags.Owner) this._unRegisterListener();
    this._dirtyFlags |= flags;
    if (this._phasedActiveInScene) this.scene!.physics._markColliderDirty(this);
  }

  /** @internal Whether the configured geometry supports a non-kinematic Rigidbody. */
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
      this._markDirty(ColliderDirtyFlags.OwnerChanged);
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

  private _onTransformChanged(flags: TransformModifyFlags): void {
    const scaleChanged = flags & TransformModifyFlags.WorldScale;
    // A child can report only WorldMatrix when its world position and rotation are already dirty.
    const poseChanged =
      flags & (TransformModifyFlags.WorldPosition | TransformModifyFlags.WorldQuat) ||
      (!scaleChanged && flags & TransformModifyFlags.WorldMatrix);

    let dirtyFlags = scaleChanged ? ColliderDirtyFlags.Geometry | ColliderDirtyFlags.ShapePose : 0;
    // A shape on the writing Rigidbody's own entity keeps its local pose. Controllers move independently.
    if (poseChanged && (!this._nativeShape || this.scene?.physics._writingBackBody?.entity !== this.entity)) {
      dirtyFlags |= ColliderDirtyFlags.Pose;
    }
    if (dirtyFlags) this._markDirty(dirtyFlags);
  }

  protected _onShapePoseChanged(): void {
    this._markDirty(ColliderDirtyFlags.ShapePose);
  }

  protected _markAutomaticMassDirty(): void {
    const owner = this._owner;
    if (this._isShapeAttached && owner?._ownerType === OwnerType.Rigidbody) {
      (owner as Rigidbody)._markAutomaticMassDirty();
    }
  }

  protected _getLocalRotation?(): Quaternion | null;

  /** Return the reused, updated or new shape, or null if the geometry is invalid. */
  protected _syncGeometry?(shape: IPhysicsShape | null, scale: Vector3): IPhysicsShape | null;

  /** Finalize a new or resized shape. Skip this step when its dimensions are unchanged. */
  protected _commitGeometry<T extends IPhysicsShape>(shape: T): T {
    if (shape !== this._nativeShape) this._initializeNativeShape(shape);
    if (!this._isTrigger) this._markAutomaticMassDirty();
    return shape;
  }

  /**
   * Apply the fields shared by every Collider to a newly created native shape.
   */
  protected _initializeNativeShape<T extends IPhysicsShape>(shape: T): T {
    this._nativePosition?.set(0, 0, 0);
    this._nativeRotation?.set(0, 0, 0, 1);
    // Apply the local pose to the new shape later in this sync, without queuing another pass.
    this._dirtyFlags |= ColliderDirtyFlags.ShapePose;
    if (this._contactOffset !== Collider._defaultContactOffset) shape.setContactOffset?.(this._contactOffset);
    if (this._isTrigger) shape.setIsTrigger(true);
    if (this._collisionLayerIndex !== 0) shape.setCollisionLayer(this._collisionLayerIndex);
    return shape;
  }

  protected _getNative(): IPhysicsShape | ICharacterController | null {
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

  protected _getNativeMaterial(): IPhysicsMaterial {
    if (this._material) {
      const material = this._material._nativeMaterial;
      if (!material) throw new Error("The physics material has been destroyed.");
      return material;
    }
    const engine = this.engine;
    let material = Collider._defaultMaterials.get(engine);
    if (!material) {
      material = engine._nativePhysics!.createPhysicsMaterial(PhysicsMaterial._defaultProperties);
      Collider._defaultMaterials.set(engine, material);
    }
    return material;
  }

  protected override _onDestroy(): void {
    this._center._onValueChanged = null;
    super._onDestroy();
    this.entity._updateFlagManager.removeListener(this._onTransformChanged);
    this._destroyNative();
    this._material && this._addResourceReferCount(this._material, -1);
    this._material = null;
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
    const position = Collider._tempPosition.copyFrom(this._center);
    const localRotation = this._getLocalRotation?.();
    const rotation = localRotation
      ? Collider._tempRotation.copyFrom(localRotation)
      : Collider._tempRotation.set(0, 0, 0, 1);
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
    const nativeRotation = this._nativeRotation ?? Collider._identityRotation;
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
export const enum ColliderDirtyFlags {
  None = 0,
  ActorPose = 0x1,
  ShapePose = 0x2,
  Geometry = 0x4,
  Owner = 0x8,
  Attachment = 0x10,
  Pose = ActorPose | ShapePose,
  OwnerChanged = Owner | Pose,
  All = OwnerChanged | Geometry | Attachment
}
