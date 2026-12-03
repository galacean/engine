import { IDynamicActor, IHingeJoint, IPhysicsScene } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Entity } from "../../Entity";
import { PhysicsUtils } from "../PhysicsUtils";
import { Joint } from "./Joint";
import { JointLimits } from "./JointLimits";
import { JointMotor } from "./JointMotor";

/**
 * A joint that allows rotation around one axis.
 */
export class HingeJoint extends Joint {
  private static readonly _tempAxis = new Vector3();

  protected declare _nativeJoint: IHingeJoint | null;

  private readonly _axis = new Vector3(1, 0, 0);
  private _useLimits = false;
  private _useMotor = false;
  private _useSpring = false;
  private _jointMotor: JointMotor | null = null;
  private _limits: JointLimits | null = null;
  @ignoreClone
  private _angle = 0;
  @ignoreClone
  private _velocity = 0;
  @ignoreClone
  private readonly _nativeAxis = new Vector3(1, 0, 0);

  /**
   * The editable hinge axis in this Entity's local space.
   * @defaultValue `(1, 0, 0)`
   * @remarks Retains the assigned components. Physics uses the unit direction, or local +X when the length
   * is non-finite or at most `MathUtil.zeroTolerance`.
   */
  get axis(): Vector3 {
    return this._axis;
  }

  set axis(value: Vector3) {
    if (value !== this._axis) this._axis.copyFrom(value);
  }

  /**
   * The current angle in degrees of the joint relative to its rest position.
   */
  get angle(): number {
    const nativeJoint = this._nativeJoint;
    return nativeJoint ? nativeJoint.getAngle() : this._angle;
  }

  /**
   * The angular velocity of the joint in radians per second.
   */
  get velocity(): number {
    const nativeJoint = this._nativeJoint;
    return nativeJoint ? nativeJoint.getVelocity() : this._velocity;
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
      this._useLimits = value;
      this._syncAndWake(this._syncLimitsEnabled);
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
      this._useMotor = value;
      this._syncAndWake(this._syncMotorEnabled);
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
      this._limits && this._onLimitsChanged();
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
      if (this._nativeJoint) {
        previous?._updateFlagManager.removeListener(this._onMotorChanged);
        this._bindMotor(this._nativeJoint);
        this._wakeBodies();
      }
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
      if (this._nativeJoint) {
        previous?._updateFlagManager.removeListener(this._onLimitsChanged);
        this._bindLimits(this._nativeJoint);
        this._wakeBodies();
      }
    }
  }

  /** @internal */
  constructor(entity: Entity) {
    super(entity);
    this._syncAxis = this._syncAxis.bind(this);
    this._axis._onValueChanged = this._syncAxis;
    this._onMotorChanged = this._onMotorChanged.bind(this);
    this._onLimitsChanged = this._onLimitsChanged.bind(this);
  }

  /** @internal */
  override _onClone(target: HingeJoint, cloneMap: ReadonlyMap<object, object>): void {
    super._onClone(target, cloneMap);
    target._axis._onValueChanged = target._syncAxis;
  }

  protected override _destroyNativeJoint(): void {
    const nativeJoint = this._nativeJoint;
    if (nativeJoint) {
      this._jointMotor?._updateFlagManager.removeListener(this._onMotorChanged);
      this._limits?._updateFlagManager.removeListener(this._onLimitsChanged);
      this._angle = nativeJoint.getAngle();
      this._velocity = nativeJoint.getVelocity();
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
    if (this._jointMotor) this._bindMotor(nativeJoint);
    if (this._limits) this._bindLimits(nativeJoint);
  }

  private _syncAxis(): void {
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
    this._syncAndWake(this._syncMotor);
  }

  private _onLimitsChanged(): void {
    this._syncAndWake(this._syncLimits);
  }

  private _syncAndWake(sync: (this: HingeJoint, nativeJoint: IHingeJoint) => void): void {
    const nativeJoint = this._nativeJoint;
    if (nativeJoint) {
      sync.call(this, nativeJoint);
      this._wakeBodies();
    }
  }

  private _syncLimitsEnabled(nativeJoint: IHingeJoint): void {
    nativeJoint.setLimitEnabled(this._useLimits && this._limits !== null);
  }

  private _syncMotorEnabled(nativeJoint: IHingeJoint): void {
    nativeJoint.setDriveEnabled(this._useMotor && this._jointMotor !== null);
  }

  private _bindMotor(nativeJoint: IHingeJoint): void {
    this._jointMotor?._updateFlagManager.addListener(this._onMotorChanged);
    this._syncMotorEnabled(nativeJoint);
    this._syncMotor(nativeJoint);
  }

  private _bindLimits(nativeJoint: IHingeJoint): void {
    this._limits?._updateFlagManager.addListener(this._onLimitsChanged);
    this._syncLimitsEnabled(nativeJoint);
    this._syncLimits(nativeJoint);
  }

  private _syncMotor(nativeJoint: IHingeJoint): void {
    const motor = this._jointMotor;
    if (motor) {
      nativeJoint.setDriveVelocity(motor.targetVelocity);
      nativeJoint.setDriveForceLimit(motor.forceLimit);
      nativeJoint.setDriveGearRatio(motor.gearRatio);
      nativeJoint.setDriveFreeSpin(motor.freeSpin);
    }
  }

  private _syncLimits(nativeJoint: IHingeJoint): void {
    const limits = this._limits;
    if (limits) {
      const { min, max } = limits;
      if (this.useSpring) nativeJoint.setSoftLimit(min, max, limits.stiffness, limits.damping);
      else nativeJoint.setHardLimit(min, max, limits.contactDistance);
    }
  }
}
