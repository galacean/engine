import { IDynamicActor, IPhysicsShape, RigidbodyConstraints } from "@galacean/engine-design";
import { MathUtil, Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../clone/CloneDecorators";
import type { ICloneHook } from "../clone/ICloneHook";
import { Component } from "../Component";
import { DependentMode, dependentComponents } from "../ComponentsDependencies";
import { Entity } from "../Entity";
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
  private static readonly _invalidInertiaMessage =
    "Rigidbody inertiaTensor must have nonnegative, finite Float32 components. Nonzero values must be normal.";

  // Vector3 notifies after writing, so a failed edit has already changed the vector.
  private static _restoreVector(
    vector: Vector3,
    nativeVector: Vector3 | undefined,
    isValid = PhysicsUtils.isFiniteFloat32,
    defaultValue = 0
  ): void {
    if (nativeVector) {
      PhysicsUtils.copySilent(vector, nativeVector);
      return;
    }

    // Before actor creation, reset only the invalid components.
    const { x, y, z } = vector;
    const restored = Rigidbody._tempVec0.set(
      isValid(x) ? x : defaultValue,
      isValid(y) ? y : defaultValue,
      isValid(z) ? z : defaultValue
    );
    PhysicsUtils.copySilent(vector, restored);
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
  // Whether the last native pose has already been published to the Entity.
  /** @internal */
  @ignoreClone
  _hasSettledPose = false;
  @ignoreClone
  private _massDirty = false;
  @ignoreClone
  private _nativeActor: IDynamicActor | null;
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
   * The linear damping of the Rigidbody. Negative values are clamped to zero.
   * @throws When the value does not fit in a finite Float32.
   */
  get linearDamping(): number {
    return this._linearDamping;
  }

  set linearDamping(value: number) {
    value = PhysicsUtils.clampNonNegativeFloat32(value, "Rigidbody linearDamping");
    if (this._linearDamping !== value) {
      this._linearDamping = value;
      this._nativeActor?.setLinearDamping(value);
    }
  }

  /**
   * The angular damping of the Rigidbody. Negative values are clamped to zero.
   * @throws When the value does not fit in a finite Float32.
   */
  get angularDamping(): number {
    return this._angularDamping;
  }

  set angularDamping(value: number) {
    value = PhysicsUtils.clampNonNegativeFloat32(value, "Rigidbody angularDamping");
    if (this._angularDamping !== value) {
      this._angularDamping = value;
      this._nativeActor?.setAngularDamping(value);
    }
  }

  /**
   * Linear velocity in world space, in world units per second.
   * @remarks Before native actor creation, edits retain their components. Switching motion modes discards pending velocities.
   * @throws When any component is not a finite Float32.
   */
  get linearVelocity(): Vector3 {
    const velocity = (this._linearVelocity ??= this._createVelocity(VelocityType.Linear));
    const actor = this._nativeActor;
    if (actor) PhysicsUtils.copySilent(velocity, actor.getLinearVelocity(Rigidbody._tempVec0));
    return velocity;
  }

  set linearVelocity(value: Vector3) {
    PhysicsUtils.validateFiniteVectorF32(value, "Rigidbody linearVelocity");
    (this._linearVelocity ??= this._createVelocity(VelocityType.Linear)).copyFrom(value);
  }

  /**
   * Angular velocity in world space, in radians per second.
   * @remarks Initial and kinematic velocities follow the same rules as {@link linearVelocity}.
   * @throws When any component is not a finite Float32.
   */
  get angularVelocity(): Vector3 {
    const velocity = (this._angularVelocity ??= this._createVelocity(VelocityType.Angular));
    const actor = this._nativeActor;
    if (actor) PhysicsUtils.copySilent(velocity, actor.getAngularVelocity(Rigidbody._tempVec0));
    return velocity;
  }

  set angularVelocity(value: Vector3) {
    PhysicsUtils.validateFiniteVectorF32(value, "Rigidbody angularVelocity");
    (this._angularVelocity ??= this._createVelocity(VelocityType.Angular)).copyFrom(value);
  }

  /**
   * The mass of the Rigidbody. Zero gives infinite translational mass and uses unit mass for automatic inertia.
   * @throws When the value is neither zero nor a positive normal Float32.
   */
  get mass(): number {
    return this._mass;
  }

  set mass(value: number) {
    if (!PhysicsUtils.isZeroOrPositiveFloat32(value)) {
      throw new Error("Rigidbody mass must be zero or a positive, normal, finite Float32.");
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
   * @remarks Writing disables {@link automaticCenterOfMass}.
   * @throws When any component is not a finite Float32.
   */
  get centerOfMass(): Vector3 {
    this._automaticCenterOfMass && this._readMassProperty(MassProperty.CenterOfMass);
    return (this._centerOfMass ??= this._createMassVector(MassProperty.CenterOfMass));
  }

  set centerOfMass(value: Vector3) {
    PhysicsUtils.validateFiniteVectorF32(value, "Rigidbody centerOfMass");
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
   * @remarks Writing disables {@link automaticInertiaTensor} and applies along the Rigidbody's local axes.
   * Zero locks rotation around the corresponding axis.
   * @throws When a component is neither zero nor a positive normal Float32.
   */
  get inertiaTensor(): Vector3 {
    this._automaticInertiaTensor && this._readMassProperty(MassProperty.InertiaTensor);
    return (this._inertiaTensor ??= this._createMassVector(MassProperty.InertiaTensor));
  }

  set inertiaTensor(value: Vector3) {
    if (!PhysicsUtils.isValidVec3(value, PhysicsUtils.isZeroOrPositiveFloat32)) {
      throw new Error(Rigidbody._invalidInertiaMessage);
    }
    (this._inertiaTensor ??= this._createMassVector(MassProperty.InertiaTensor)).copyFrom(value);
  }

  /**
   * Maximum angular speed in radians per second before solving.
   * @remarks The speed can temporarily exceed the limit as a result of contact or joint solving.
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get maxAngularVelocity(): number {
    return this._maxAngularVelocity;
  }

  set maxAngularVelocity(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody maxAngularVelocity");
    if (this._maxAngularVelocity !== value) {
      this._maxAngularVelocity = value;
      this._nativeActor?.setMaxAngularVelocity(value);
    }
  }

  /**
   * Maximum speed at which the solver separates overlapping bodies, in world units per second.
   * @defaultValue 10
   * @remarks PhysX supports this setting. Backends without it retain the value without applying it.
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get maxDepenetrationVelocity(): number {
    return this._maxDepenetrationVelocity;
  }

  set maxDepenetrationVelocity(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody maxDepenetrationVelocity");
    if (this._maxDepenetrationVelocity !== value) {
      this._maxDepenetrationVelocity = value;
      this._nativeActor?.setMaxDepenetrationVelocity?.(value);
    }
  }

  /**
   * The mass-normalized energy threshold, below which objects start going to sleep.
   * @remarks PhysX supports this setting. Backends without it retain the value without applying it.
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get sleepThreshold(): number {
    return this._sleepThreshold;
  }

  set sleepThreshold(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "Rigidbody sleepThreshold");
    if (value !== this._sleepThreshold) {
      this._sleepThreshold = value;
      this._nativeActor?.setSleepThreshold?.(value);
    }
  }

  /**
   * The number of solver position iterations, clamped to an integer from 1 to 255.
   * @remarks PhysX supports this setting. Backends without it retain the value without applying it.
   * @throws When the value is not finite.
   */
  get solverIterations(): number {
    return this._solverIterations;
  }

  set solverIterations(value: number) {
    if (!Number.isFinite(value)) throw new Error("Rigidbody solverIterations must be finite.");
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
  }

  /**
   * Applies a world-space force at the center of mass.
   * @param force - World-space force.
   * @throws When any component is not a finite Float32.
   */
  applyForce(force: Vector3): void {
    PhysicsUtils.validateFiniteVectorF32(force, "Rigidbody force");
    // The current mass properties convert the force, so pending Collider changes are applied first
    this._getForceActor()?.addForce(force);
  }

  /**
   * Applies a world-space force at a world-space position.
   * @param force - World-space force.
   * @param position - Point in world space where the force is applied.
   * @throws When any component of force or position is not a finite Float32.
   */
  applyForceAtPosition(force: Vector3, position: Vector3): void {
    PhysicsUtils.validateFiniteVectorF32(force, "Rigidbody force");
    PhysicsUtils.validateFiniteVectorF32(position, "Rigidbody position");
    this._getForceActor()?.addForceAtPosition(force, position);
  }

  /**
   * Applies a world-space torque.
   * @param torque - World-space torque.
   * @throws When any component is not a finite Float32.
   */
  applyTorque(torque: Vector3): void {
    PhysicsUtils.validateFiniteVectorF32(torque, "Rigidbody torque");
    this._getForceActor()?.addTorque(torque);
  }

  /**
   * Sets the world-space target position for the next kinematic simulation step, preserving the target rotation.
   * @remarks An unregistered kinematic body ignores the request. Otherwise scene queries use the target
   * immediately, and the Entity's transform advances during simulation.
   * @throws When the body is dynamic.
   */
  move(position: Vector3): void;

  /**
   * Sets the world-space target rotation for the next kinematic simulation step, preserving the target position.
   * @remarks An unregistered kinematic body ignores the request. Otherwise scene queries use the target
   * immediately, and the Entity's transform advances during simulation.
   * @throws When the body is dynamic.
   */
  move(rotation: Quaternion): void;

  /**
   * Sets the world-space target position and rotation for the next kinematic simulation step.
   * @remarks An unregistered kinematic body ignores the request. Otherwise scene queries use the target
   * immediately, and the Entity's transform advances during simulation.
   * @throws When the body is dynamic.
   */
  move(position: Vector3, rotation: Quaternion): void;

  move(positionOrRotation: Vector3 | Quaternion, rotation?: Quaternion): void {
    if (!this._isKinematic) throw new Error("Rigidbody.move requires a kinematic body.");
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
      if (PhysicsUtils.hasNonZeroComponents(linear)) target.linearVelocity = linear;
      const angular = actor ? actor.getAngularVelocity(Rigidbody._tempVec0) : this._angularVelocity;
      if (PhysicsUtils.hasNonZeroComponents(angular)) target.angularVelocity = angular;
    }
    if (!this._automaticCenterOfMass && this._centerOfMass) target.centerOfMass = this._centerOfMass;
    if (!this._automaticInertiaTensor && this._inertiaTensor) target.inertiaTensor = this._inertiaTensor;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    const scene = this.scene!;
    const hadActor = !!this._nativeActor;
    const actor = this._getOrCreateNativeActor();
    // Do not carry a pending transfer into another scene with this actor.
    if (hadActor) {
      const colliders = this._ownedColliders;
      for (let i = colliders.length - 1; i >= 0; i--) {
        if (colliders[i].scene !== scene) colliders[i]._removeShape();
      }
    }
    scene.physics._addRigidbody(this, actor);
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

  /**
   * @internal
   */
  _getOrCreateNativeActor(): IDynamicActor {
    let actor = this._nativeActor;
    if (!actor) {
      const transform = this.entity.transform;
      const position = transform.worldPosition;
      const rotation = transform.worldRotationQuaternion;
      const linear = this._linearVelocity;
      const angular = this._angularVelocity;
      this._nativeActor = actor = this.engine._nativePhysics!.createDynamicActor({
        position,
        rotation,
        isKinematic: this._isKinematic,
        useCCD: this._useCCD,
        useGravity: this._useGravity,
        constraints: this._constraints,
        linearDamping: this._linearDamping,
        angularDamping: this._angularDamping,
        linearVelocity: !this._isKinematic && PhysicsUtils.hasNonZeroComponents(linear) ? linear : undefined,
        angularVelocity: !this._isKinematic && PhysicsUtils.hasNonZeroComponents(angular) ? angular : undefined,
        mass: this._mass,
        centerOfMass: this._automaticCenterOfMass ? undefined : this._centerOfMass,
        inertiaTensor: this._automaticInertiaTensor ? undefined : this._inertiaTensor,
        maxAngularVelocity: this._maxAngularVelocity,
        maxDepenetrationVelocity: this._maxDepenetrationVelocity,
        sleepThreshold: this._sleepThreshold,
        solverIterations: this._solverIterations
      });
      this._lastTransformPosition = position.clone();
      this._lastTransformRotation = rotation.clone();
    }
    return actor;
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
    // Destroying the actor releases all its shapes in one operation.
    if (!this.destroyed) {
      this._nativeActor!.removeShape(shape);
      this._onShapeChanged(collider);
    }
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
    this.scene!.physics._checkBodyOrder(this);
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
    const center = this._automaticCenterOfMass ? null : (this._centerOfMass ?? Vector3._zero);
    const inertia = this._automaticInertiaTensor ? null : (this._inertiaTensor ?? Vector3._one);
    this._massDirty = false;
    let computeAutomatic = center === null || inertia === null;
    // Dynamic actors already exclude kinematic-only geometry when their shapes attach.
    if (computeAutomatic && this._isKinematic) {
      const colliders = this._ownedColliders;
      for (let i = 0, n = colliders.length; i < n; i++) {
        const collider = colliders[i];
        if (!collider.isTrigger && !collider._nativeShapeSupportsDynamicBody()) {
          computeAutomatic = false;
          break;
        }
      }
    }
    if (computeAutomatic) {
      actor.updateMassAndInertia(mass, center, inertia);
    } else {
      actor.setMassProperties(mass);
    }
  }

  protected override _onDestroy(): void {
    if (this._linearVelocity) this._linearVelocity._onValueChanged = null;
    if (this._angularVelocity) this._angularVelocity._onValueChanged = null;
    if (this._centerOfMass) this._centerOfMass._onValueChanged = null;
    if (this._inertiaTensor) this._inertiaTensor._onValueChanged = null;
    super._onDestroy();
    this.entity._updateFlagManager.removeListener(this._onTransformChanged);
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
      if (!PhysicsUtils.isFiniteVectorF32(velocity)) {
        const actor = this._nativeActor;
        const nativeVelocity = angular
          ? actor?.getAngularVelocity(Rigidbody._tempVec0)
          : actor?.getLinearVelocity(Rigidbody._tempVec0);
        Rigidbody._restoreVector(velocity, nativeVelocity);
        const property = angular ? "angularVelocity" : "linearVelocity";
        throw new Error(`Rigidbody ${property} must have finite Float32 components.`);
      }
      if (!this._isKinematic) {
        if (angular) this._nativeActor?.setAngularVelocity(velocity);
        else this._nativeActor?.setLinearVelocity(velocity);
      }
    };
    return velocity;
  }

  private _createMassVector(property: MassProperty): Vector3 {
    const inertia = property === MassProperty.InertiaTensor;
    const vector = inertia ? new Vector3(1, 1, 1) : new Vector3();
    vector._onValueChanged = () => {
      if (inertia) {
        const isValid = PhysicsUtils.isZeroOrPositiveFloat32;
        if (!PhysicsUtils.isValidVec3(vector, isValid)) {
          const nativeInertia = this._nativeActor?.getInertiaTensor(Rigidbody._tempVec0);
          Rigidbody._restoreVector(vector, nativeInertia, isValid, 1);
          throw new Error(Rigidbody._invalidInertiaMessage);
        }
        this._automaticInertiaTensor = false;
        this._nativeActor?.setMassProperties(undefined, undefined, vector);
      } else {
        if (!PhysicsUtils.isFiniteVectorF32(vector)) {
          Rigidbody._restoreVector(vector, this._nativeActor?.getCenterOfMass(Rigidbody._tempVec0));
          throw new Error("Rigidbody centerOfMass must have finite Float32 components.");
        }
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
      for (let parent = this.entity.parent; parent; parent = parent.parent) {
        if (parent === writer.entity) {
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
