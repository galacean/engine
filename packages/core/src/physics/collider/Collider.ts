import { ICharacterController, IPhysicsActor, IPhysicsMaterial, IPhysicsShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import type { Engine } from "../../Engine";
import { Entity } from "../../Entity";
import { EntityModifyFlags } from "../../enums/EntityModifyFlags";
import { Layer } from "../../Layer";
import { Transform, TransformModifyFlags, type TransformScaleChange } from "../../Transform";
import { UpdateFlagManager } from "../../UpdateFlagManager";
import { ColliderDirtyFlags } from "../enums/ColliderDirtyFlags";
import { EntityPhysicsModifyFlags } from "../enums/EntityPhysicsModifyFlags";
import { type IShapeOwner, ShapeModifyFlags } from "../interface/IShapeOwner";
import { PhysicsMaterial } from "../PhysicsMaterial";
import { PhysicsScene } from "../PhysicsScene";
import { PhysicsUtils } from "../PhysicsUtils";
import { RigidBody } from "../RigidBody";

/**
 * A collision shape attached to an Entity.
 * @remarks The nearest {@link RigidBody} on the Entity or its ancestors owns the shape. Otherwise the scene owns
 * the static shape and it follows its Entity's transform. A disabled RigidBody keeps its shapes out of simulation and queries.
 * {@link CharacterController} moves independently of RigidBody ownership.
 *
 * Shape dimensions use the absolute scale along each collider axis. Static colliders use {@link Transform.lossyWorldScale}.
 * Turning a RigidBody preserves the dimensions of its attached colliders even when the world scale changes.
 *
 * On PhysX, transferring a Collider to another actor silently ends its trigger pairs. Overlaps on the new actor
 * start with `onTriggerEnter` on the next step. Continuing contacts start a new collision pair.
 * @decorator `@dependentComponents(Transform, DependentMode.CheckOnly)`
 */
@dependentComponents(Transform, DependentMode.CheckOnly)
export class Collider extends Component {
  private static readonly _defaultMaterials = new WeakMap<Engine, IPhysicsMaterial>();
  // Most entities are watched by a single collider. Allocate a set only when paths overlap.
  private static readonly _ownershipObservers = new WeakMap<Entity, Collider | Set<Collider>>();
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

  private static _onEntityModified(flag: number, entity?: Entity): void {
    const affectsOwnership =
      flag === EntityModifyFlags.Parent ||
      flag === EntityPhysicsModifyFlags.RigidBodyChanged ||
      flag === EntityPhysicsModifyFlags.RigidBodyIsKinematicChanged;
    if (!affectsOwnership || !entity) return;

    const observers = Collider._ownershipObservers.get(entity)!;
    if (observers instanceof Set) {
      observers.forEach((collider) => collider._onOwnershipChanged(flag, entity));
    } else {
      observers._onOwnershipChanged(flag, entity);
    }
  }

  /** @internal */
  @ignoreClone
  _id: number;
  /** @internal */
  @ignoreClone
  _dirtyIndex = -1;
  // The hierarchy can change before the next sync moves this collider to its new owner.
  /** @internal */
  @ignoreClone
  _attachedBody: RigidBody | null = null;
  /** @internal */
  @ignoreClone
  _owner: IShapeOwner | null = null;
  /** @internal */
  @ignoreClone
  _ownerIndex = -1;

  // A detached collider can retain its static actor for reuse.
  /** @internal */
  @ignoreClone
  _staticActor?: IPhysicsActor;
  /** @internal */
  @ignoreClone
  _nativeWorldPosition?: Vector3;
  /** @internal */
  @ignoreClone
  _nativeWorldRotation?: Quaternion;

  // The native shape, created from the current fields when first needed.
  /** @internal */
  @ignoreClone
  _nativeShape: IPhysicsShape | null;
  /** @internal */
  @ignoreClone
  _dirtyFlags: ColliderDirtyFlags = ColliderDirtyFlags.None;

  /** Index of the single collision layer. */
  protected _collisionLayerIndex = 0;
  protected _isTrigger = false;

  @ignoreClone
  private _ownershipPath?: Entity[];
  @ignoreClone
  private _nativePosition?: Vector3;
  @ignoreClone
  private _nativeRotation?: Quaternion;

  private _center = new Vector3();
  private _contactOffset = Collider._defaultContactOffset;
  private _material: PhysicsMaterial | null = null;

  /**
   * The RigidBody attached to this active Collider, or null if the Collider is inactive, disabled, or static.
   * @remarks Disabling the owning RigidBody or using an incompatible shape does not clear this reference.
   * Reading this property does not trigger physics synchronization.
   */
  get attachedBody(): RigidBody | null {
    return this._attachedBody;
  }

  /**
   * The center of the Collider in the Entity's local space.
   * @remarks Negative scale mirrors the offset. Rotating a RigidBody preserves the offset in body space.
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
   * Values that do not round to a positive normal Float32 log an error and are ignored.
   */
  get contactOffset(): number {
    return this._contactOffset;
  }

  set contactOffset(value: number) {
    if (!PhysicsUtils.validatePositiveFloat32(value, "Collider contactOffset")) return;
    if (this._contactOffset !== value) {
      this._contactOffset = value;
      this._getNative()?.setContactOffset?.(value);
    }
  }

  /**
   * The assigned material, or null to use the shared default material.
   * @defaultValue null
   * @remarks Retains the assigned material. If it is forcibly destroyed, the next shape creation uses the default material.
   * @throws When the material has been destroyed or belongs to another engine.
   */
  get material(): PhysicsMaterial | null {
    return this._material;
  }

  set material(value: PhysicsMaterial | null) {
    if (value?.destroyed) throw new Error("The physics material has been destroyed.");
    if (this._material === value) return;
    if (value && value.engine !== this.engine) throw new Error("The physics material belongs to another engine.");
    if (this._material) this._addResourceReferCount(this._material, -1);
    if (value) this._addResourceReferCount(value, 1);
    this._material = value;
    this._getNative()?.setMaterial(this._getNativeMaterial());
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

  protected get _transformPoseFlag(): ColliderDirtyFlags {
    return this._attachedBody ? ColliderDirtyFlags.ShapePose : ColliderDirtyFlags.ActorPose;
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
   * @remarks Logs an error if any point component does not fit in a finite Float32.
   * @param point - Point to measure from in world space.
   * @param outClosestPoint - Receives the closest point in world space when the returned distance is nonnegative.
   * Left unchanged on failure.
   * @returns Distance in world units, 0 for a point inside or on the Collider,
   * or -1 if the point is invalid or the shape is unavailable.
   */
  getClosestPoint(point: Vector3, outClosestPoint: Vector3): number {
    if (!PhysicsUtils.validateFiniteVectorF32(point, "The point passed to Collider.getClosestPoint")) return -1;
    if (this._phasedActiveInScene) this.scene!.physics._syncBodiesAndColliders();
    return this._getVolumeDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  _getVolumeDistance(point: Vector3, outClosestPoint?: Vector3): number {
    // A disabled RigidBody leaves the PhysicsScene while keeping its attached Colliders.
    if (!this._owner || this._attachedBody?._bodyIndex === -1) return -1;
    return this._nativeShape!.pointDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this.scene!.engine._collidersById[this._id] = this;
    this._updateAttachedBody();
    this._dirtyFlags = ColliderDirtyFlags.Geometry;
    this._markAttachmentAndPoseDirty();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._unRegisterListener();
    this._attachedBody = null;
    const scene = this.scene!;
    scene.physics._removeDirtyCollider(this);
    this._removeShape();
    delete scene.engine._collidersById[this._id];
  }

  /**
   * @internal
   */
  _sync(): void {
    if (!this.entity._isActiveInScene) return;

    const body = this._attachedBody;
    const attachmentDirty = this._dirtyFlags & ColliderDirtyFlags.Attachment;
    if (body && (attachmentDirty || !this._owner) && !body._canAttachShape(this)) {
      this._removeShape();
      this._dirtyFlags &= ~ColliderDirtyFlags.Attachment;
      if (attachmentDirty) {
        console.error(
          `${this.constructor.name} on "${this.entity.name}" cannot attach to the non-kinematic RigidBody on "${body.entity.name}". ` +
            "The collider is excluded from simulation and queries. Set RigidBody.isKinematic to true or use a convex shape " +
            "(MeshCollider.isConvex = true for meshes)."
        );
      }
      return;
    }

    const targetOwner = body ?? this.scene!.physics;
    if (this._owner && this._owner !== targetOwner) this._removeShape();

    // A zero scale can prevent shape creation. Observe the edit that makes the shape valid again.
    if (body && this.entity !== body.entity) this.entity.transform._observeScaleChanges();
    const previousShape = this._nativeShape;
    let shape = previousShape;
    if (this._dirtyFlags & ColliderDirtyFlags.Geometry) {
      const scale = body ? body._getShapeScale(this.entity) : this.entity.transform.lossyWorldScale;
      shape = this._syncGeometry?.(previousShape, Collider._getAbsoluteScale(scale)) ?? null;
      if (shape) this._dirtyFlags &= ~ColliderDirtyFlags.Geometry;
    }
    if (!shape) return this._removeShape();

    if (this._syncPose(shape, body)) {
      this._dirtyFlags &= ~(ColliderDirtyFlags.Pose | ColliderDirtyFlags.Attachment);
      if (!this._owner) {
        targetOwner._addShape(this, shape, null);
        if (body) PhysicsScene._releaseStaticActor(this);
      } else if (shape !== previousShape) {
        targetOwner._addShape(this, shape, previousShape);
      }
    } else {
      this._removeShape();
    }

    if (shape !== previousShape) {
      this._nativeShape = shape;
      previousShape?.destroy();
    }
  }

  /**
   * @internal
   */
  _removeShape(): void {
    this._owner?._removeShape(this, this._nativeShape!);
    // Invalid geometry or pose can recover on a later edit, even before the first attachment.
    this._dirtyFlags |= ColliderDirtyFlags.Attachment;
  }

  /**
   * @internal
   */
  _markDirty(flags: number): void {
    this._dirtyFlags |= flags;
    if (!this._phasedActiveInScene) return;
    // Keep edits on a rejected shape pending until its attachment can change.
    if (this._attachedBody && !this._owner && !(this._dirtyFlags & ColliderDirtyFlags.Attachment)) return;
    this.scene!.physics._markColliderDirty(this);
  }

  // Whether the configured geometry supports a non-kinematic RigidBody.
  /**
   * @internal
   */
  _supportsDynamicBody(): boolean {
    return true;
  }

  /**
   * @internal
   */
  _nativeShapeSupportsDynamicBody(): boolean {
    return this._supportsDynamicBody();
  }

  /**
   * @internal
   */
  _updateAttachedBody(): void {
    let entity: Entity | null = this.entity;
    let body: RigidBody | null = null;
    while (entity) {
      body = entity.getComponent(RigidBody);
      if (body) break;
      entity = entity.parent;
    }

    this._registerListener(body?.entity);
    this._attachedBody = body;
  }

  /**
   * @internal
   */
  _syncShapePose(shape: IPhysicsShape, actorEntity: Entity): boolean {
    const entity = this.entity;
    const position = Collider._tempPosition.copyFrom(this._center);
    const localRotation = this._getLocalRotation?.();
    const rotation = localRotation
      ? Collider._tempRotation.copyFrom(localRotation)
      : Collider._tempRotation.set(0, 0, 0, 1);
    // Carry the local center through the same transforms as a child placed at that point.
    let current: Entity | null = entity;
    while (current !== actorEntity) {
      // A query during reparenting can still target a RigidBody outside the new parent chain.
      if (!current) return false;
      const transform = current.transform;
      Vector3.transformToVec3(position, transform.localMatrix, position);
      Quaternion.multiply(transform.rotationQuaternion, rotation, rotation);
      current = current.parent;
    }
    if (PhysicsUtils.hasNonZeroComponents(position)) {
      if (this._attachedBody) this._attachedBody._applyScale(position, position);
      else actorEntity.transform._applyWorldScale(position, position);
    }
    if (!PhysicsUtils.isValidPose(position, rotation)) return false;

    const nativePosition = this._nativePosition ?? Vector3._zero;
    const nativeRotation = this._nativeRotation ?? Collider._identityRotation;
    if (PhysicsUtils.poseDiffersF32(position, rotation, nativePosition, nativeRotation)) {
      (this._nativePosition ||= new Vector3()).copyFrom(position);
      (this._nativeRotation ||= new Quaternion()).copyFrom(rotation);
      shape.setLocalPose(position, rotation);
      this._owner?._onShapeChanged?.(this);
    }
    return true;
  }

  protected _onShapePoseChanged(localChange = 0): void {
    let flags = ColliderDirtyFlags.ShapePose;
    // A center edit or a local translation leaves the projected dimensions unchanged.
    if (localChange && this._attachedBody?._hasScaleBasis) flags |= ColliderDirtyFlags.Geometry;
    this._markDirty(flags);
  }

  protected _getLocalRotation?(): Quaternion | null;

  /** Return the reused, updated or new shape, or null if the geometry is invalid. */
  protected _syncGeometry?(shape: IPhysicsShape | null, scale: Vector3): IPhysicsShape | null;

  /** Finalize a new or resized shape. Skip this step when its dimensions are unchanged. */
  protected _commitGeometry<T extends IPhysicsShape>(shape: T): T {
    if (shape !== this._nativeShape) this._initializeNativeShape(shape);
    this._owner?._onShapeChanged?.(this);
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
      this._owner?._onShapeChanged?.(this, ShapeModifyFlags.IsTrigger);
    }
  }

  protected _getNativeMaterial(): IPhysicsMaterial {
    if (this._material) {
      const material = this._material._nativeMaterial;
      if (material) return material;
      console.error(
        `${this.constructor.name} on "${this.entity.name}": the material was destroyed. Using the default physics material.`
      );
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
    PhysicsScene._releaseStaticActor(this);
    this._destroyNative();
    this._material && this._addResourceReferCount(this._material, -1);
    this._material = null;
  }

  private _onOwnershipChanged(flag: number, entity: Entity): void {
    if (flag === EntityPhysicsModifyFlags.RigidBodyIsKinematicChanged) {
      // Retry an excluded shape without reporting the same rejection if the mode changes back.
      if (!this._owner && !this._supportsDynamicBody()) {
        this.scene!.physics._markColliderDirty(this);
      }
      return;
    }

    const previousBody = this._attachedBody;
    // Only skip the cached body. A disabled RigidBody added during onDisable may not be cached yet.
    if (flag === EntityModifyFlags.Parent && entity === previousBody?.entity) return;

    this._updateAttachedBody();
    if (this._attachedBody !== previousBody) {
      // Only a body with its own scale axes can change the dimensions on transfer.
      if (previousBody?._hasScaleBasis || this._attachedBody?._hasScaleBasis) {
        this._dirtyFlags |= ColliderDirtyFlags.Geometry;
      }
      this._markAttachmentAndPoseDirty();
    }
  }

  private _registerListener(bodyEntity?: Entity): void {
    const path = (this._ownershipPath ??= []);
    const previousBodyEntity = this._attachedBody?.entity;
    const ownershipObservers = Collider._ownershipObservers;
    let entity: Entity | null = this.entity;
    let count = 0;
    while (entity) {
      const reused = path[count] === entity;
      if (!reused) {
        // Drop the old suffix before an ancestor can reappear at a different depth.
        if (count < path.length) this._unRegisterListener(count);
        path.push(entity);
        const observers = ownershipObservers.get(entity);
        if (!observers) {
          ownershipObservers.set(entity, this);
          entity._registerModifyListener(Collider._onEntityModified);
        } else if (observers instanceof Set) {
          observers.add(this);
        } else {
          ownershipObservers.set(entity, new Set([observers, this]));
        }
      }

      // A retained node can become or stop being the RigidBody without changing parent.
      const wasListening = reused && !!previousBodyEntity && entity !== previousBodyEntity;
      const shouldListen = !!bodyEntity && entity !== bodyEntity;
      if (shouldListen && !wasListening) {
        (entity._localMatrixUpdateFlagManager ??= new UpdateFlagManager()).addListener(this._onShapePoseChanged);
      } else if (wasListening && !shouldListen) {
        entity._localMatrixUpdateFlagManager!.removeListener(this._onShapePoseChanged);
      }

      count++;
      if (entity === bodyEntity) break;
      entity = entity.parent;
    }
    if (count < path.length) this._unRegisterListener(count);
  }

  private _unRegisterListener(keepCount = 0): void {
    const path = this._ownershipPath;
    if (!path) return;
    const bodyEntity = this._attachedBody?.entity;
    while (path.length > keepCount) {
      const entity = path.pop()!;
      if (bodyEntity && entity !== bodyEntity) {
        entity._localMatrixUpdateFlagManager!.removeListener(this._onShapePoseChanged);
      }
      const observers = Collider._ownershipObservers.get(entity)!;
      if (observers instanceof Set) {
        observers.delete(this);
        if (observers.size) continue;
      }
      Collider._ownershipObservers.delete(entity);
      entity._unRegisterModifyListener(Collider._onEntityModified);
    }
  }

  private _markAttachmentAndPoseDirty(): void {
    // Transform notifies before Parent, so ActorPose may still refer to the previous static owner.
    this._dirtyFlags &= ~ColliderDirtyFlags.ActorPose;
    this._markDirty(ColliderDirtyFlags.Attachment | ColliderDirtyFlags.ShapePose | this._transformPoseFlag);
  }

  private _onTransformChanged(flags: TransformModifyFlags, change?: TransformScaleChange): void {
    if (!this._phasedActiveInScene) return;
    const body = this._attachedBody;
    // A rigid turn can change the projected world scale without changing the shape in body space.
    const scaleChanged = !!change || (!body?._hasScaleBasis && (flags & TransformModifyFlags.WorldScale) !== 0);
    let dirtyFlags = scaleChanged ? ColliderDirtyFlags.Geometry | ColliderDirtyFlags.ShapePose : 0;
    if (
      !body &&
      (flags & (TransformModifyFlags.WorldPosition | TransformModifyFlags.WorldQuat) ||
        (!scaleChanged && flags & TransformModifyFlags.WorldMatrix))
    ) {
      dirtyFlags |= this._transformPoseFlag;
    }
    if (dirtyFlags) this._markDirty(dirtyFlags);
  }

  private _syncPose(shape: IPhysicsShape, body: RigidBody | null): boolean {
    // Creating a shape can mark its local pose dirty during this sync.
    const flags = this._dirtyFlags;
    if (!body && flags & ColliderDirtyFlags.ActorPose) {
      if (!this.scene!.physics._syncStaticActorPose(this)) return false;
    }
    if (flags & ColliderDirtyFlags.ShapePose) {
      return this._syncShapePose(shape, body?.entity ?? this.entity);
    }
    return true;
  }
}
