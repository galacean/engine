import { DataObject } from "../../base/DataObject";
import { UpdateFlagManager } from "../../UpdateFlagManager";
import { PhysicsUtils } from "../PhysicsUtils";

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
      this._updateFlagManager.dispatch(JointMotorModifyFlags.TargetVelocity);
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
      this._updateFlagManager.dispatch(JointMotorModifyFlags.ForceLimit);
    }
  }

  /**
   * The motor's gear ratio.
   * @remarks Backends without a gear constraint may approximate this by scaling the motor target velocity.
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
      this._updateFlagManager.dispatch(JointMotorModifyFlags.GearRatio);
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
      this._updateFlagManager.dispatch(JointMotorModifyFlags.FreeSpin);
    }
  }
}

/** @internal */
export const enum JointMotorModifyFlags {
  TargetVelocity = 0x1,
  ForceLimit = 0x2,
  GearRatio = 0x4,
  FreeSpin = 0x8,
  All = TargetVelocity | ForceLimit | GearRatio | FreeSpin
}
