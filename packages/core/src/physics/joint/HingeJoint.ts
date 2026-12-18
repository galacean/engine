import { IDynamicActor, IHingeJoint, IPhysicsScene } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Entity } from "../../Entity";
import { PhysicsUtils } from "../PhysicsUtils";
import { Joint } from "./Joint";
import { JointLimitMode, JointLimits } from "./JointLimits";
import { JointMotor, JointMotorModifyFlags } from "./JointMotor";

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
      if (this._nativeJoint && this._useLimits && this._limits) this._onLimitsChanged(JointLimitMode.Both);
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

  private _onMotorChanged(flags: JointMotorModifyFlags): void {
    this._syncMotor(this._nativeJoint!, this._jointMotor!, flags);
    this._wakeBodies();
  }

  private _onLimitsChanged(affectedModes: JointLimitMode): void {
    const mode = this._useSpring ? JointLimitMode.Soft : JointLimitMode.Hard;
    if (!(affectedModes & mode)) return;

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
      if (isMotor) this._syncMotor(nativeJoint, current as JointMotor, JointMotorModifyFlags.All);
      else this._syncLimits(nativeJoint, current as JointLimits);
    }
    if (!!current !== !!previous) {
      if (isMotor) nativeJoint.setDriveEnabled(!!current);
      else nativeJoint.setLimitEnabled(!!current);
    }
    return true;
  }

  private _syncMotor(nativeJoint: IHingeJoint, motor: JointMotor, flags: JointMotorModifyFlags): void {
    if (flags & JointMotorModifyFlags.TargetVelocity) nativeJoint.setDriveVelocity(motor.targetVelocity);
    if (flags & JointMotorModifyFlags.ForceLimit) nativeJoint.setDriveForceLimit(motor.forceLimit);
    if (flags & JointMotorModifyFlags.GearRatio) nativeJoint.setDriveGearRatio(motor.gearRatio);
    if (flags & JointMotorModifyFlags.FreeSpin) nativeJoint.setDriveFreeSpin(motor.freeSpin);
  }

  private _syncLimits(nativeJoint: IHingeJoint, limits: JointLimits): void {
    const min = limits.min;
    const max = Math.max(min, limits.max);
    if (this._useSpring) nativeJoint.setSoftLimit(min, max, limits.stiffness, limits.damping);
    else nativeJoint.setHardLimit(min, max, limits.contactDistance);
  }
}
