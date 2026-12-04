import { ICharacterController, IPhysicsActor, IPhysicsMaterial, IPhysicsShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../clone/CloneDecorators";
import { Component } from "../Component";
import { DependentMode, dependentComponents } from "../ComponentsDependencies";
import { Engine } from "../Engine";
import { Entity } from "../Entity";
import { Layer } from "../Layer";
import type { Scene } from "../Scene";
import { Transform, TransformModifyFlags } from "../Transform";
import { PhysicsMaterial } from "./PhysicsMaterial";
import type { PhysicsScene } from "./PhysicsScene";
import { PhysicsUtils } from "./PhysicsUtils";
import { Rigidbody } from "./Rigidbody";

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

  /** @internal */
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
  /** @internal The Rigidbody whose native actor holds the shape. */
  @ignoreClone
  _attachedBody: Rigidbody | null = null;

  /** The native shape, created from the current fields when first needed. */
  @ignoreClone
  protected _native: IPhysicsShape | null = null;
  @ignoreClone
  protected _registeredScene: Scene | null = null;
  /** Index of the single collision layer. */
  protected _collisionLayerIndex = 0;
  @ignoreClone
  protected _geometryDirty = false;
  @ignoreClone
  protected _nativeScale = new Vector3(1, 1, 1);
  protected _isTrigger = false;

  @ignoreClone
  private _poseOnlyDirty = false;
  @ignoreClone
  private _nativeActor: IPhysicsActor | null = null;
  @ignoreClone
  private _staticActor: IPhysicsActor | null = null;
  @ignoreClone
  private _rejectedBodyId = 0;
  @ignoreClone
  private _nativePosition?: Vector3;
  @ignoreClone
  private _nativeRotation: Quaternion;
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
      this._getNative()?.setContactOffset(value);
    }
  }

  /**
   * The assigned material, or null to use the shared default material.
   * @defaultValue null
   * @remarks Retains an assigned material until replaced or the Collider is destroyed.
   * @throws When the material belongs to another engine.
   */
  get material(): PhysicsMaterial | null {
    return this._material;
  }

  set material(value: PhysicsMaterial | null) {
    if (this._material !== value) {
      if (value && value.engine !== this.engine) {
        throw new Error("The physics material belongs to another engine.");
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
   * @throws When physics is not initialized on the Engine.
   */
  constructor(entity: Entity) {
    if (!entity.engine._physicsInitialized) {
      throw new Error("Physics is not initialized on this Engine.");
    }
    super(entity);
    this._id = Collider._idGenerator++;

    this._markDirty = this._markDirty.bind(this);
    entity._updateFlagManager.addListener(this._markDirty);
    this._center._onValueChanged = this._markDirty;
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
    this._registeredScene?.physics._syncForQuery();
    return this._getVolumeDistance(point, outClosestPoint);
  }

  /**
   * @internal
   * Measures the distance to this Collider's synchronized native shape.
   * @param point - The point in world space
   * @param outClosestPoint - Receives the closest point in world space when available
   * @returns The distance, or -1 when the shape is unavailable
   */
  _getVolumeDistance(point: Vector3, outClosestPoint?: Vector3): number {
    if (!this._isInSimulation()) return -1;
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
    this._markDirty();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    const scene = this._registeredScene;
    if (!scene) return;
    this._registeredScene = null;
    scene.physics._removeCollider(this);
    delete Engine._physicalObjectsMap[this._id];
  }

  /**
   * @internal
   * Reconcile native ownership and pose with the hierarchy. Called by the physics scene before simulation and queries.
   */
  _sync(): void {
    const scene = this._registeredScene!;
    const poseOnly = this._poseOnlyDirty;
    this._poseOnlyDirty = false;
    const transform = this.entity.transform;
    // Reading the world matrix re-arms transform change notifications that are only sent from a clean state
    void transform.worldMatrix;
    // onDisable can query a shape after reparenting, before its former actor releases it.
    if (!this.entity._isActiveInScene && this._findRigidbody() !== this._attachedBody) return;
    if (poseOnly) {
      const body = this._attachedBody;
      const synced = body ? this._syncShapePose(this._native!, body) : this._syncStaticActor(transform) !== null;
      if (!synced) this._detach();
      return;
    }

    const lossyScale = transform.lossyWorldScale;
    const body = this._findRigidbody();
    if (body && !body.isKinematic && !this._supportsDynamicBody()) {
      if (this._rejectedBodyId !== body.instanceId) {
        this._rejectedBodyId = body.instanceId;
        console.error(
          `${this.constructor.name}: this geometry cannot belong to a non-kinematic Rigidbody, it is excluded from simulation until the Rigidbody is kinematic.`
        );
      }
      this._detach();
      return;
    }
    this._rejectedBodyId = 0;

    // Replace geometry only on the actor that owns this Collider in the current hierarchy.
    this._nativeActor && this._attachedBody !== body && this._detach();

    const previousShape = this._native;
    const shape = this._syncNativeShape(Collider._getAbsoluteScale(lossyScale));
    if (!shape) {
      this._detach();
      return;
    }

    const replaced = shape !== previousShape;
    const attachedActor = this._nativeActor;
    const actor = body ? (attachedActor ?? body._getNativeActor()) : this._syncStaticActor(transform);
    if (!actor || !this._syncShapePose(shape, body)) {
      this._detach();
      if (replaced) {
        this._native = shape;
        previousShape?.destroy();
      }
      return;
    }
    if (!attachedActor) {
      actor.addShape(shape);
      body ? body._attachCollider(this) : scene.physics._nativePhysicsScene.addActor(actor);
      this._nativeActor = actor;
      this._attachedBody = body;
    } else if (replaced) {
      actor.replaceShape(previousShape!, shape);
    }
    if (replaced) {
      this._native = shape;
      previousShape?.destroy();
    }
  }

  /**
   * @internal
   * Remove the native shape from its actor. JS fields and material references are kept.
   */
  _detach(physicsScene?: PhysicsScene): void {
    const actor = this._nativeActor;
    if (actor) {
      actor.removeShape(this._native!);
      const body = this._attachedBody;
      if (body) body._detachCollider(this);
      else (physicsScene ?? this._registeredScene!.physics)._nativePhysicsScene.removeActor(actor);
      this._nativeActor = null;
      this._attachedBody = null;
    }
  }

  /**
   * @internal
   * Queue a full sync for collider edits, or just the pose for an attached shape on a rigid transform change.
   */
  _markDirty(transformFlags?: TransformModifyFlags): void {
    if (transformFlags === undefined || transformFlags & TransformModifyFlags.WorldScale) {
      this._poseOnlyDirty = false;
    } else {
      if (this._dirtyIndex !== -1 || this._attachedBody?.entity === this.entity) return;
      this._poseOnlyDirty = !!this._nativeActor;
    }
    this._registeredScene?.physics._markColliderDirty(this);
  }

  /**
   * @internal
   * Whether the currently attached native shape can belong to a non-kinematic Rigidbody.
   */
  _nativeSupportsDynamicBody(): boolean {
    return this._supportsDynamicBody();
  }

  /**
   * @internal
   * Resolve a new owner on the next sync after the Rigidbody releases its shape attachments.
   */
  _onBodyDestroyed(): void {
    this._nativeActor = null;
    this._attachedBody = null;
    this._markDirty();
  }

  /**
   * @internal
   */
  _findRigidbody(): Rigidbody | null {
    for (let entity: Entity | null = this.entity; entity; entity = entity.parent) {
      const body = entity.getComponent(Rigidbody);
      if (body) {
        return body;
      }
    }
    return null;
  }

  protected _isInSimulation(): boolean {
    // A disabled Rigidbody retains its native Collider attachments.
    return this._nativeActor !== null && this._attachedBody?._index !== -1;
  }

  /**
   * Whether this Collider's declared configuration can belong to a non-kinematic Rigidbody.
   */
  protected _supportsDynamicBody(): boolean {
    return true;
  }

  protected _setGeometryDirty(): void {
    this._geometryDirty = true;
    this._markDirty();
  }

  /**
   * Apply the final scaled geometry, or create the shape when absent.
   * @returns The shape, or null when the geometry is invalid or unsupported.
   */
  protected _syncGeometry(_shape: IPhysicsShape | null, _scale: Vector3): IPhysicsShape | null {
    return null;
  }

  /**
   * Reconcile the native shape with current component fields before attachment and pose sync.
   * @returns The active native shape, or null when the current fields cannot produce one
   */
  protected _syncNativeShape(scale: Vector3): IPhysicsShape | null {
    const previous = this._native;
    if (previous && !this._geometryDirty && !this._scaleChanged(scale)) {
      return previous;
    }
    const shape = this._syncGeometry(previous, scale);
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
    if (this._contactOffset !== Collider._defaultContactOffset) shape.setContactOffset(this._contactOffset);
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
    let material = this._material?._nativeMaterial;
    if (!material) {
      const engine = this.engine;
      material = Collider._defaultMaterials.get(engine);
      if (!material) {
        material = Engine._nativePhysics.createPhysicsMaterial(PhysicsMaterial._defaultProperties);
        Collider._defaultMaterials.set(engine, material);
      }
    }
    return material;
  }

  protected override _onDestroy(): void {
    this._center._onValueChanged = null;
    super._onDestroy();
    // An earlier onDisable can destroy this collider before its scene unregistration runs.
    this._onDisableInScene();
    this.entity._updateFlagManager.removeListener(this._markDirty);
    this._destroyNative();
    this._staticActor?.destroy();
    this._staticActor = null;
    this._material && this._addResourceReferCount(this._material, -1);
    this._material = null;
  }

  private _syncStaticActor(transform: Transform): IPhysicsActor | null {
    const position = transform.worldPosition;
    const rotation = transform.worldRotationQuaternion;
    if (!PhysicsUtils.isValidPose(position, rotation)) {
      return null;
    }
    let actor = this._staticActor;
    if (!actor) {
      this._staticActor = actor = Engine._nativePhysics.createStaticActor(position, rotation);
      this._nativeWorldPosition = position.clone();
      this._nativeWorldRotation = rotation.clone();
      return actor;
    }
    const nativePosition = this._nativeWorldPosition;
    const nativeRotation = this._nativeWorldRotation;
    if (
      PhysicsUtils.differsF32(position, nativePosition) ||
      PhysicsUtils.rotationDiffersF32(rotation, nativeRotation)
    ) {
      actor.setWorldTransform(position, rotation);
      nativePosition.copyFrom(position);
      nativeRotation.copyFrom(rotation);
    }
    return actor;
  }

  private _syncShapePose(shape: IPhysicsShape, body: Rigidbody | null): boolean {
    const entity = this.entity;
    const actorEntity = body?.entity ?? entity;
    const position = Collider._tempPosition.copyFrom(this._center);
    const rotation = Collider._tempRotation.set(0, 0, 0, 1);
    // Carry the local center through the same transforms as a child placed at that point.
    for (let current = entity; current !== actorEntity; current = current.parent!) {
      const transform = current.transform;
      Vector3.transformToVec3(position, transform.localMatrix, position);
      Quaternion.multiply(transform.rotationQuaternion, rotation, rotation);
    }
    if (position.x !== 0 || position.y !== 0 || position.z !== 0) {
      Vector3.multiply(position, actorEntity.transform.lossyWorldScale, position);
    }
    if (!PhysicsUtils.isValidPose(position, rotation)) {
      return false;
    }

    const nativePosition = this._nativePosition ?? Vector3._zero;
    const nativeRotation = this._nativeRotation ?? Collider._identityRotation;
    if (
      PhysicsUtils.differsF32(position, nativePosition) ||
      PhysicsUtils.rotationDiffersF32(rotation, nativeRotation)
    ) {
      (this._nativePosition ||= new Vector3()).copyFrom(position);
      (this._nativeRotation ||= new Quaternion()).copyFrom(rotation);
      shape.setLocalPose(position, rotation);
      if (!this._isTrigger) this._attachedBody?._markMassDirty();
    }
    return true;
  }
}
