import { ICharacterController, IPhysicsActor, IPhysicsMaterial, IPhysicsShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Engine } from "../../Engine";
import { Entity } from "../../Entity";
import { Layer } from "../../Layer";
import type { Scene } from "../../Scene";
import { Transform, TransformModifyFlags } from "../../Transform";
import { PhysicsMaterial } from "../PhysicsMaterial";
import { PhysicsUtils } from "../PhysicsUtils";
import { Rigidbody } from "../Rigidbody";

/**
 * A collision shape attached to an Entity.
 * @remarks The nearest {@link Rigidbody} on the Entity or its ancestors owns the shape. With no owner, it is static
 * and follows its Entity's transform. A disabled owner keeps its shapes out of simulation and queries.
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
  /** @internal */
  @ignoreClone
  _attachedBody: Rigidbody | null = null;

  /** The native shape, created from the current fields when first needed. */
  @ignoreClone
  protected _native: IPhysicsShape | null;
  @ignoreClone
  protected _registeredScene: Scene | null;
  /** Index of the single collision layer. */
  protected _collisionLayerIndex = 0;
  @ignoreClone
  protected _geometryDirty = false;
  @ignoreClone
  protected _nativeScale = new Vector3(1, 1, 1);
  protected _isTrigger = false;

  @ignoreClone
  private _dirtyFlags = 0;
  @ignoreClone
  private _attachedActor: IPhysicsActor | null;
  @ignoreClone
  private _watchedAncestors: Entity | Entity[] | null = null;
  @ignoreClone
  private _staticActor: IPhysicsActor | null;
  @ignoreClone
  private _rejectedBodyId = 0;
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

    this._onPoseChanged = this._onPoseChanged.bind(this);
    entity._updateFlagManager.addListener(this._onPoseChanged);
    this._center._onValueChanged = this._onPoseChanged;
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
    this._registeredScene?.physics._syncColliders();
    return this._getVolumeDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  _getVolumeDistance(point: Vector3, outClosestPoint?: Vector3): number {
    // A disabled Rigidbody is unregistered from the scene's enabled bodies but keeps its Colliders attached
    if (!this._attachedActor || this._attachedBody?._bodyIndex === -1) return -1;
    return this._native!.pointDistance(point, outClosestPoint);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    // An earlier onEnable in the same batch can already have destroyed this collider.
    if (this.destroyed) return;
    this._registeredScene = this.scene!;
    Engine._physicalObjectsMap[this._id] = this;
    this._markDirty(ColliderDirtyFlags.Full);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    const scene = this._registeredScene;
    if (!scene) return;
    scene.physics._removeCollider(this);
    this._registeredScene = null;
    delete Engine._physicalObjectsMap[this._id];
  }

  /**
   * @internal
   */
  _sync(): void {
    const flags = this._dirtyFlags;
    this._dirtyFlags = 0;

    const transform = this.entity.transform;
    const needsFullSync = !this._attachedActor || (flags & ColliderDirtyFlags.Full) !== 0;
    let targetBody = this._attachedBody;
    // onDisable can query a shape before the reparenting notification reaches it.
    if (!this.entity._isActiveInScene) {
      if (this._findRigidbody() !== targetBody) return;
    } else if (needsFullSync) {
      targetBody = this._findRigidbody();
    }

    const syncGeometry = needsFullSync || this._geometryDirty;
    if (syncGeometry && targetBody && !targetBody.isKinematic && !this._supportsDynamicBody()) {
      if (this._rejectedBodyId !== targetBody.instanceId) {
        this._rejectedBodyId = targetBody.instanceId;
        console.error(
          `${this.constructor.name}: this geometry cannot belong to a non-kinematic Rigidbody, it is excluded from simulation until the Rigidbody is kinematic.`
        );
      }
      // Rejection skips the world scale read that normally re-arms reparenting notifications.
      void transform.worldMatrix;
      return this._detach();
    }
    this._rejectedBodyId = 0;

    if (this._attachedActor && this._attachedBody !== targetBody) this._detach();
    const previousShape = this._native;
    const shape = syncGeometry
      ? this._syncNativeShape(Collider._getAbsoluteScale(transform.lossyWorldScale))
      : previousShape;
    if (!shape) return this._detach();

    const replaced = shape !== previousShape;
    const syncPose = needsFullSync || replaced || flags & ColliderDirtyFlags.ShapePose;
    let targetActor = this._attachedActor;
    if (targetBody) targetActor ??= targetBody._getNativeActor();
    else if (needsFullSync || flags & ColliderDirtyFlags.ActorPose) targetActor = this._syncStaticActor(transform);
    if (needsFullSync) this._clearStaleAncestors(targetBody?.entity);
    if (!targetActor || (syncPose && !this._syncShapePose(shape, targetBody))) {
      // After detaching, world changes must notify us when the invalid pose recovers.
      void transform.worldMatrix;
      this._detach();
    } else if (!this._attachedActor) {
      targetActor.addShape(shape);
      if (targetBody) targetBody._attachCollider(this);
      else this._registeredScene!.physics._nativePhysicsScene.addActor(targetActor);
      this._attachedActor = targetActor;
      this._attachedBody = targetBody;
    } else if (replaced) {
      targetActor.replaceShape(previousShape!, shape);
    }

    // Detach or replace the old shape before publishing the new one.
    // The Collider owns the new shape even if an invalid pose prevented attachment.
    if (replaced) {
      this._native = shape;
      previousShape?.destroy();
    }
  }

  /**
   * @internal
   */
  _detach(): void {
    this._clearStaleAncestors();
    const actor = this._attachedActor;
    if (actor) {
      actor.removeShape(this._native!);
      const body = this._attachedBody;
      if (body) body._detachCollider(this);
      else this._registeredScene!.physics._nativePhysicsScene.removeActor(actor);
      this._attachedActor = null;
      this._attachedBody = null;
    }
  }

  /**
   * @internal
   */
  _markDirty(flags: number): void {
    this._dirtyFlags |= flags;
    this._registeredScene?.physics._markColliderDirty(this);
  }

  /**
   * @internal
   */
  _nativeSupportsDynamicBody(): boolean {
    return this._supportsDynamicBody();
  }

  /**
   * @internal
   */
  _onBodyDestroyed(): void {
    this._clearStaleAncestors();
    this._attachedActor = null;
    this._attachedBody = null;
    this._markDirty(ColliderDirtyFlags.Full);
  }

  /**
   * @internal
   */
  _findRigidbody(): Rigidbody | null {
    let entity: Entity | null = this.entity;
    while (entity) {
      const body = entity.getComponent(Rigidbody);
      if (body) return body;
      entity = entity.parent;
    }
    return null;
  }

  /**
   * Whether this Collider's declared configuration can belong to a non-kinematic Rigidbody.
   */
  protected _supportsDynamicBody(): boolean {
    return true;
  }

  protected _onPoseChanged(flags?: TransformModifyFlags): void {
    if (flags === undefined) this._markDirty(ColliderDirtyFlags.ShapePose);
    // Reparenting also invalidates world scale.
    else if (flags & TransformModifyFlags.WorldScale) this._markDirty(ColliderDirtyFlags.Full);
    else if (!this._attachedBody) this._markDirty(ColliderDirtyFlags.ActorPose);
    else if (flags & TransformModifyFlags.LocalMatrix && this._attachedBody.entity !== this.entity) {
      this._markDirty(ColliderDirtyFlags.ShapePose);
    }
  }

  protected _setGeometryDirty(): void {
    this._geometryDirty = true;
    this._registeredScene?.physics._markColliderDirty(this);
  }

  protected _getLocalRotation?(): Quaternion | null;

  /**
   * Apply the final scaled geometry, or create the shape when absent.
   * @returns The shape, or null when the geometry is invalid or unsupported.
   */
  protected _syncGeometry?(shape: IPhysicsShape | null, scale: Vector3): IPhysicsShape | null;

  /**
   * Reconcile the native shape with current component fields before attachment and pose sync.
   * @returns The active native shape, or null when the current fields cannot produce one
   */
  protected _syncNativeShape(scale: Vector3): IPhysicsShape | null {
    const previous = this._native;
    if (previous && !this._geometryDirty && !this._scaleChanged(scale)) {
      return previous;
    }
    const shape = this._syncGeometry?.(previous, scale) ?? null;
    if (shape) {
      shape !== previous && this._initializeNativeShape(shape);
      this._nativeScale.copyFrom(scale);
      this._geometryDirty = false;
      if (!this._isTrigger) this._attachedBody?._markMassDirty();
    }
    return shape;
  }

  protected _scaleChanged(scale: Vector3): boolean {
    return PhysicsUtils.differsF32(scale, this._nativeScale);
  }

  /**
   * Apply the fields shared by every Collider to a newly created native shape.
   */
  protected _initializeNativeShape<T extends IPhysicsShape>(shape: T): T {
    this._nativePosition?.set(0, 0, 0);
    this._nativeRotation?.set(0, 0, 0, 1);
    if (this._contactOffset !== Collider._defaultContactOffset) shape.setContactOffset?.(this._contactOffset);
    if (this._isTrigger) shape.setIsTrigger(true);
    if (this._collisionLayerIndex !== 0) shape.setCollisionLayer(this._collisionLayerIndex);
    return shape;
  }

  protected _getNative(): IPhysicsShape | ICharacterController | null {
    return this._native;
  }

  protected _destroyNative(): void {
    this._native?.destroy();
    this._native = null;
  }

  protected _setIsTrigger(value: boolean): void {
    if (this._isTrigger !== value) {
      this._isTrigger = value;
      this._native?.setIsTrigger(value);
      this._attachedBody?._markMassDirty();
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
    // An earlier onDisable can destroy this collider before its scene unregistration runs.
    this._onDisableInScene();
    this.entity._updateFlagManager.removeListener(this._onPoseChanged);
    this._destroyNative();
    this._staticActor?.destroy();
    this._staticActor = null;
    this._material && this._addResourceReferCount(this._material, -1);
    this._material = null;
  }

  private _syncStaticActor(transform: Transform): IPhysicsActor | null {
    const position = transform.worldPosition;
    const rotation = transform.worldRotationQuaternion;
    if (!PhysicsUtils.isValidPose(position, rotation)) return null;
    let actor = this._staticActor;
    if (!actor) {
      this._staticActor = actor = this.engine._nativePhysics!.createStaticActor(position, rotation);
      this._nativeWorldPosition = position.clone();
      this._nativeWorldRotation = rotation.clone();
      return actor;
    }
    const nativePosition = this._nativeWorldPosition;
    const nativeRotation = this._nativeWorldRotation;
    if (PhysicsUtils.poseDiffersF32(position, rotation, nativePosition, nativeRotation)) {
      actor.setWorldTransform(position, rotation);
      nativePosition.copyFrom(position);
      nativeRotation.copyFrom(rotation);
    }
    return actor;
  }

  private _clearStaleAncestors(actor?: Entity): void {
    const watched = this._watchedAncestors;
    if (!watched) return;
    if (Array.isArray(watched)) {
      if (actor) {
        let parent = this.entity.parent;
        let i = 0;
        while (i < watched.length && parent === watched[i]) parent = watched[i++].parent;
        if (i === watched.length && parent === actor) return;
      }
      for (let i = 0; i < watched.length; i++) watched[i]._updateFlagManager.removeListener(this._onPoseChanged);
    } else {
      if (actor && watched === this.entity.parent && watched.parent === actor) return;
      watched._updateFlagManager.removeListener(this._onPoseChanged);
    }
    this._watchedAncestors = null;
  }

  private _syncShapePose(shape: IPhysicsShape, body: Rigidbody | null): boolean {
    const entity = this.entity;
    const actorEntity = body?.entity ?? entity;
    const position = Collider._tempPosition.copyFrom(this._center);
    const localRotation = this._getLocalRotation?.();
    const rotation = localRotation
      ? Collider._tempRotation.copyFrom(localRotation)
      : Collider._tempRotation.set(0, 0, 0, 1);
    // Carry the local center through the same transforms as a child placed at that point.
    const subscribe = !this._watchedAncestors;
    let current = entity;
    while (current !== actorEntity) {
      if (subscribe && current !== entity) {
        current._updateFlagManager.addListener(this._onPoseChanged);
        const watched = this._watchedAncestors;
        if (!watched) this._watchedAncestors = current;
        else if (Array.isArray(watched)) watched.push(current);
        else this._watchedAncestors = [watched, current];
      }
      const transform = current.transform;
      // Reading each local matrix re-arms local notifications up to, but excluding, the body.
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
      if (!this._isTrigger) this._attachedBody?._markMassDirty();
    }
    return true;
  }
}

/** @internal */
export const enum ColliderDirtyFlags {
  ActorPose = 0x1,
  ShapePose = 0x2,
  Full = 0x4
}
