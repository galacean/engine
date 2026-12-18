import { ICharacterController, IPhysicsMaterial, IPhysicsShape } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Engine } from "../../Engine";
import { Entity } from "../../Entity";
import { Layer } from "../../Layer";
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
  protected static readonly _defaultContactOffset = 0.02;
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
  // Event dispatch uses the last synchronized body, even if the hierarchy has already changed.
  /** @internal */
  @ignoreClone
  _ownerRigidbody: Rigidbody | null = null;
  /** Index of the single collision layer. */
  protected _collisionLayerIndex = 0;

  protected _isTrigger = false;
  private _center = new Vector3();
  private _contactOffset = Collider._defaultContactOffset;
  private _material: PhysicsMaterial | null = null;

  @ignoreClone
  private readonly _transformListener = (flags: TransformModifyFlags): void => this._onTransformChanged(flags);
  @ignoreClone
  protected readonly _poseListener = (): void => this._onPoseChanged();

  /** The nearest Rigidbody in the current hierarchy, or null for static shapes and character controllers. */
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

    entity._updateFlagManager.addListener(this._transformListener);
    this._center._onValueChanged = this._poseListener;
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
    return -1;
  }

  /** @internal A bare Collider has no native geometry to synchronize. */
  _sync(): void {}

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    Engine._physicalObjectsMap[this._id] = this;
    this._queueSync();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this.scene!.physics._removeDirtyCollider(this);
    delete Engine._physicalObjectsMap[this._id];
  }

  protected _queueSync(): void {
    if (this._phasedActiveInScene) this.scene!.physics._markColliderDirty(this);
  }

  protected _findRigidbody(onEntityWithoutBody?: (entity: Entity) => void): Rigidbody | null {
    let entity: Entity | null = this.entity;
    while (entity) {
      const body = entity.getComponent(Rigidbody);
      if (body) return body;
      onEntityWithoutBody?.call(this, entity);
      entity = entity.parent;
    }
    return null;
  }

  protected _setIsTrigger(value: boolean): void {
    this._isTrigger = value;
  }

  protected _onTransformChanged(flags: TransformModifyFlags): void {}

  protected _onPoseChanged(): void {}

  protected _getNative(): IPhysicsShape | ICharacterController | null {
    return null;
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
    this.entity._updateFlagManager.removeListener(this._transformListener);
    this._material && this._addResourceReferCount(this._material, -1);
    this._material = null;
  }
}
