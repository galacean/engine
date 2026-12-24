import { MathUtil } from "@galacean/engine-math";
import { DataObject } from "../../base/DataObject";
import { UpdateFlagManager } from "../../UpdateFlagManager";
import { PhysicsUtils } from "../PhysicsUtils";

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
      this._updateFlagManager.dispatch(JointLimitMode.Both);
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
      this._updateFlagManager.dispatch(JointLimitMode.Both);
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
      this._updateFlagManager.dispatch(JointLimitMode.Hard);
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
      this._updateFlagManager.dispatch(JointLimitMode.Soft);
    }
  }

  /**
   * The damping applied by the spring. Negative values are clamped to zero.
   */
  get damping(): number {
    return this._damping;
  }

  set damping(value: number) {
    value = PhysicsUtils.clampNonNegativeFloat32(value, "JointLimits damping");
    if (this._damping !== value) {
      this._damping = value;
      this._updateFlagManager.dispatch(JointLimitMode.Soft);
    }
  }
}

/**
 * @internal
 */
export const enum JointLimitMode {
  Hard = 0x1,
  Soft = 0x2,
  Both = Hard | Soft
}
