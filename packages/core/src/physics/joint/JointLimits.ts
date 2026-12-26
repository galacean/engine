import { MathUtil } from "@galacean/engine-math";
import { DataObject } from "../../base/DataObject";
import { UpdateFlagManager } from "../../UpdateFlagManager";
import { PhysicsUtils } from "../PhysicsUtils";

/**
 * The angular limits and spring settings of a hinge.
 * @remarks PhysX clamps each limit to [−177°, 177°] without changing the configured values.
 */
export class JointLimits extends DataObject {
  /** @internal */
  _updateFlagManager = new UpdateFlagManager();

  private _max = 0;
  private _min = 0;
  private _contactDistance?: number;
  private _stiffness = 0;
  private _damping = 0;

  /**
   * The upper angular limit (in degrees) of the joint.
   */
  get max(): number {
    return this._max;
  }

  set max(value: number) {
    if (!PhysicsUtils.validateFinite(value, "JointLimits max")) return;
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
    if (!PhysicsUtils.validateFinite(value, "JointLimits min")) return;
    if (this._min !== value) {
      this._min = value;
      this._updateFlagManager.dispatch(JointLimitMode.Both);
    }
  }

  /**
   * Whether to calculate the hard limit's contact distance from the angular range.
   * @defaultValue true
   * @remarks Disabling automatic calculation keeps the current distance.
   */
  get automaticContactDistance(): boolean {
    return this._contactDistance === undefined;
  }

  set automaticContactDistance(value: boolean) {
    this._setContactDistance(value ? undefined : this.contactDistance);
  }

  /**
   * How far inside a hard limit the solver starts enforcing it, in degrees.
   * @remarks Defaults to 49% of the angular range, capped at about 5.73 degrees.
   * Assigning a nonnegative, finite Float32 disables {@link automaticContactDistance}.
   * Invalid values log an error and leave both the distance and the mode unchanged.
   */
  get contactDistance(): number {
    return this._contactDistance ?? Math.min(MathUtil.radianToDegree(0.1), 0.49 * Math.max(0, this._max - this._min));
  }

  set contactDistance(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "JointLimits contactDistance")) return;
    this._setContactDistance(value);
  }

  /**
   * Spring stiffness for soft limits. Must be a nonnegative, finite Float32.
   */
  get stiffness(): number {
    return this._stiffness;
  }

  set stiffness(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "JointLimits stiffness")) return;
    if (this._stiffness !== value) {
      this._stiffness = value;
      this._updateFlagManager.dispatch(JointLimitMode.Soft);
    }
  }

  /**
   * The damping applied by the spring. Must be a nonnegative, finite Float32.
   */
  get damping(): number {
    return this._damping;
  }

  set damping(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "JointLimits damping")) return;
    if (this._damping !== value) {
      this._damping = value;
      this._updateFlagManager.dispatch(JointLimitMode.Soft);
    }
  }

  private _setContactDistance(value: number | undefined): void {
    const previous = this.contactDistance;
    this._contactDistance = value;
    if (this.contactDistance !== previous) {
      this._updateFlagManager.dispatch(JointLimitMode.Hard);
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
