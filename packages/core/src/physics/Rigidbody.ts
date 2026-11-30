import { ForceMode, IDynamicActor, RigidbodyConstraints } from "@galacean/engine-design";
import { MathUtil, Quaternion, type QuaternionLike, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../clone/CloneDecorators";
import type { ICloneHook } from "../clone/ICloneHook";
import { Component } from "../Component";
import { DependentMode, dependentComponents } from "../ComponentsDependencies";
import { Engine } from "../Engine";
import { Entity } from "../Entity";
import { ActiveChangeFlag } from "../enums/ActiveChangeFlag";
import type { Scene } from "../Scene";
import { Transform } from "../Transform";
import { Utils } from "../Utils";
import { Collider } from "./Collider";
import { PhysicsUtils } from "./PhysicsUtils";
import type { Joint } from "./joint/Joint";

export { ForceMode, RigidbodyConstraints } from "@galacean/engine-design";

/**
 * Simulates the motion of an Entity and its compound collision shape.
 * @remarks Each Entity can have one Rigidbody. It owns colliders on its Entity and descendants up to the next
 * Rigidbody. Setting `enabled` to false removes those shapes from simulation and queries while preserving their `enabled` values.
 * Removing it lets the next ancestor Rigidbody take ownership, or makes the shapes static if there is no ancestor body.
 * @decorator `@dependentComponents(Transform, DependentMode.CheckOnly)`
 */
@dependentComponents(Transform, DependentMode.CheckOnly)
export class Rigidbody extends Component implements ICloneHook<Rigidbody> {
  private static readonly _defaultInertiaRotation = Object.freeze(new Quaternion()) as Quaternion;
  private static readonly _tempPosition = new Vector3();
  private static readonly _tempRotation = new Quaternion();
  private static readonly _tempCenter = new Vector3();
  private static readonly _tempVec0 = new Vector3();
  private static readonly _tempVec1 = new Vector3();
  private static readonly _tempVec2 = new Vector3();
  private static _writingBackTransform: Transform | null = null;

  private static _validateNonNegativeFloat32(value: number, name: string): void {
    if (!(value >= 0 && Number.isFinite(Math.fround(value)))) {
      throw new RangeError(`Rigidbody ${name} must be finite and nonnegative.`);
    }
  }

  private static _validateSpeedLimit(value: number): void {
    if (!(value >= 0 && Number.isFinite(Math.fround(Math.fround(value) ** 2)))) {
      throw new RangeError("Rigidbody speed limit must be nonnegative with a finite Float32 square.");
    }
  }

  private static _hasNonZeroComponents(value: Vector3 | undefined): value is Vector3 {
    return !!value && (value.x !== 0 || value.y !== 0 || value.z !== 0);
  }

  private static _isFiniteVectorF32(value: Vector3): boolean {
    return (
      Number.isFinite(Math.fround(value.x)) &&
      Number.isFinite(Math.fround(value.y)) &&
      Number.isFinite(Math.fround(value.z))
    );
  }

  private static _getWorldCenterOfMass(actor: IDynamicActor, out: Vector3): Vector3 {
    const position = Rigidbody._tempPosition;
    const rotation = Rigidbody._tempRotation;
    const center = Rigidbody._tempCenter;
    actor.getWorldTransform(position, rotation);
    actor.getCenterOfMass(center);
    Vector3.transformByQuat(center, rotation, center);
    Vector3.add(center, position, out);
    return out;
  }

  /** @internal */
  @ignoreClone
  _dirtyIndex = -1;
  /** @internal Index in the scene's mass update queue, or -1 when not queued. */
  @ignoreClone
  _massDirtyIndex = -1;
  /** @internal Index in the physics scene's enabled bodies. */
  @ignoreClone
  _index = -1;
  @ignoreClone
  private _poseSynced = false;
  @ignoreClone
  private _registeredScene: Scene | null = null;
  @ignoreClone
  private _sleepPending = false;
  @ignoreClone
  private _massChanges = MassChanges.None;
  @ignoreClone
  private _nativeActor: IDynamicActor | null = null;
  @ignoreClone
  private _attachedColliders: Collider[] = [];
  @ignoreClone
  private _joints: Joint[] | null = null;
  @ignoreClone
  private _nativePosition: Vector3;
  @ignoreClone
  private _nativeRotation: Quaternion;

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
  @ignoreClone
  private _inertiaTensorRotation = Rigidbody._defaultInertiaRotation;
  private _maxLinearVelocity = 1e16;
  private _maxAngularVelocity = 100;
  private _maxDepenetrationVelocity = 10;
  private _solverIterations = 4;
  private _solverVelocityIterations = 1;
  private _useGravity = true;
  private _isKinematic = false;
  private _constraints: RigidbodyConstraints = 0;
  private _useCCD = false;
  private _sleepThreshold = 5e-3;
  private _automaticCenterOfMass = true;
  private _automaticInertiaTensor = true;

  /**
   * The linear damping of the Rigidbody.
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get linearDamping(): number {
    return this._linearDamping;
  }

  set linearDamping(value: number) {
    Rigidbody._validateNonNegativeFloat32(value, "linearDamping");
    if (this._linearDamping !== value) {
      this._linearDamping = value;
      this._nativeActor?.setLinearDamping(value);
    }
  }

  /**
   * The angular damping of the Rigidbody.
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get angularDamping(): number {
    return this._angularDamping;
  }

  set angularDamping(value: number) {
    Rigidbody._validateNonNegativeFloat32(value, "angularDamping");
    if (this._angularDamping !== value) {
      this._angularDamping = value;
      this._nativeActor?.setAngularDamping(value);
    }
  }

  /**
   * Linear velocity in world space, in world units per second.
   */
  get linearVelocity(): Vector3 {
    const velocity = this._getLinearVelocity();
    const actor = this._nativeActor;
    if (actor) {
      const notify = velocity._onValueChanged;
      velocity._onValueChanged = null;
      actor.getLinearVelocity(velocity);
      velocity._onValueChanged = notify;
    }
    return velocity;
  }

  set linearVelocity(value: Vector3) {
    const velocity = this._getLinearVelocity();
    if (velocity !== value) velocity.copyFrom(value);
  }

  /**
   * Angular velocity in world space, in radians per second.
   */
  get angularVelocity(): Vector3 {
    const velocity = this._getAngularVelocity();
    const actor = this._nativeActor;
    if (actor) {
      const notify = velocity._onValueChanged;
      velocity._onValueChanged = null;
      actor.getAngularVelocity(velocity);
      velocity._onValueChanged = notify;
    }
    return velocity;
  }

  set angularVelocity(value: Vector3) {
    const velocity = this._getAngularVelocity();
    if (velocity !== value) velocity.copyFrom(value);
  }

  /**
   * The mass of the Rigidbody. Zero gives infinite translational mass and uses unit mass for automatic inertia.
   * @throws When the value is neither zero nor a positive normal Float32.
   */
  get mass(): number {
    return this._mass;
  }

  set mass(value: number) {
    if (value !== 0 && !PhysicsUtils.isValidPositiveFloat32(value)) {
      throw new RangeError("Rigidbody mass must be zero or a positive, normal, finite Float32.");
    }
    if (this._mass !== value) {
      this._mass = value;
      this._nativeActor && this._markMassChange(MassChanges.Mass);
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
        this._automaticCenterOfMass = true;
        this._markMassDirty();
      } else {
        this._readComputedCenterOfMass();
        this._automaticCenterOfMass = false;
      }
    }
  }

  /**
   * The center of mass relative to the transform's origin.
   * @remarks Writing disables {@link automaticCenterOfMass}.
   */
  get centerOfMass(): Vector3 {
    this._automaticCenterOfMass && this._readComputedCenterOfMass();
    return this._getCenterOfMass();
  }

  set centerOfMass(value: Vector3) {
    this._getCenterOfMass().copyFrom(value);
  }

  /**
   * Whether the inertia tensor is calculated automatically from the attached Colliders and mass.
   * @remarks Disabling preserves the current value.
   */
  get automaticInertiaTensor(): boolean {
    return this._automaticInertiaTensor;
  }

  set automaticInertiaTensor(value: boolean) {
    if (this._automaticInertiaTensor !== value) {
      if (value) {
        this._automaticInertiaTensor = true;
        this._markMassDirty();
      } else {
        const actor = this._getSyncedActor();
        if (actor) {
          this._readInertiaTensor(actor);
          this._readInertiaTensorRotation(actor);
        }
        this._automaticInertiaTensor = false;
      }
    }
  }

  /**
   * The diagonal inertia tensor of mass relative to the center of mass.
   * @remarks Writing disables {@link automaticInertiaTensor}.
   */
  get inertiaTensor(): Vector3 {
    if (this._automaticInertiaTensor) {
      const actor = this._getSyncedActor();
      actor && this._readInertiaTensor(actor);
    }
    return this._getInertiaTensor();
  }

  set inertiaTensor(value: Vector3) {
    this._getInertiaTensor().copyFrom(value);
  }

  /**
   * A read-only snapshot of the inertia tensor's principal-axis rotation relative to the body.
   * @remarks Assign a complete rotation to normalize and disable {@link automaticInertiaTensor}.
   * @throws When the rotation is not finite or has zero length.
   */
  get inertiaTensorRotation(): Readonly<QuaternionLike> {
    if (this._automaticInertiaTensor) {
      const actor = this._getSyncedActor();
      actor && this._readInertiaTensorRotation(actor);
    }
    return this._inertiaTensorRotation;
  }

  set inertiaTensorRotation(value: Readonly<QuaternionLike>) {
    this._setInertiaTensorRotation(value);
  }

  /**
   * Maximum linear speed in world units per second before solving.
   * @defaultValue 1e16
   * @remarks The speed can temporarily exceed the limit as a result of contact or joint solving.
   * @throws When assigned a negative limit or one whose square exceeds Float32 range.
   */
  get maxLinearVelocity(): number {
    return this._maxLinearVelocity;
  }

  set maxLinearVelocity(value: number) {
    Rigidbody._validateSpeedLimit(value);
    if (this._maxLinearVelocity !== value) {
      this._maxLinearVelocity = value;
      this._nativeActor?.setMaxLinearVelocity(value);
    }
  }

  /**
   * Maximum angular speed in radians per second before solving.
   * @remarks The speed can temporarily exceed the limit as a result of contact or joint solving.
   * @throws When assigned a negative limit or one whose square exceeds Float32 range.
   */
  get maxAngularVelocity(): number {
    return this._maxAngularVelocity;
  }

  set maxAngularVelocity(value: number) {
    Rigidbody._validateSpeedLimit(value);
    if (this._maxAngularVelocity !== value) {
      this._maxAngularVelocity = value;
      this._nativeActor?.setMaxAngularVelocity(value);
    }
  }

  /**
   * Maximum speed at which the solver separates overlapping bodies, in world units per second.
   * @defaultValue 10
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get maxDepenetrationVelocity(): number {
    return this._maxDepenetrationVelocity;
  }

  set maxDepenetrationVelocity(value: number) {
    Rigidbody._validateNonNegativeFloat32(value, "maxDepenetrationVelocity");
    if (this._maxDepenetrationVelocity !== value) {
      this._maxDepenetrationVelocity = value;
      this._nativeActor?.setMaxDepenetrationVelocity(value);
    }
  }

  /**
   * The mass-normalized energy threshold, below which objects start going to sleep.
   * @throws When assigned a negative or non-finite Float32 value.
   */
  get sleepThreshold(): number {
    return this._sleepThreshold;
  }

  set sleepThreshold(value: number) {
    Rigidbody._validateNonNegativeFloat32(value, "sleepThreshold");
    if (value !== this._sleepThreshold) {
      this._sleepThreshold = value;
      this._nativeActor?.setSleepThreshold(value);
    }
  }

  /**
   * The number of solver position iterations, clamped to an integer from 1 to 255.
   * @throws When the value is not finite.
   */
  get solverIterations(): number {
    return this._solverIterations;
  }

  set solverIterations(value: number) {
    if (!Number.isFinite(value)) {
      throw new Error("Rigidbody solverIterations must be finite.");
    }
    value = MathUtil.clamp(Math.round(value), 1, 255);
    if (this._solverIterations !== value) {
      this._solverIterations = value;
      this._nativeActor?.setSolverIterations(value, this._solverVelocityIterations);
    }
  }

  /**
   * The number of solver velocity iterations, clamped to an integer from 1 to 255.
   * @defaultValue 1
   * @throws When the value is not finite.
   */
  get solverVelocityIterations(): number {
    return this._solverVelocityIterations;
  }

  set solverVelocityIterations(value: number) {
    if (!Number.isFinite(value)) {
      throw new Error("Rigidbody solverVelocityIterations must be finite.");
    }
    value = MathUtil.clamp(Math.round(value), 1, 255);
    if (this._solverVelocityIterations !== value) {
      this._solverVelocityIterations = value;
      this._nativeActor?.setSolverIterations(this._solverIterations, value);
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
      value && this._wakeNative();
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
      this._poseSynced = false;
      if (value) {
        this._cancelPendingSleep();
      } else {
        // Detach attached native kinematic-only shapes before clearing eKINEMATIC on the actor
        const colliders = this._attachedColliders;
        for (let i = colliders.length - 1; i >= 0; i--) {
          const collider = colliders[i];
          if (!collider._nativeSupportsDynamicBody()) {
            collider._detach();
            collider._markDirty();
          }
        }
      }
      actor?.setMotionState(value, this._useCCD);
      if (!value) {
        // Refresh retained vectors while their change callbacks still cannot write to the actor.
        const linear = this._linearVelocity;
        const angular = this._angularVelocity;
        if (linear) actor ? actor.getLinearVelocity(linear) : linear.set(0, 0, 0);
        if (angular) actor ? actor.getAngularVelocity(angular) : angular.set(0, 0, 0);
      }
      this._isKinematic = value;
      if (!value) this._wakeNative();
      // Revisit the hierarchy so excluded shapes rejoin on kinematic or re-evaluate dynamic constraints.
      this._markCollidersDirty();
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
      (prev & ~value) !== 0 && this._wakeNative();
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
   * @throws When physics is not initialized on the Engine or the Entity already has a Rigidbody.
   */
  constructor(entity: Entity) {
    if (!entity.engine._physicsInitialized) {
      throw new Error("Physics is not initialized on this Engine.");
    }
    if (entity.getComponent(Rigidbody)) {
      throw new Error(`Entity "${entity.name}" already has a Rigidbody.`);
    }
    super(entity);

    this._onTransformChanged = this._onTransformChanged.bind(this);
    entity._updateFlagManager.addListener(this._onTransformChanged);
  }

  /**
   * Sets mass from the volume of the currently attached solid Colliders.
   * @param density - Mass per cubic world unit. Must be a positive normal Float32.
   * @returns Whether the registered body produced valid mass properties and accepted the mass.
   * @remarks Recomputes automatic mass properties and preserves manual center of mass and inertia.
   * Missing or unsupported volume leaves mass unchanged. Later geometry edits keep the resulting mass.
   * @throws When density is not a positive normal Float32.
   */
  setDensity(density: number): boolean {
    if (!PhysicsUtils.isValidPositiveFloat32(density)) {
      throw new RangeError("Rigidbody density must be a positive, normal, finite Float32.");
    }
    const scene = this._registeredScene;
    if (!scene) return false;
    scene.physics._syncColliders(false);
    const mass = this._nativeActor!.setDensity(density, this._automaticCenterOfMass, this._automaticInertiaTensor);
    if (mass === 0) return false;
    this._mass = mass;
    this._massChanges = MassChanges.None;
    return true;
  }

  /**
   * Writes the world-space position of the center of mass to `out`.
   * @remarks Uses the simulated pose while registered in a physics scene and the Entity pose otherwise.
   * @returns The output vector.
   */
  getWorldCenterOfMass(out: Vector3): Vector3 {
    if (this._registeredScene) return Rigidbody._getWorldCenterOfMass(this._getSyncedActor()!, out);
    const transform = this.entity.transform;
    const center = Rigidbody._tempCenter;
    if (this._automaticCenterOfMass) this._readComputedCenterOfMass();
    Vector3.transformByQuat(this._centerOfMass ?? Vector3._zero, transform.worldRotationQuaternion, center);
    Vector3.add(center, transform.worldPosition, out);
    return out;
  }

  /**
   * Writes the simulated world-space velocity at a world-space point.
   * @param point - Point in world space.
   * @param out - Receives the velocity, or zero before the body has a physics actor.
   * @returns The output vector.
   */
  getPointVelocity(point: Vector3, out: Vector3): Vector3 {
    return this._computePointVelocity(point, out, false);
  }

  /**
   * Writes the simulated world-space velocity at a point in the unscaled local frame of the body.
   * @param point - Point in the body's local frame.
   * @param out - Receives the velocity, or zero before the body has a physics actor.
   * @returns The output vector.
   */
  getRelativePointVelocity(point: Vector3, out: Vector3): Vector3 {
    return this._computePointVelocity(point, out, true);
  }

  /**
   * Applies a world-space force at the center of mass.
   * @param force - Value in the units of the selected mode.
   * @param mode - How the value changes velocity.
   */
  applyForce(force: Vector3, mode: ForceMode = ForceMode.Force): void {
    // The current mass properties convert the force, so pending Collider changes are applied first
    this._getForceActor(force)?.addForce(force, mode);
  }

  /**
   * Applies a world-space force or impulse at a world-space position.
   * @param force - World-space vector in the units of the selected mode.
   * @param position - Point in world space where the force is applied.
   * @param mode - Force or impulse. Defaults to `ForceMode.Force`.
   * @throws When the mode is neither force nor impulse.
   */
  applyForceAtPosition(
    force: Vector3,
    position: Vector3,
    mode: ForceMode.Force | ForceMode.Impulse = ForceMode.Force
  ): void {
    if (mode !== ForceMode.Force && mode !== ForceMode.Impulse) {
      throw new RangeError("applyForceAtPosition requires ForceMode.Force or ForceMode.Impulse.");
    }
    if (Rigidbody._isFiniteVectorF32(position)) {
      this._getForceActor(force)?.addForceAtPosition(force, position, mode === ForceMode.Impulse);
    }
  }

  /**
   * Applies a world-space torque.
   * @param torque - Value in the units of the selected mode.
   * @param mode - How the value changes angular velocity.
   */
  applyTorque(torque: Vector3, mode: ForceMode = ForceMode.Force): void {
    this._getForceActor(torque)?.addTorque(torque, mode);
  }

  /**
   * Applies a force along the body's local axes at its center of mass.
   * @param force - Body-local vector in the units of the selected mode.
   * @param mode - How the value changes velocity. Defaults to `ForceMode.Force`.
   */
  applyRelativeForce(force: Vector3, mode: ForceMode = ForceMode.Force): void {
    const worldForce = Rigidbody._tempVec0;
    this._getForceActor(force, worldForce)?.addForce(worldForce, mode);
  }

  /**
   * Applies a torque around the body's local axes.
   * @param torque - Body-local vector in the units of the selected mode.
   * @param mode - How the value changes angular velocity. Defaults to `ForceMode.Force`.
   */
  applyRelativeTorque(torque: Vector3, mode: ForceMode = ForceMode.Force): void {
    const worldTorque = Rigidbody._tempVec0;
    this._getForceActor(torque, worldTorque)?.addTorque(worldTorque, mode);
  }

  /**
   * Applies a radial force and the resulting torque to an active dynamic body.
   * @param strength - Value at the explosion origin in the units of the selected mode.
   * @param origin - Explosion center in world space.
   * @param radius - Nonnegative radius in world units. Strength falls off linearly to zero at the radius.
   * A radius of zero applies the full strength at any distance.
   * @param upwardOffset - Lowers the apparent origin along world Y for the direction calculation, in world units.
   * @param mode - How the force and torque change the body's velocity. Defaults to `ForceMode.Force`.
   * @remarks Uses the closest Collider surface. If the origin is inside a Collider or no volume is available,
   * the force is applied at the center of mass.
   */
  applyExplosionForce(
    strength: number,
    origin: Vector3,
    radius: number,
    upwardOffset = 0,
    mode: ForceMode = ForceMode.Force
  ): void {
    if (
      this._index === -1 ||
      this._isKinematic ||
      !Number.isFinite(strength) ||
      !Number.isFinite(radius) ||
      radius < 0 ||
      !Number.isFinite(upwardOffset) ||
      !Number.isFinite(origin.x) ||
      !Number.isFinite(origin.y) ||
      !Number.isFinite(origin.z)
    ) {
      return;
    }
    const actor = this._getSyncedActor()!;

    const center = Rigidbody._getWorldCenterOfMass(actor, Rigidbody._tempCenter);
    const surface = Rigidbody._tempVec0;
    const force = Rigidbody._tempVec1;
    const torque = Rigidbody._tempVec2;

    let pointX = center.x;
    let pointY = center.y;
    let pointZ = center.z;
    let closest = Number.MAX_VALUE;
    const colliders = this._attachedColliders;
    for (let i = 0, n = colliders.length; i < n; i++) {
      const distance = colliders[i]._getVolumeDistance(origin, surface);
      if (distance === 0) {
        pointX = center.x;
        pointY = center.y;
        pointZ = center.z;
        break;
      }
      if (distance > 0 && distance < closest) {
        closest = distance;
        pointX = surface.x;
        pointY = surface.y;
        pointZ = surface.z;
      }
    }

    const x = pointX - origin.x;
    const y = pointY - origin.y;
    const z = pointZ - origin.z;
    const xzSquared = x * x + z * z;
    const falloff = radius === 0 ? 1 : 1 - Math.sqrt(xzSquared + y * y) / radius;
    if (falloff <= 0) return;

    const raisedY = y + upwardOffset;
    const length = Math.sqrt(xzSquared + raisedY * raisedY);
    if (length === 0) return;

    const scale = (strength * falloff) / length;
    force.set(x * scale, raisedY * scale, z * scale);
    surface.set(pointX - center.x, pointY - center.y, pointZ - center.z);
    Vector3.cross(surface, force, torque);
    if (!Rigidbody._isFiniteVectorF32(force) || !Rigidbody._isFiniteVectorF32(torque)) return;

    this._cancelPendingSleep();
    actor.addForce(force, mode);
    actor.addTorque(torque, mode);
  }

  /**
   * Sets the world-space target position for the next kinematic simulation step, preserving the target rotation.
   * @remarks The target is used for scene queries immediately. The Entity's transform advances during simulation.
   * @throws When the body is dynamic.
   */
  move(position: Vector3): void;

  /**
   * Sets the world-space target rotation for the next kinematic simulation step, preserving the target position.
   * @remarks Requires an active kinematic Rigidbody.
   * @throws When the body is dynamic.
   */
  move(rotation: Quaternion): void;

  /**
   * Sets the world-space target position and rotation for the next kinematic simulation step.
   * @remarks Requires an active kinematic Rigidbody.
   * @throws When the body is dynamic.
   */
  move(position: Vector3, rotation: Quaternion): void;

  move(positionOrRotation: Vector3 | Quaternion, rotation?: Quaternion): void {
    if (!this._isKinematic) throw new Error("Rigidbody.move requires a kinematic body.");
    if (this._index === -1) return;
    // Teleport pending transform edits first so the move starts from the current pose
    const actor = this._getSyncedActor()!;
    this._poseSynced = false;
    if (rotation) actor.move(<Vector3>positionOrRotation, rotation);
    else if ("w" in positionOrRotation) actor.move(null, positionOrRotation);
    else actor.move(positionOrRotation, null);
  }

  /**
   * Puts an active dynamic body to sleep.
   * @remarks A request before registration in a scene applies before the first simulation step after registration.
   */
  sleep(): void {
    if (this._isKinematic) return;
    const scene = this._registeredScene;
    if (!scene) {
      this._sleepPending = true;
    } else {
      this._cancelPendingSleep();
      this._getSyncedActor()!.sleep();
    }
  }

  /**
   * Returns whether the body is registered in the physics scene and sleeping.
   */
  isSleeping(): boolean {
    return this._index !== -1 && this._nativeActor!.isSleeping();
  }

  /**
   * Wakes a dynamic body and cancels a pending sleep request.
   */
  wakeUp(): void {
    this._cancelPendingSleep();
    this._wakeNative();
  }

  /** @internal Wakes the native actor while preserving an explicit sleep request for activation. */
  _wakeNative(): void {
    this._poseSynced = false;
    if (this._index !== -1 && !this._isKinematic) {
      this._nativeActor!.wakeUp();
    }
  }

  /**
   * @internal
   * @inheritDoc
   */
  _onClone(target: Rigidbody): void {
    const actor = this._nativeActor;
    const linear = this._linearVelocity ? this.linearVelocity : actor?.getLinearVelocity(Rigidbody._tempVec0);
    const angular = this._angularVelocity ? this.angularVelocity : actor?.getAngularVelocity(Rigidbody._tempVec1);
    if (Rigidbody._hasNonZeroComponents(linear)) target.linearVelocity = linear;
    if (Rigidbody._hasNonZeroComponents(angular)) target.angularVelocity = angular;
    if (!this._automaticCenterOfMass && this._centerOfMass) target.centerOfMass = this._centerOfMass;
    if (!this._automaticInertiaTensor) {
      if (this._inertiaTensor) target.inertiaTensor = this._inertiaTensor;
      target.inertiaTensorRotation = this._inertiaTensorRotation;
    }
    target._sleepPending = this._sleepPending;
  }

  /**
   * @internal
   */
  override _setActive(value: boolean, activeChangeFlag: ActiveChangeFlag): void {
    if (value && activeChangeFlag === ActiveChangeFlag.All && !this.enabled) {
      // Adding a disabled body changes ownership without registering an actor.
      this._markCollidersDirty();
    }
    super._setActive(value, activeChangeFlag);
  }

  /** @internal */
  override _onEnableInScene(): void {
    // An earlier onEnable in the same activation batch can destroy this body.
    if (this.destroyed) return;
    const scene = this.scene!;
    const hadActor = this._nativeActor !== null;
    const actor = this._getNativeActor();
    this._detachOrphanedColliders();
    scene.physics._addRigidbody(this, actor);
    this._registeredScene = scene;
    this._poseSynced = false;
    if (this._massChanges) scene.physics._queueMassUpdate(this);
    if (this._sleepPending) scene.physics._scheduleSleep(this, true);
    else if (hadActor) this._wakeNative();
    this._syncJoints();
    this._markCollidersDirty();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    const scene = this._registeredScene;
    if (!scene) return;
    this._registeredScene = null;
    this._sleepPending && scene.physics._scheduleSleep(this, false);
    this._syncJoints();
    if (!this.destroyed) this._detachOrphanedColliders();
    scene.physics._removeRigidbody(this);
  }

  /** @internal */
  _getRegisteredActor(scene: Scene): IDynamicActor | null {
    return this._registeredScene === scene ? this._nativeActor : null;
  }

  /** @internal Returns the registered actor with any pending Transform pose applied. */
  _getActorWithCurrentPose(): IDynamicActor | null {
    if (!this._registeredScene) return null;
    if (this._dirtyIndex !== -1) this._syncPose();
    return this._nativeActor;
  }

  /**
   * @internal
   * The native actor, created from the current fields and world pose on first use.
   */
  _getNativeActor(): IDynamicActor {
    let actor = this._nativeActor;
    if (!actor) {
      const transform = this.entity.transform;
      const position = transform.worldPosition;
      const rotation = transform.worldRotationQuaternion;
      this._nativeActor = actor = Engine._nativePhysics.createDynamicActor(position, rotation);
      this._nativePosition = position.clone();
      this._nativeRotation = rotation.clone();

      // Non-convex triangle meshes require a kinematic native actor before attachment.
      const kinematic = this._isKinematic;
      if (kinematic || this._useCCD) actor.setMotionState(kinematic, this._useCCD);
      if (this._linearDamping !== 0) actor.setLinearDamping(this._linearDamping);
      if (this._angularDamping !== 0.05) actor.setAngularDamping(this._angularDamping);
      if (!kinematic) {
        const linear = this._linearVelocity;
        const angular = this._angularVelocity;
        if (Rigidbody._hasNonZeroComponents(linear)) actor.setLinearVelocity(linear);
        if (Rigidbody._hasNonZeroComponents(angular)) actor.setAngularVelocity(angular);
      }
      const mass = this._mass === 1 ? undefined : this._mass;
      const center = this._automaticCenterOfMass ? undefined : this._centerOfMass;
      const inertia = this._automaticInertiaTensor ? undefined : this._inertiaTensor;
      const inertiaRotation =
        this._automaticInertiaTensor || this._inertiaTensorRotation === Rigidbody._defaultInertiaRotation
          ? undefined
          : this._inertiaTensorRotation;
      if (mass !== undefined || center || inertia || inertiaRotation) {
        actor.setMassProperties(mass, center, inertia, inertiaRotation);
      }
      if (this._maxLinearVelocity !== 1e16) actor.setMaxLinearVelocity(this._maxLinearVelocity);
      if (this._maxAngularVelocity !== 100) actor.setMaxAngularVelocity(this._maxAngularVelocity);
      actor.setMaxDepenetrationVelocity(this._maxDepenetrationVelocity);
      if (this._sleepThreshold !== 5e-3) actor.setSleepThreshold(this._sleepThreshold);
      if (this._solverIterations !== 4 || this._solverVelocityIterations !== 1) {
        actor.setSolverIterations(this._solverIterations, this._solverVelocityIterations);
      }
      if (!this._useGravity) actor.setUseGravity(false);
      if (this._constraints !== 0) actor.setConstraints(this._constraints);
    }
    return actor;
  }

  /**
   * @internal
   */
  _attachCollider(collider: Collider): void {
    this._attachedColliders.push(collider);
    if (!collider.isTrigger) this._markMassDirty();
  }

  /**
   * @internal
   */
  _detachCollider(collider: Collider): void {
    if (Utils.removeFromArray(this._attachedColliders, collider) && !collider.isTrigger) this._markMassDirty();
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
   * Recompute automatic mass properties before the next simulation step or mass-dependent access.
   */
  _markMassDirty(): void {
    if (this._automaticCenterOfMass || this._automaticInertiaTensor) this._markMassChange(MassChanges.Geometry);
  }

  /**
   * @internal
   * Teleport the native actor to the Entity's world pose when it changed.
   */
  _syncPose(): void {
    const actor = this._nativeActor!;
    this._registeredScene!.physics._checkBodyOrder(this);
    const transform = this.entity.transform;
    // Reading the world matrix re-arms transform change notifications that are only sent from a clean state
    transform.worldMatrix;
    const position = transform.worldPosition;
    const rotation = transform.worldRotationQuaternion;
    const nativePosition = this._nativePosition;
    const nativeRotation = this._nativeRotation;
    if (
      PhysicsUtils.differsF32(position, nativePosition) ||
      PhysicsUtils.rotationDiffersF32(rotation, nativeRotation)
    ) {
      this._poseSynced = false;
      nativePosition.copyFrom(position);
      nativeRotation.copyFrom(rotation);
      actor.setWorldTransform(position, rotation);
    }
  }

  /** @internal Whether this body can be skipped before capturing the step's poses. */
  _hasSettledKinematicPose(): boolean {
    return this._isKinematic && this._poseSynced && this._dirtyIndex === -1;
  }

  /**
   * @internal
   * Write the simulated pose back to the Entity.
   */
  _writeBack(position: Vector3, rotation: Quaternion, poses: Float32Array, offset: number): void {
    const dirty = this._dirtyIndex !== -1;
    const sleeping = poses[offset + 7] !== 0;
    if (!dirty && this._poseSynced && (this._isKinematic || sleeping)) return;

    position.set(poses[offset], poses[offset + 1], poses[offset + 2]);
    rotation.set(poses[offset + 3], poses[offset + 4], poses[offset + 5], poses[offset + 6]);
    if (dirty) {
      // A listener authored our pose after simulation. Compare it with this step's result at the next sync.
      this._nativePosition.copyFrom(position);
      this._nativeRotation.copyFrom(rotation);
      return;
    }
    this._poseSynced = this._isKinematic;

    const transform = this.entity.transform;
    const worldPosition = transform.worldPosition;
    const positionChanged = PhysicsUtils.differsF32(position, worldPosition);
    Rigidbody._writingBackTransform = transform;
    if (positionChanged) transform.worldPosition = position;
    const worldRotation = transform.worldRotationQuaternion;
    const rotationChanged = PhysicsUtils.rotationDiffersF32(rotation, worldRotation);
    if (rotationChanged) transform.worldRotationQuaternion = rotation;
    Rigidbody._writingBackTransform = null;

    // A constrained Transform such as UITransform can publish a different pose from the one the actor supplied.
    const changed = positionChanged || rotationChanged;
    this._nativePosition.copyFrom(changed ? transform.worldPosition : worldPosition);
    this._nativeRotation.copyFrom(changed ? transform.worldRotationQuaternion : worldRotation);
    // Mark the pose settled once the body sleeps, including transforms that constrain the simulated pose.
    if (
      sleeping &&
      !this._isKinematic &&
      (!changed ||
        PhysicsUtils.differsF32(position, this._nativePosition) ||
        PhysicsUtils.rotationDiffersF32(rotation, this._nativeRotation))
    ) {
      // Joint scale changes during earlier Transform publication can wake an endpoint after capture.
      this._poseSynced = this._nativeActor!.isSleeping();
    }
  }

  /**
   * @internal
   * Commit an authored mass change and recompute automatic properties when attached geometry has volume.
   */
  _updateMass(): void {
    const changes = this._massChanges;
    this._massChanges = MassChanges.None;
    if (changes === MassChanges.None) return;
    const actor = this._nativeActor!;
    const mass = this._mass;
    const autoCom = this._automaticCenterOfMass;
    const autoInertia = this._automaticInertiaTensor;
    if (autoCom || autoInertia) {
      const colliders = this._attachedColliders;
      const count = colliders.length;
      // Dynamic actors already exclude kinematic-only geometry when their shapes attach.
      let i = this._isKinematic ? 0 : count;
      while (i < count && (colliders[i].isTrigger || colliders[i]._nativeSupportsDynamicBody())) i++;
      if (i === count) {
        actor.updateMassAndInertia(
          mass,
          autoCom ? null : (this._centerOfMass ?? Vector3._zero),
          autoInertia ? null : (this._inertiaTensor ?? Vector3._one),
          autoInertia ? null : this._inertiaTensorRotation
        );
        return;
      }
    }
    changes & MassChanges.Mass && actor.setMassProperties(mass);
  }

  /** @internal Consumes a sleep request after the scene has synchronized all Collider edits. */
  _applyScheduledSleep(): void {
    this._sleepPending = false;
    this._nativeActor!.sleep();
  }

  protected override _onDestroy(): void {
    const registeredActor = this._joints?.length ? this._getActorWithCurrentPose() : null;
    if (this._linearVelocity) this._linearVelocity._onValueChanged = null;
    if (this._angularVelocity) this._angularVelocity._onValueChanged = null;
    if (this._centerOfMass) this._centerOfMass._onValueChanged = null;
    if (this._inertiaTensor) this._inertiaTensor._onValueChanged = null;
    super._onDestroy();
    // During onDisable the Entity can already be inactive while this actor is still registered.
    this._onDisableInScene();
    this.entity._updateFlagManager.removeListener(this._onTransformChanged);
    const joints = this._joints;
    if (joints) {
      this._joints = null;
      for (let i = joints.length - 1; i >= 0; i--) {
        joints[i]._onBodyDestroyed(this, registeredActor);
      }
    }
    const actor = this._nativeActor;
    if (actor) {
      const colliders = this._attachedColliders;
      for (let i = 0, n = colliders.length; i < n; i++) {
        colliders[i]._onBodyDestroyed();
      }
      colliders.length = 0;
      actor.destroy();
      this._nativeActor = null;
    }
    // Owned and excluded Colliders find their new owner on the next sync
    this._markCollidersDirty();
  }

  private _detachOrphanedColliders(): void {
    const colliders = this._attachedColliders;
    for (let i = colliders.length - 1; i >= 0; i--) {
      const collider = colliders[i];
      if (collider._findRigidbody() !== this) {
        // A hierarchy change while disabled or before re-entry may belong to another scene.
        collider._detach();
        collider._markDirty();
      }
    }
  }

  private _syncJoints(): void {
    const joints = this._joints;
    if (joints) {
      for (let i = joints.length - 1; i >= 0; i--) {
        joints[i]._syncActiveJoint();
      }
    }
  }

  private _markCollidersDirty(entity = this.entity): void {
    if (!entity._isActiveInScene || (entity.getComponent(Rigidbody) ?? this) !== this) return;
    const { _components: components, children } = entity;
    for (let i = 0, n = components.length; i < n; i++) {
      const component = components[i];
      component instanceof Collider && component._attachedBody !== this && component._markDirty();
    }
    for (let i = 0, n = children.length; i < n; i++) this._markCollidersDirty(children[i]);
  }

  private _markMassChange(changes: MassChanges): void {
    this._massChanges |= changes;
    if (this._massDirtyIndex === -1) {
      this._registeredScene?.physics._queueMassUpdate(this);
    }
  }

  private _getLinearVelocity(): Vector3 {
    return (this._linearVelocity ??= this._observeVector(new Vector3(), this._setLinearVelocity));
  }

  private _getAngularVelocity(): Vector3 {
    return (this._angularVelocity ??= this._observeVector(new Vector3(), this._setAngularVelocity));
  }

  private _getCenterOfMass(): Vector3 {
    return (this._centerOfMass ??= this._observeVector(new Vector3(), this._handleCenterOfMassChanged));
  }

  private _getInertiaTensor(): Vector3 {
    return (this._inertiaTensor ??= this._observeVector(new Vector3(1, 1, 1), this._handleInertiaTensorChanged));
  }

  private _observeVector(value: Vector3, changed: () => void): Vector3 {
    if (!this.destroyed) value._onValueChanged = changed.bind(this);
    return value;
  }

  /**
   * Read the computed center of mass into its field, applying pending changes first.
   */
  private _readComputedCenterOfMass(): void {
    const actor = this._getSyncedActor();
    if (actor) {
      const center = this._getCenterOfMass();
      const notify = center._onValueChanged;
      center._onValueChanged = null;
      actor.getCenterOfMass(center);
      center._onValueChanged = notify;
    }
  }

  private _readInertiaTensor(actor: IDynamicActor): void {
    const inertia = this._getInertiaTensor();
    const notify = inertia._onValueChanged;
    inertia._onValueChanged = null;
    actor.getInertiaTensor(inertia);
    inertia._onValueChanged = notify;
  }

  private _readInertiaTensorRotation(actor: IDynamicActor): void {
    const rotation = Rigidbody._tempRotation;
    actor.getInertiaTensorRotation(rotation);
    this._storeInertiaTensorRotation(rotation.x, rotation.y, rotation.z, rotation.w);
  }

  private _storeInertiaTensorRotation(x: number, y: number, z: number, w: number): void {
    const current = this._inertiaTensorRotation;
    if (current.x !== x || current.y !== y || current.z !== z || current.w !== w) {
      this._inertiaTensorRotation = Object.freeze(new Quaternion(x, y, z, w)) as Quaternion;
    }
  }

  private _computePointVelocity(point: Vector3, out: Vector3, relative: boolean): Vector3 {
    const actor = this._getSyncedActor();
    if (!actor) return out.set(0, 0, 0);
    const center = Rigidbody._tempCenter;
    const linearVelocity = Rigidbody._tempVec0;
    const angularVelocity = Rigidbody._tempVec1;
    const offset = Rigidbody._tempVec2;
    if (relative) {
      const rotation = Rigidbody._tempRotation;
      actor.getWorldTransform(Rigidbody._tempPosition, rotation);
      actor.getCenterOfMass(center);
      Vector3.subtract(point, center, offset);
      Vector3.transformByQuat(offset, rotation, offset);
    } else {
      Rigidbody._getWorldCenterOfMass(actor, center);
      Vector3.subtract(point, center, offset);
    }
    actor.getLinearVelocity(linearVelocity);
    actor.getAngularVelocity(angularVelocity);
    Vector3.cross(angularVelocity, offset, offset);
    Vector3.add(offset, linearVelocity, out);
    return out;
  }

  /**
   * Submits scene Collider edits, including those on disabled bodies, before consuming the requested mass changes.
   */
  private _getSyncedActor(changes = MassChanges.Mass | MassChanges.Geometry): IDynamicActor | null {
    const scene = this._registeredScene ?? (this.entity._isActiveInScene ? this.scene : null);
    scene?.physics._syncColliders(false);
    if (this._massChanges & changes && this._nativeActor) {
      this._updateMass();
    }
    return this._nativeActor;
  }

  private _getForceActor(vector: Vector3, world?: Vector3): IDynamicActor | null {
    if (this._index === -1 || this._isKinematic) return null;
    const actor = this._getSyncedActor()!;
    if (world) {
      const rotation = Rigidbody._tempRotation;
      actor.getWorldTransform(Rigidbody._tempPosition, rotation);
      Vector3.transformByQuat(vector, rotation, world);
      vector = world;
    }
    if (!Rigidbody._isFiniteVectorF32(vector)) return null;
    this._cancelPendingSleep();
    return actor;
  }

  private _cancelPendingSleep(): void {
    if (this._sleepPending) {
      this._sleepPending = false;
      this._registeredScene?.physics._scheduleSleep(this, false);
    }
  }

  @ignoreClone
  private _onTransformChanged(_flags?: number, source?: Transform): void {
    const writingBackTransform = Rigidbody._writingBackTransform;
    if (this.entity.transform === writingBackTransform) return;
    this._poseSynced = false;
    // A parent's simulated motion invalidates our displayed pose without teleporting our actor.
    if (!this._registeredScene || this._dirtyIndex !== -1 || source === writingBackTransform) return;
    this._registeredScene.physics._markBodyDirty(this);
  }

  private _setLinearVelocity(): void {
    const velocity = this._linearVelocity!;
    if (!this._isKinematic && Rigidbody._isFiniteVectorF32(velocity)) {
      this._cancelPendingSleep();
      this._nativeActor?.setLinearVelocity(velocity);
    }
  }

  private _setAngularVelocity(): void {
    const velocity = this._angularVelocity!;
    if (!this._isKinematic && Rigidbody._isFiniteVectorF32(velocity)) {
      this._cancelPendingSleep();
      this._nativeActor?.setAngularVelocity(velocity);
    }
  }

  private _handleCenterOfMassChanged(): void {
    this._automaticCenterOfMass = false;
    this._nativeActor?.setMassProperties(undefined, this._centerOfMass);
  }

  private _handleInertiaTensorChanged(): void {
    if (this._automaticInertiaTensor) {
      // Changing mass alone does not move the principal axes; defer scalar mass until manual flags commit.
      const actor = this._getSyncedActor(MassChanges.Geometry);
      actor && this._readInertiaTensorRotation(actor);
    }
    this._automaticInertiaTensor = false;
    this._nativeActor?.setMassProperties(undefined, undefined, this._inertiaTensor);
  }

  // Runtime Prefab calls use this method name.
  private _setInertiaTensorRotation(value: Readonly<QuaternionLike>): void {
    const { x, y, z, w } = value;
    const length = Math.hypot(x, y, z, w);
    if (!Number.isFinite(length) || length === 0) {
      throw new Error("Rigidbody inertia rotation must be nonzero and finite.");
    }
    const automatic = this._automaticInertiaTensor;
    const actor = automatic ? this._getSyncedActor() : this._nativeActor;
    if (automatic && actor) this._readInertiaTensor(actor);
    this._automaticInertiaTensor = false;
    const previous = this._inertiaTensorRotation;
    this._storeInertiaTensorRotation(x / length, y / length, z / length, w / length);
    const rotation = this._inertiaTensorRotation;
    if (actor && (automatic || rotation !== previous)) {
      actor.setMassProperties(undefined, undefined, undefined, rotation);
    }
  }
}

const enum MassChanges {
  None = 0,
  Mass = 1,
  Geometry = 2
}
