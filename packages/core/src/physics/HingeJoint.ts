import { IDynamicActor, IHingeJoint, IPhysicsScene } from "@galacean/engine-design";
import { MathUtil, Vector3 } from "@galacean/engine-math";
import { DataObject } from "../base/DataObject";
import { ignoreClone } from "../clone/CloneDecorators";
import { Entity } from "../Entity";
import { UpdateFlagManager } from "../UpdateFlagManager";
import { Joint } from "./Joint";
import { PhysicsUtils } from "./PhysicsUtils";

/**
 * A joint that allows rotation around one axis.
 */
export class HingeJoint extends Joint {
  private static readonly _tempAxis = new Vector3();

  private static _validateAxis(value: Vector3): void {
    if (!(Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z))) {
      throw new Error("HingeJoint axis must have finite components.");
    }
  }

  protected declare _nativeJoint: IHingeJoint | null;

  private readonly _axis = new Vector3(1, 0, 0);
  private _useLimits = false;
  private _useMotor = false;
  private _useSpring = false;
  private _jointMotor: JointMotor | null = null;
  private _limits: JointLimits | null = null;
  @ignoreClone
  private readonly _nativeAxis = new Vector3(1, 0, 0);

  /**
   * The editable hinge axis in this Entity's local space.
   * @defaultValue `(1, 0, 0)`
   * @remarks Retains the assigned components. Physics uses the unit direction, or local +X when the length
   * is at most `MathUtil.zeroTolerance`.
   * @throws When any component is not finite.
   */
  get axis(): Vector3 {
    return this._axis;
  }

  set axis(value: Vector3) {
    HingeJoint._validateAxis(value);
    if (value !== this._axis) this._axis.copyFrom(value);
  }

  /**
   * The current angle in degrees relative to the rest position. Returns zero while inactive.
   */
  get angle(): number {
    return this._nativeJoint?.getAngle() ?? 0;
  }

  /**
   * The signed relative angular velocity along the hinge axis in radians per second. Returns zero while inactive.
   */
  get velocity(): number {
    return this._nativeJoint?.getVelocity() ?? 0;
  }

  /**
   * Angular limits take effect when this flag is true and {@link limits} is assigned.
   * @defaultValue false
   */
  get useLimits(): boolean {
    return this._useLimits;
  }

  set useLimits(value: boolean) {
    if (value !== this._useLimits) {
      const previous = this._useLimits ? this._limits : null;
      this._useLimits = value;
      if (this._bind(false, previous)) this._wakeBodies();
    }
  }

  /**
   * The motor drives the joint when this flag is true and {@link motor} is assigned.
   * @defaultValue false
   */
  get useMotor(): boolean {
    return this._useMotor;
  }

  set useMotor(value: boolean) {
    if (value !== this._useMotor) {
      const previous = this._useMotor ? this._jointMotor : null;
      this._useMotor = value;
      if (this._bind(true, previous)) this._wakeBodies();
    }
  }

  /**
   * Uses a spring to enforce enabled angular limits. Disabled by default.
   */
  get useSpring(): boolean {
    return this._useSpring;
  }

  set useSpring(value: boolean) {
    if (this._useSpring !== value) {
      this._useSpring = value;
      if (this._nativeJoint && this._useLimits && this._limits) this._onLimitsChanged();
    }
  }

  /**
   * Motor settings. Assign null to remove the motor.
   */
  get motor(): JointMotor | null {
    return this._jointMotor;
  }

  set motor(value: JointMotor | null) {
    const previous = this._jointMotor;
    if (previous !== value) {
      this._jointMotor = value;
      if (this._useMotor && this._bind(true, previous)) this._wakeBodies();
    }
  }

  /**
   * Angular-limit settings. Assign null to remove the limits.
   */
  get limits(): JointLimits | null {
    return this._limits;
  }

  set limits(value: JointLimits | null) {
    const previous = this._limits;
    if (previous !== value) {
      this._limits = value;
      if (this._useLimits && this._bind(false, previous)) this._wakeBodies();
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._axis._onValueChanged = this._syncAxis.bind(this);
    this._onMotorChanged = this._onMotorChanged.bind(this);
    this._onLimitsChanged = this._onLimitsChanged.bind(this);
  }

  protected override _destroyNativeJoint(): void {
    if (this._nativeJoint) {
      if (this._useMotor) this._jointMotor?._updateFlagManager.removeListener(this._onMotorChanged);
      if (this._useLimits) this._limits?._updateFlagManager.removeListener(this._onLimitsChanged);
    }
    super._destroyNativeJoint();
  }

  protected override _onDestroy(): void {
    this._axis._onValueChanged = null;
    super._onDestroy();
    this._jointMotor = this._limits = null;
  }

  protected override _createJoint(
    physicsScene: IPhysicsScene,
    actor: IDynamicActor,
    connectedActor: IDynamicActor | null
  ): IHingeJoint {
    return physicsScene.createHingeJoint(actor, connectedActor);
  }

  protected override _syncNative(): void {
    super._syncNative();
    const nativeJoint = this._nativeJoint!;
    this._nativeAxis.set(1, 0, 0);
    this._applyAxis(nativeJoint);
    this._bind(true, null);
    this._bind(false, null);
  }

  private _syncAxis(): void {
    HingeJoint._validateAxis(this._axis);
    const nativeJoint = this._nativeJoint;
    if (nativeJoint && this._applyAxis(nativeJoint)) this._wakeBodies();
  }

  private _applyAxis(nativeJoint: IHingeJoint): boolean {
    const axis = HingeJoint._tempAxis;
    if (!Vector3.normalize(this._axis, axis)) axis.set(1, 0, 0);
    if (!PhysicsUtils.differsF32(this._nativeAxis, axis)) return false;
    nativeJoint.setAxis(this._nativeAxis.copyFrom(axis));
    return true;
  }

  private _onMotorChanged(): void {
    this._syncMotor(this._nativeJoint!, this._jointMotor!);
    this._wakeBodies();
  }

  private _onLimitsChanged(): void {
    this._syncLimits(this._nativeJoint!, this._limits!);
    this._wakeBodies();
  }

  private _bind(isMotor: boolean, previous: JointMotor | JointLimits | null): boolean {
    const nativeJoint = this._nativeJoint;
    const current = isMotor ? (this._useMotor ? this._jointMotor : null) : this._useLimits ? this._limits : null;
    if (!nativeJoint || previous === current) return false;

    const listener = isMotor ? this._onMotorChanged : this._onLimitsChanged;
    previous?._updateFlagManager.removeListener(listener);
    if (current) {
      current._updateFlagManager.addListener(listener);
      if (isMotor) this._syncMotor(nativeJoint, current as JointMotor);
      else this._syncLimits(nativeJoint, current as JointLimits);
    }
    if (!!current !== !!previous) {
      if (isMotor) nativeJoint.setDriveEnabled(!!current);
      else nativeJoint.setLimitEnabled(!!current);
    }
    return true;
  }

  private _syncMotor(nativeJoint: IHingeJoint, motor: JointMotor): void {
    nativeJoint.setDriveVelocity(motor.targetVelocity);
    nativeJoint.setDriveForceLimit(motor.forceLimit);
    nativeJoint.setDriveGearRatio(motor.gearRatio);
    nativeJoint.setDriveFreeSpin(motor.freeSpin);
  }

  private _syncLimits(nativeJoint: IHingeJoint, limits: JointLimits): void {
    const min = limits.min;
    const max = Math.max(min, limits.max);
    if (this._useSpring) nativeJoint.setSoftLimit(min, max, limits.stiffness, limits.damping);
    else nativeJoint.setHardLimit(min, max, limits.contactDistance);
  }
}

/**
 * The angular limits and spring settings of a hinge.
 */
export class JointLimits extends DataObject {
  /** @internal */
  _updateFlagManager = new UpdateFlagManager();

  private _max = 0;
  private _min = 0;
  private _contactDistance = -1;
  private _stiffness = 0;
  private _damping = 0;

  /**
   * The upper angular limit (in degrees) of the joint.
   */
  get max(): number {
    return this._max;
  }

  set max(value: number) {
    if (!Number.isFinite(value)) throw new Error("JointLimits max must be finite.");
    if (this._max !== value) {
      this._max = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * The lower angular limit (in degrees) of the joint.
   */
  get min(): number {
    return this._min;
  }

  set min(value: number) {
    if (!Number.isFinite(value)) throw new Error("JointLimits min must be finite.");
    if (this._min !== value) {
      this._min = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * How far inside a hard limit the solver starts enforcing it, in degrees.
   * @remarks Assign -1 to use 49% of the angular range, capped at about 5.73 degrees.
   */
  get contactDistance(): number {
    if (this._contactDistance === -1) {
      return Math.min(MathUtil.radianToDegree(0.1), 0.49 * Math.max(0, this._max - this._min));
    }
    return this._contactDistance;
  }

  set contactDistance(value: number) {
    if (value !== -1) PhysicsUtils.validateNonNegativeFloat32(value, "JointLimits contactDistance");
    if (this._contactDistance !== value) {
      this._contactDistance = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * The spring forces used to reach the target position.
   */
  get stiffness(): number {
    return this._stiffness;
  }

  set stiffness(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "JointLimits stiffness");
    if (this._stiffness !== value) {
      this._stiffness = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * The damper force uses to dampen the spring.
   */
  get damping(): number {
    return this._damping;
  }

  set damping(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "JointLimits damping");
    if (this._damping !== value) {
      this._damping = value;
      this._updateFlagManager.dispatch();
    }
  }
}

/**
 * The JointMotor is used to motorize a joint.
 */
export class JointMotor extends DataObject {
  /** @internal */
  _updateFlagManager = new UpdateFlagManager();

  private _targetVelocity = 0;
  private _forceLimit = Infinity;
  private _gearRatio = 1.0;
  private _freeSpin = false;

  /**
   * The target angular velocity in radians per second that the motor tries to achieve.
   * @remarks Supports `Infinity` and `-Infinity` to drive continuously up to {@link forceLimit}.
   * @throws When the value is NaN.
   */
  get targetVelocity(): number {
    return this._targetVelocity;
  }

  set targetVelocity(value: number) {
    if (Number.isNaN(value)) throw new Error("JointMotor targetVelocity must not be NaN.");
    if (this._targetVelocity !== value) {
      this._targetVelocity = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * The maximum motor torque. Defaults to Infinity.
   */
  get forceLimit(): number {
    return this._forceLimit;
  }

  set forceLimit(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "JointMotor forceLimit", true);
    if (this._forceLimit !== value) {
      this._forceLimit = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * The motor's gear ratio.
   */
  get gearRatio(): number {
    return this._gearRatio;
  }

  set gearRatio(value: number) {
    const ratio = Math.fround(value);
    if (!(ratio > 0 && Number.isFinite(ratio))) {
      throw new Error("JointMotor gearRatio must be a finite positive Float32.");
    }
    if (this._gearRatio !== value) {
      this._gearRatio = value;
      this._updateFlagManager.dispatch();
    }
  }

  /**
   * If freeSpin is enabled the motor will only accelerate but never slow down.
   */
  get freeSpin(): boolean {
    return this._freeSpin;
  }

  set freeSpin(value: boolean) {
    if (this._freeSpin !== value) {
      this._freeSpin = value;
      this._updateFlagManager.dispatch();
    }
  }
}
