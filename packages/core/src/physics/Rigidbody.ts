import { IDynamicActor, IPhysicsShape, RigidbodyConstraints } from "@galacean/engine-design";
import { MathUtil, Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../clone/CloneDecorators";
import type { ICloneHook } from "../clone/ICloneHook";
import { Component } from "../Component";
import { DependentMode, dependentComponents } from "../ComponentsDependencies";
import { Entity } from "../Entity";
import { EntityHierarchyModifyFlags, EntityModifyFlags } from "../enums/EntityModifyFlags";
import type { Scene } from "../Scene";
import { Transform } from "../Transform";
import { Utils } from "../Utils";
import type { Collider } from "./collider/Collider";
import { EntityPhysicsModifyFlags } from "./enums/EntityPhysicsModifyFlags";
import { type IShapeOwner, ShapeModifyFlags } from "./interface/IShapeOwner";
import type { Joint } from "./joint/Joint";
import { PhysicsUtils } from "./PhysicsUtils";

/**
 * Simulates the motion of an Entity and its compound collision shape.
 * @remarks Each Entity can have one Rigidbody. It owns colliders on its Entity and descendants up to the next
 * Rigidbody. Setting `enabled` to false removes those shapes from simulation and queries while preserving their `enabled` values.
 * Removing it lets the next ancestor Rigidbody take ownership, or makes the shapes static if there is no ancestor body.
 * @decorator `@dependentComponents(Transform, DependentMode.CheckOnly)`
 */
@dependentComponents(Transform, DependentMode.CheckOnly)
export class Rigidbody extends Component implements ICloneHook<Rigidbody>, IShapeOwner {
  private static readonly _tempVec0 = new Vector3();

  private static _onHierarchyChanged(flag: number, entity?: Entity): void {
    const affectsParent =
      flag === EntityModifyFlags.Parent ||
      flag === EntityHierarchyModifyFlags.AncestorParent ||
      flag === EntityPhysicsModifyFlags.AncestorRigidbodyChanged;
    if (!affectsParent || !entity) return;

    const body = entity.getComponent(Rigidbody);
    if (!body || body._bodyIndex === -1) return;
    const scene = entity.scene;
    if (scene) scene.physics._updateParentBody(body);
    else body._parentBody = null;
  }

  // Vector3 notifies after writing, so invalid components can still be present at creation or cloning.
  private static _hasInitialVelocity(value?: Vector3): value is Vector3 {
    return PhysicsUtils.hasNonZeroComponents(value) && PhysicsUtils.isFiniteVectorF32(value);
  }

  private static _isValidInertia(value: Vector3): boolean {
    return PhysicsUtils.isValidVec3(value, PhysicsUtils.isZeroOrPositiveFloat32);
  }

  /** @internal */
  @ignoreClone
  _dirtyIndex = -1;
  /** @internal */
  @ignoreClone
  _massUpdateIndex = -1;
  /** @internal */
  @ignoreClone
  _bodyIndex = -1;
  // Nearest ancestor registered in the same physics scene.
  /** @internal */
  @ignoreClone
  _parentBody: Rigidbody | null = null;
  // Whether the last native pose has already been published to the Entity.
  /** @internal */
  @ignoreClone
  _hasSettledPose = false;
  /** @internal */
  @ignoreClone
  _nativeActor: IDynamicActor | null;
  @ignoreClone
  private _massDirty = false;
  @ignoreClone
  private _ownedColliders: Collider[] = [];
  @ignoreClone
  private _joints: Joint[] | null;
  @ignoreClone
  private _lastTransformPosition: Vector3;
  @ignoreClone
  private _lastTransformRotation: Quaternion;

  private _linearDamping = 0;
  private _angularDamping = 0.05;
  @ignoreClone
  private _linearVelocity?: Vector3;
  @ignoreClone
  private _angularVelocity?: Vector3;
  private _mass = 1.0;
  @ignoreClone
  private _centerOfMass?: Vector3;
  @ignoreClone
  private _inertiaTensor?: Vector3;
  private _maxAngularVelocity = 100;
  private _maxDepenetrationVelocity = 10;
  private _solverIterations = 4;
  private _useGravity = true;
  private _isKinematic = false;
  private _constraints: RigidbodyConstraints = 0;
  private _useCCD = false;
  private _sleepThreshold = 5e-3;
  private _automaticCenterOfMass = true;
  private _automaticInertiaTensor = true;

  /**
   * The linear damping of the Rigidbody. Must be a nonnegative, finite Float32.
   */
  get linearDamping(): number {
    return this._linearDamping;
  }

  set linearDamping(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody linearDamping")) return;
    if (this._linearDamping !== value) {
      this._linearDamping = value;
      this._nativeActor?.setLinearDamping(value);
    }
  }

  /**
   * The angular damping of the Rigidbody. Must be a nonnegative, finite Float32.
   */
  get angularDamping(): number {
    return this._angularDamping;
  }

  set angularDamping(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody angularDamping")) return;
    if (this._angularDamping !== value) {
      this._angularDamping = value;
      this._nativeActor?.setAngularDamping(value);
    }
  }

  /**
   * Linear velocity in world space, in world units per second.
   * @remarks Before native actor creation, edits retain their components. Switching motion modes discards pending velocities.
   * Components must fit in a finite Float32. Invalid edits log an error and leave the simulated value unchanged.
   */
  get linearVelocity(): Vector3 {
    const velocity = (this._linearVelocity ??= this._createVelocity(VelocityType.Linear));
    const actor = this._nativeActor;
    if (actor) PhysicsUtils.copySilent(velocity, actor.getLinearVelocity(Rigidbody._tempVec0));
    return velocity;
  }

  set linearVelocity(value: Vector3) {
    (this._linearVelocity ??= this._createVelocity(VelocityType.Linear)).copyFrom(value);
  }

  /**
   * Angular velocity in world space, in radians per second.
   * @remarks Initial and kinematic velocities follow the same rules as {@link linearVelocity}.
   * Components must fit in a finite Float32. Invalid edits log an error and leave the simulated value unchanged.
   */
  get angularVelocity(): Vector3 {
    const velocity = (this._angularVelocity ??= this._createVelocity(VelocityType.Angular));
    const actor = this._nativeActor;
    if (actor) PhysicsUtils.copySilent(velocity, actor.getAngularVelocity(Rigidbody._tempVec0));
    return velocity;
  }

  set angularVelocity(value: Vector3) {
    (this._angularVelocity ??= this._createVelocity(VelocityType.Angular)).copyFrom(value);
  }

  /**
   * The mass of the Rigidbody. Zero gives infinite translational mass and uses unit mass for automatic inertia.
   * Values other than zero or a positive normal Float32 log an error and leave the mass unchanged.
   */
  get mass(): number {
    return this._mass;
  }

  set mass(value: number) {
    if (!PhysicsUtils.isZeroOrPositiveFloat32(value)) {
      console.error("Rigidbody mass must be zero or a positive normal Float32.");
      return;
    }
    if (this._mass !== value) {
      this._mass = value;
      this._nativeActor && this._markMassDirty();
    }
  }

  /**
   * Whether the center of mass is calculated automatically from the attached Colliders.
   * @remarks Disabling preserves the current value.
   */
  get automaticCenterOfMass(): boolean {
    return this._automaticCenterOfMass;
  }

  set automaticCenterOfMass(value: boolean) {
    if (this._automaticCenterOfMass !== value) {
      if (value) {
        if (this._nativeActor) this._markMassDirty();
        else PhysicsUtils.copySilent(this._centerOfMass, Vector3._zero);
      } else {
        this._readMassProperty(MassProperty.CenterOfMass);
      }
      this._automaticCenterOfMass = value;
    }
  }

  /**
   * The center of mass relative to the transform's origin.
   * @remarks A valid edit disables {@link automaticCenterOfMass}.
   * Components must fit in a finite Float32. Invalid edits log an error and leave the simulated value unchanged.
   */
  get centerOfMass(): Vector3 {
    this._automaticCenterOfMass && this._readMassProperty(MassProperty.CenterOfMass);
    return (this._centerOfMass ??= this._createMassVector(MassProperty.CenterOfMass));
  }

  set centerOfMass(value: Vector3) {
    (this._centerOfMass ??= this._createMassVector(MassProperty.CenterOfMass)).copyFrom(value);
  }

  /**
   * Whether the inertia tensor is calculated automatically from the attached Colliders and mass.
   * @remarks Disabling preserves the current diagonal values along the Rigidbody's local axes.
   */
  get automaticInertiaTensor(): boolean {
    return this._automaticInertiaTensor;
  }

  set automaticInertiaTensor(value: boolean) {
    if (this._automaticInertiaTensor !== value) {
      if (value) {
        if (this._nativeActor) this._markMassDirty();
        else PhysicsUtils.copySilent(this._inertiaTensor, Vector3._one);
      } else {
        const actor = this._readMassProperty(MassProperty.InertiaTensor);
        // Reapply the diagonal along the body axes instead of the computed principal axes.
        actor?.setMassProperties(undefined, undefined, this._inertiaTensor);
      }
      this._automaticInertiaTensor = value;
    }
  }

  /**
   * The diagonal inertia tensor of mass relative to the center of mass.
   * @remarks A valid edit disables {@link automaticInertiaTensor} and applies along the Rigidbody's local axes.
   * Zero locks rotation around the corresponding axis.
   * Nonzero components must be positive normal Float32 values. Invalid edits log an error and leave the simulated value unchanged.
   */
  get inertiaTensor(): Vector3 {
    this._automaticInertiaTensor && this._readMassProperty(MassProperty.InertiaTensor);
    return (this._inertiaTensor ??= this._createMassVector(MassProperty.InertiaTensor));
  }

  set inertiaTensor(value: Vector3) {
    (this._inertiaTensor ??= this._createMassVector(MassProperty.InertiaTensor)).copyFrom(value);
  }

  /**
   * Maximum angular speed in radians per second before solving.
   * @remarks The speed can temporarily exceed the limit as a result of contact or joint solving.
   * Must be a nonnegative, finite Float32. Invalid values log an error and leave the property unchanged.
   */
  get maxAngularVelocity(): number {
    return this._maxAngularVelocity;
  }

  set maxAngularVelocity(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody maxAngularVelocity")) return;
    if (this._maxAngularVelocity !== value) {
      this._maxAngularVelocity = value;
      this._nativeActor?.setMaxAngularVelocity(value);
    }
  }

  /**
   * Maximum speed at which the solver separates overlapping bodies, in world units per second.
   * @defaultValue 10
   * @remarks PhysX supports this setting. Backends without it retain the value without applying it.
   * Must be a nonnegative, finite Float32. Invalid values log an error and leave the property unchanged.
   */
  get maxDepenetrationVelocity(): number {
    return this._maxDepenetrationVelocity;
  }

  set maxDepenetrationVelocity(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody maxDepenetrationVelocity")) return;
    if (this._maxDepenetrationVelocity !== value) {
      this._maxDepenetrationVelocity = value;
      this._nativeActor?.setMaxDepenetrationVelocity?.(value);
    }
  }

  /**
   * The mass-normalized energy threshold, below which objects start going to sleep.
   * @remarks PhysX supports this setting. Backends without it retain the value without applying it.
   * Must be a nonnegative, finite Float32. Invalid values log an error and leave the property unchanged.
   */
  get sleepThreshold(): number {
    return this._sleepThreshold;
  }

  set sleepThreshold(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody sleepThreshold")) return;
    if (value !== this._sleepThreshold) {
      this._sleepThreshold = value;
      this._nativeActor?.setSleepThreshold?.(value);
    }
  }

  /**
   * The number of solver position iterations, clamped to an integer from 1 to 255.
   * @remarks PhysX supports this setting. Backends without it retain the value without applying it.
   * Non-finite values log an error and leave the property unchanged.
   */
  get solverIterations(): number {
    return this._solverIterations;
  }

  set solverIterations(value: number) {
    if (!PhysicsUtils.validateFinite(value, "Rigidbody solverIterations")) return;
    value = MathUtil.clamp(Math.round(value), 1, 255);
    if (this._solverIterations !== value) {
      this._solverIterations = value;
      this._nativeActor?.setSolverIterations?.(value);
    }
  }

  /**
   * Controls whether gravity affects the Rigidbody.
   */
  get useGravity(): boolean {
    return this._useGravity;
  }

  set useGravity(value: boolean) {
    if (this._useGravity !== value) {
      this._useGravity = value;
      this._nativeActor?.setUseGravity(value);
      if (value) this.wakeUp();
    }
  }

  /**
   * Whether the body follows a target pose instead of responding to forces.
   * @remarks Use {@link move} to set a kinematic target. When changing to dynamic motion, kinematic-only shapes
   * leave simulation and queries until the body becomes kinematic again.
   */
  get isKinematic(): boolean {
    return this._isKinematic;
  }

  set isKinematic(value: boolean) {
    if (this._isKinematic !== value) {
      const actor = this._nativeActor;
      this._hasSettledPose = false;
      if (!value) {
        // Detaching removes the collider from the list before the actor becomes dynamic.
        const colliders = this._ownedColliders;
        for (let i = colliders.length - 1; i >= 0; i--) {
          const collider = colliders[i];
          if (!collider._nativeShapeSupportsDynamicBody()) collider._removeShape();
        }
      }
      actor?.setMotionState(value, this._useCCD);
      this._isKinematic = value;
      this.entity._dispatchModify(EntityPhysicsModifyFlags.RigidbodyIsKinematicChanged, this.entity);
      if (!actor) {
        PhysicsUtils.copySilent(this._linearVelocity, Vector3._zero);
        PhysicsUtils.copySilent(this._angularVelocity, Vector3._zero);
      } else if (!value) {
        const linear = this._linearVelocity;
        const angular = this._angularVelocity;
        if (linear) PhysicsUtils.copySilent(linear, actor.getLinearVelocity(Rigidbody._tempVec0));
        if (angular) PhysicsUtils.copySilent(angular, actor.getAngularVelocity(Rigidbody._tempVec0));
      }
      if (!value) this.wakeUp();
    }
  }

  /**
   * The flags that freeze motion of the Rigidbody.
   */
  get constraints(): RigidbodyConstraints {
    return this._constraints;
  }

  set constraints(value: RigidbodyConstraints) {
    if ((value & RigidbodyConstraints.FreezeAll) !== value) {
      console.error(`Unsupported Rigidbody constraints: ${value}`);
      return;
    }
    const prev = this._constraints;
    if (prev !== value) {
      this._constraints = value;
      this._nativeActor?.setConstraints(value);
      if ((prev & ~value) !== 0) this.wakeUp();
    }
  }

  /**
   * Whether to use continuous collision detection.
   * @defaultValue false
   * @remarks PhysX sweeps linear motion for dynamic bodies and uses speculative contacts for kinematic bodies.
   */
  get useCCD(): boolean {
    return this._useCCD;
  }

  set useCCD(value: boolean) {
    if (this._useCCD !== value) {
      this._useCCD = value;
      this._nativeActor?.setMotionState(this._isKinematic, value);
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    PhysicsUtils.requireNativePhysics(entity.engine);
    if (entity.getComponent(Rigidbody)) throw new Error(`Entity "${entity.name}" already has a Rigidbody.`);
    super(entity);

    this._onTransformChanged = this._onTransformChanged.bind(this);
    entity._updateFlagManager.addListener(this._onTransformChanged);
    entity._registerModifyListener(Rigidbody._onHierarchyChanged);
  }

  /**
   * Applies a world-space force at the center of mass.
   * @param force - World-space force.
   * @remarks If any component does not fit in a finite Float32, the call logs an error and has no effect.
   */
  applyForce(force: Vector3): void {
    if (!PhysicsUtils.validateFiniteVectorF32(force, "Rigidbody force")) return;
    // The current mass properties convert the force, so pending Collider changes are applied first
    this._getForceActor()?.addForce(force);
  }

  /**
   * Applies a world-space force at a world-space position.
   * @param force - World-space force.
   * @param position - Point in world space where the force is applied.
   * @remarks If any component does not fit in a finite Float32, the call logs an error and has no effect.
   */
  applyForceAtPosition(force: Vector3, position: Vector3): void {
    if (!PhysicsUtils.validateFiniteVectorF32(force, "Rigidbody force")) return;
    if (!PhysicsUtils.validateFiniteVectorF32(position, "Rigidbody position")) return;
    this._getForceActor()?.addForceAtPosition(force, position);
  }

  /**
   * Applies a world-space torque.
   * @param torque - World-space torque.
   * @remarks If any component does not fit in a finite Float32, the call logs an error and has no effect.
   */
  applyTorque(torque: Vector3): void {
    if (!PhysicsUtils.validateFiniteVectorF32(torque, "Rigidbody torque")) return;
    this._getForceActor()?.addTorque(torque);
  }

  /**
   * Sets the world-space target position for the next kinematic simulation step, preserving the target rotation.
   * @remarks An unregistered kinematic body ignores the request. Otherwise scene queries use the target
   * immediately, and the Entity's transform advances during simulation.
   * Calling this on a dynamic body logs an error and leaves its motion unchanged.
   */
  move(position: Vector3): void;

  /**
   * Sets the world-space target rotation for the next kinematic simulation step, preserving the target position.
   * @remarks An unregistered kinematic body ignores the request. Otherwise scene queries use the target
   * immediately, and the Entity's transform advances during simulation.
   * Calling this on a dynamic body logs an error and leaves its motion unchanged.
   */
  move(rotation: Quaternion): void;

  /**
   * Sets the world-space target position and rotation for the next kinematic simulation step.
   * @remarks An unregistered kinematic body ignores the request. Otherwise scene queries use the target
   * immediately, and the Entity's transform advances during simulation.
   * Calling this on a dynamic body logs an error and leaves its motion unchanged.
   */
  move(position: Vector3, rotation: Quaternion): void;

  move(positionOrRotation: Vector3 | Quaternion, rotation?: Quaternion): void {
    if (!this._isKinematic) {
      console.error("Rigidbody.move requires isKinematic to be true.");
      return;
    }
    if (this._bodyIndex === -1) return;
    const scene = this.scene!;
    // Teleport pending transform edits first so the move starts from the current pose
    if (this._dirtyIndex !== -1) scene.physics._syncBodyPose(this);
    const actor = this._nativeActor!;
    this._hasSettledPose = false;
    if (rotation) actor.move(<Vector3>positionOrRotation, rotation);
    else if ("w" in positionOrRotation) actor.move(null, positionOrRotation);
    else actor.move(positionOrRotation, null);
  }

  /**
   * Puts an active dynamic body to sleep and clears its linear and angular velocity.
   * @remarks For an unregistered body, velocities are cleared immediately without deferring sleep.
   * Call after the body enters the scene (for example in `Script.onStart()`) to avoid component activation order dependencies.
   */
  sleep(): void {
    if (this._isKinematic) return;
    if (this._bodyIndex !== -1) {
      this._getSyncedActor()!.sleep();
    } else {
      const actor = this._nativeActor;
      PhysicsUtils.copySilent(this._linearVelocity, Vector3._zero);
      PhysicsUtils.copySilent(this._angularVelocity, Vector3._zero);
      actor?.setLinearVelocity(Vector3._zero);
      actor?.setAngularVelocity(Vector3._zero);
    }
  }

  /**
   * Returns whether the body is registered in the physics scene and sleeping.
   */
  isSleeping(): boolean {
    return this._bodyIndex !== -1 && this._nativeActor!.isSleeping();
  }

  /**
   * Wakes a dynamic body.
   */
  wakeUp(): void {
    this._hasSettledPose = false;
    if (this._phasedActiveInScene && !this._isKinematic) this._nativeActor?.wakeUp();
  }

  /**
   * @internal
   */
  _onClone(target: Rigidbody): void {
    if (!this._isKinematic) {
      const actor = this._nativeActor;
      const linear = actor ? actor.getLinearVelocity(Rigidbody._tempVec0) : this._linearVelocity;
      if (Rigidbody._hasInitialVelocity(linear)) target.linearVelocity = linear;
      const angular = actor ? actor.getAngularVelocity(Rigidbody._tempVec0) : this._angularVelocity;
      if (Rigidbody._hasInitialVelocity(angular)) target.angularVelocity = angular;
    }
    const center = this._getManualCenterOfMass();
    const inertia = this._getManualInertiaTensor();
    if (center) target.centerOfMass = center;
    if (inertia) target.inertiaTensor = inertia;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    const scene = this.scene!;
    const hadActor = !!this._nativeActor;
    this._getOrCreateNativeActor();
    // Do not carry a pending transfer into another scene with this actor.
    if (hadActor) {
      const colliders = this._ownedColliders;
      for (let i = colliders.length - 1; i >= 0; i--) {
        if (colliders[i].scene !== scene) colliders[i]._removeShape();
      }
    }
    scene.physics._addRigidbody(this);
    this.entity._dispatchModifyToDescendants(EntityPhysicsModifyFlags.AncestorRigidbodyChanged);
    if (this._massDirty) scene.physics._queueMassUpdate(this);
    if (hadActor) this.wakeUp();
    this._syncJoints();
    this.entity._dispatchModify(EntityPhysicsModifyFlags.RigidbodyChanged, this.entity);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._syncJoints();
    this.scene!.physics._removeRigidbody(this);
    this.entity._dispatchModifyToDescendants(EntityPhysicsModifyFlags.AncestorRigidbodyChanged);
  }

  /**
   * @internal
   */
  _getRegisteredActor(scene: Scene): IDynamicActor | null {
    return this._phasedActiveInScene && this.scene === scene ? this._nativeActor : null;
  }

  /**
   * @internal
   */
  _getWorldPose(position: Vector3, rotation: Quaternion): void {
    if (this._dirtyIndex !== -1) this.scene!.physics._syncBodyPose(this);
    this._nativeActor!.getWorldTransform(position, rotation);
  }

  // Check the configured geometry before creating or cooking a shape.
  /**
   * @internal
   */
  _canAttachShape(collider: Collider): boolean {
    return this._isKinematic || collider._supportsDynamicBody();
  }

  /**
   * @internal
   */
  _addShape(collider: Collider, shape: IPhysicsShape, previous: IPhysicsShape | null): void {
    if (previous) return this._nativeActor!.replaceShape(previous, shape);
    this._getOrCreateNativeActor().addShape(shape);
    collider._ownerIndex = this._ownedColliders.push(collider) - 1;
    collider._owner = this;
    this._onShapeChanged(collider);
  }

  /**
   * @internal
   */
  _removeShape(collider: Collider, shape: IPhysicsShape): void {
    this._nativeActor!.removeShape(shape);
    this._onShapeChanged(collider);
    PhysicsUtils.removeIndexed(this._ownedColliders, collider, "_ownerIndex");
    collider._owner = null;
  }

  /**
   * @internal
   */
  _onShapeChanged(collider: Collider, type?: ShapeModifyFlags): void {
    // A trigger contributes no mass, but switching to a trigger removes its previous contribution.
    if (collider.isTrigger && type !== ShapeModifyFlags.IsTrigger) return;
    if (this._automaticCenterOfMass || this._automaticInertiaTensor) this._markMassDirty();
  }

  /**
   * @internal
   */
  _attachJoint(joint: Joint): void {
    (this._joints ||= []).push(joint);
  }

  /**
   * @internal
   */
  _detachJoint(joint: Joint): void {
    this._joints && Utils.removeFromArray(this._joints, joint);
  }

  /**
   * @internal
   */
  _syncPose(): void {
    const transform = this.entity.transform;
    const position = transform.worldPosition;
    const rotation = transform.worldRotationQuaternion;
    const lastPosition = this._lastTransformPosition;
    const lastRotation = this._lastTransformRotation;
    if (!PhysicsUtils.poseDiffersF32(position, rotation, lastPosition, lastRotation)) return;
    this._hasSettledPose = false;
    lastPosition.copyFrom(position);
    lastRotation.copyFrom(rotation);
    this._nativeActor!.setWorldTransform(position, rotation);
  }

  /**
   * @internal
   */
  _writeBack(position: Vector3, rotation: Quaternion, sleeping: boolean): void {
    const transform = this.entity.transform;
    let worldPosition = transform.worldPosition;
    if (PhysicsUtils.differsF32(position, worldPosition)) {
      transform.worldPosition = position;
      // Layout can recompute the position. Read it back so the next edit also triggers a change notification.
      worldPosition = transform.worldPosition;
    }
    this._lastTransformPosition.copyFrom(worldPosition);

    let worldRotation = transform.worldRotationQuaternion;
    if (PhysicsUtils.rotationDiffersF32(rotation, worldRotation)) {
      transform.worldRotationQuaternion = rotation;
      worldRotation = transform.worldRotationQuaternion;
    }
    this._lastTransformRotation.copyFrom(worldRotation);
    this._hasSettledPose = this._isKinematic || sleeping;
  }

  /**
   * @internal
   */
  _syncMass(): void {
    if (!this._massDirty) return;
    const actor = this._nativeActor!;
    const mass = this._mass;
    this._massDirty = false;
    if (!this._automaticCenterOfMass && !this._automaticInertiaTensor) return actor.setMassProperties(mass);

    // Dynamic actors already exclude kinematic-only geometry when their shapes attach.
    if (this._isKinematic) {
      const colliders = this._ownedColliders;
      for (let i = 0, n = colliders.length; i < n; i++) {
        const collider = colliders[i];
        if (!collider.isTrigger && !collider._nativeShapeSupportsDynamicBody()) {
          return actor.setMassProperties(mass);
        }
      }
    }

    // At most one property is manual. Keep its applied value if the last edit failed.
    let center = this._automaticCenterOfMass ? null : (this._centerOfMass ?? Vector3._zero);
    let inertia = this._automaticInertiaTensor ? null : (this._inertiaTensor ?? Vector3._one);
    if (center && !PhysicsUtils.isFiniteVectorF32(center)) center = actor.getCenterOfMass(Rigidbody._tempVec0);
    if (inertia && !Rigidbody._isValidInertia(inertia)) inertia = actor.getInertiaTensor(Rigidbody._tempVec0);
    actor.updateMassAndInertia(mass, center, inertia);
  }

  protected override _onDestroy(): void {
    if (this._linearVelocity) this._linearVelocity._onValueChanged = null;
    if (this._angularVelocity) this._angularVelocity._onValueChanged = null;
    if (this._centerOfMass) this._centerOfMass._onValueChanged = null;
    if (this._inertiaTensor) this._inertiaTensor._onValueChanged = null;
    super._onDestroy();
    this.entity._updateFlagManager.removeListener(this._onTransformChanged);
    this.entity._unRegisterModifyListener(Rigidbody._onHierarchyChanged);
    const joints = this._joints;
    if (joints) {
      this._joints = null;
      for (let i = joints.length - 1; i >= 0; i--) joints[i]._onBodyDestroyed();
    }
    this._nativeActor?.destroy();
    this._nativeActor = null;
    // Reparented colliders can still be attached here until their next sync.
    const colliders = this._ownedColliders;
    while (colliders.length) {
      const collider = colliders.pop()!;
      collider._ownerIndex = -1;
      collider._owner = null;
    }
    this.entity._dispatchModify(EntityPhysicsModifyFlags.RigidbodyChanged, this.entity);
  }

  private _getOrCreateNativeActor(): IDynamicActor {
    if (this._nativeActor) return this._nativeActor;

    const transform = this.entity.transform;
    const position = transform.worldPosition;
    const rotation = transform.worldRotationQuaternion;
    const linear = this._linearVelocity;
    const angular = this._angularVelocity;
    this._nativeActor = this.engine._nativePhysics!.createDynamicActor({
      position,
      rotation,
      isKinematic: this._isKinematic,
      useCCD: this._useCCD,
      useGravity: this._useGravity,
      constraints: this._constraints,
      linearDamping: this._linearDamping,
      angularDamping: this._angularDamping,
      linearVelocity: !this._isKinematic && Rigidbody._hasInitialVelocity(linear) ? linear : undefined,
      angularVelocity: !this._isKinematic && Rigidbody._hasInitialVelocity(angular) ? angular : undefined,
      mass: this._mass,
      centerOfMass: this._getManualCenterOfMass(),
      inertiaTensor: this._getManualInertiaTensor(),
      maxAngularVelocity: this._maxAngularVelocity,
      maxDepenetrationVelocity: this._maxDepenetrationVelocity,
      sleepThreshold: this._sleepThreshold,
      solverIterations: this._solverIterations
    });
    this._lastTransformPosition = position.clone();
    this._lastTransformRotation = rotation.clone();
    return this._nativeActor;
  }

  private _syncJoints(): void {
    const joints = this._joints;
    if (joints) for (let i = joints.length - 1; i >= 0; i--) joints[i]._rebuildNativeJoint();
  }

  private _markMassDirty(): void {
    this._massDirty = true;
    if (this._bodyIndex !== -1) this.scene!.physics._queueMassUpdate(this);
  }

  private _createVelocity(type: VelocityType): Vector3 {
    const angular = type === VelocityType.Angular;
    const velocity = new Vector3();
    velocity._onValueChanged = () => {
      const property = angular ? "Rigidbody angularVelocity" : "Rigidbody linearVelocity";
      if (!PhysicsUtils.validateFiniteVectorF32(velocity, property)) return;
      if (!this._isKinematic) {
        if (angular) this._nativeActor?.setAngularVelocity(velocity);
        else this._nativeActor?.setLinearVelocity(velocity);
      }
    };
    return velocity;
  }

  private _getManualCenterOfMass(): Vector3 | undefined {
    const center = this._centerOfMass;
    if (!this._automaticCenterOfMass && center && PhysicsUtils.isFiniteVectorF32(center)) return center;
  }

  private _getManualInertiaTensor(): Vector3 | undefined {
    const inertia = this._inertiaTensor;
    if (!this._automaticInertiaTensor && inertia && Rigidbody._isValidInertia(inertia)) return inertia;
  }

  private _createMassVector(property: MassProperty): Vector3 {
    const inertia = property === MassProperty.InertiaTensor;
    const vector = inertia ? new Vector3(1, 1, 1) : new Vector3();
    vector._onValueChanged = () => {
      if (inertia) {
        if (!Rigidbody._isValidInertia(vector)) {
          console.error("Rigidbody inertiaTensor components must be zero or positive normal Float32 values.");
          return;
        }
        this._automaticInertiaTensor = false;
        this._nativeActor?.setMassProperties(undefined, undefined, vector);
      } else {
        if (!PhysicsUtils.validateFiniteVectorF32(vector, "Rigidbody centerOfMass")) return;
        this._automaticCenterOfMass = false;
        this._nativeActor?.setMassProperties(undefined, vector);
      }
    };
    return vector;
  }

  /**
   * Read the computed center of mass or inertia tensor silently after flushing pending Collider edits.
   */
  private _readMassProperty(property: MassProperty): IDynamicActor | null {
    const actor = this._getSyncedActor();
    if (!actor) return null;
    if (property === MassProperty.InertiaTensor) {
      this._inertiaTensor ??= this._createMassVector(MassProperty.InertiaTensor);
      PhysicsUtils.copySilent(this._inertiaTensor, actor.getInertiaTensor(Rigidbody._tempVec0));
    } else {
      this._centerOfMass ??= this._createMassVector(MassProperty.CenterOfMass);
      PhysicsUtils.copySilent(this._centerOfMass, actor.getCenterOfMass(Rigidbody._tempVec0));
    }
    return actor;
  }

  /** Apply pending shape changes before computing mass properties. */
  private _getSyncedActor(): IDynamicActor | null {
    if (this.entity._isActiveInScene) {
      this.scene!.physics._syncBodiesAndColliders();
    } else {
      this._detachTransferredColliders();
    }

    if (this._massDirty && this._nativeActor) {
      this._syncMass();
    }
    return this._nativeActor;
  }

  /** A child may have changed owners before the scene could sync its shape. */
  private _detachTransferredColliders(): void {
    const colliders = this._ownedColliders;
    for (let i = colliders.length - 1; i >= 0; i--) {
      const collider = colliders[i];
      if (collider._attachedRigidbody !== this) collider._removeShape();
    }
  }

  private _getForceActor(): IDynamicActor | null {
    return this._bodyIndex !== -1 && !this._isKinematic ? this._getSyncedActor() : null;
  }

  private _onTransformChanged(): void {
    if (this._bodyIndex === -1) return;
    const physics = this.scene!.physics;
    const writer = physics._writingBackBody;
    if (writer === this) return;
    if (writer) {
      for (let parent = this._parentBody; parent; parent = parent._parentBody) {
        if (parent === writer) {
          // The parent's simulated motion invalidated this body's local pose, even if it sleeps.
          this._hasSettledPose = false;
          return;
        }
      }
    }
    if (this._dirtyIndex === -1) physics._markBodyDirty(this);
  }
}

const enum VelocityType {
  Linear,
  Angular
}

const enum MassProperty {
  CenterOfMass,
  InertiaTensor
}
