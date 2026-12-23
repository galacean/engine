import { IDynamicActor, IHingeJoint, IPhysicsScene } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Entity } from "../../Entity";
import { PhysicsUtils } from "../PhysicsUtils";
import { Joint } from "./Joint";
import { JointDirtyFlags } from "./JointDirtyFlags";
import { JointLimitMode, JointLimits } from "./JointLimits";
import { JointMotor } from "./JointMotor";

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

  private readonly _onMotorChanged: (flags: JointDirtyFlags) => void;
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
      const flags = this._bindLimits(previous);
      this._markDirty(flags);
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
      const flags = this._bindMotor(previous);
      this._markDirty(flags);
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
      if (this._useLimits && this._limits) this._markDirty(JointDirtyFlags.Limits);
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
    if (previous === value) return;
    this._jointMotor = value;
    if (!this._useMotor) return;

    const flags = this._bindMotor(previous);
    this._markDirty(flags);
  }

  /**
   * Angular-limit settings. Assign null to remove the limits.
   */
  get limits(): JointLimits | null {
    return this._limits;
  }

  set limits(value: JointLimits | null) {
    const previous = this._limits;
    if (previous === value) return;
    this._limits = value;
    if (!this._useLimits) return;

    const flags = this._bindLimits(previous);
    this._markDirty(flags);
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._axis._onValueChanged = this._syncAxis.bind(this);
    this._onMotorChanged = this._markDirty.bind(this);
    this._onLimitsChanged = this._onLimitsChanged.bind(this);
  }

  protected override _createJoint(
    physicsScene: IPhysicsScene,
    actor: IDynamicActor,
    connectedActor: IDynamicActor | null
  ): IHingeJoint {
    return physicsScene.createHingeJoint(actor, connectedActor);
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

  protected override _syncNative(): void {
    this._nativeAxis.set(1, 0, 0);
    this._applyAxis(this._nativeJoint!);
    const motorFlags = this._bindMotor(null);
    const limitFlags = this._bindLimits(null);
    super._syncNative(motorFlags | limitFlags);
  }

  protected override _applyParameters(flags: number): void {
    super._applyParameters(flags);
    const nativeJoint = this._nativeJoint!;
    const motor = this._useMotor ? this._jointMotor : null;
    if (motor && flags & JointDirtyFlags.Motor) {
      if (flags & JointDirtyFlags.TargetVelocity) nativeJoint.setDriveVelocity(motor.targetVelocity);
      if (flags & JointDirtyFlags.ForceLimit) nativeJoint.setDriveForceLimit(motor.forceLimit);
      if (flags & JointDirtyFlags.GearRatio) nativeJoint.setDriveGearRatio(motor.gearRatio);
      if (flags & JointDirtyFlags.FreeSpin) nativeJoint.setDriveFreeSpin(motor.freeSpin);
    }
    if (flags & JointDirtyFlags.MotorEnabled) nativeJoint.setDriveEnabled(!!motor);

    const limits = this._useLimits ? this._limits : null;
    if (limits && flags & JointDirtyFlags.Limits) this._syncLimits(nativeJoint, limits);
    if (flags & JointDirtyFlags.LimitsEnabled) nativeJoint.setLimitEnabled(!!limits);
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

  private _onLimitsChanged(affectedModes: JointLimitMode): void {
    const mode = this._useSpring ? JointLimitMode.Soft : JointLimitMode.Hard;
    if (affectedModes & mode) this._markDirty(JointDirtyFlags.Limits);
  }

  private _bindMotor(previous: JointMotor | null): number {
    const motor = this._useMotor ? this._jointMotor : null;
    if (!this._nativeJoint || previous === motor) return 0;
    previous?._updateFlagManager.removeListener(this._onMotorChanged);
    motor?._updateFlagManager.addListener(this._onMotorChanged);

    if (!motor) return JointDirtyFlags.MotorEnabled;
    return previous ? JointDirtyFlags.Motor : JointDirtyFlags.Motor | JointDirtyFlags.MotorEnabled;
  }

  private _bindLimits(previous: JointLimits | null): number {
    const limits = this._useLimits ? this._limits : null;
    if (!this._nativeJoint || previous === limits) return 0;
    previous?._updateFlagManager.removeListener(this._onLimitsChanged);
    limits?._updateFlagManager.addListener(this._onLimitsChanged);

    if (!limits) return JointDirtyFlags.LimitsEnabled;
    return previous ? JointDirtyFlags.Limits : JointDirtyFlags.Limits | JointDirtyFlags.LimitsEnabled;
  }

  private _syncLimits(nativeJoint: IHingeJoint, limits: JointLimits): void {
    const min = limits.min;
    const max = Math.max(min, limits.max);
    if (this._useSpring) nativeJoint.setSoftLimit(min, max, limits.stiffness, limits.damping);
    else nativeJoint.setHardLimit(min, max, limits.contactDistance);
  }
}
