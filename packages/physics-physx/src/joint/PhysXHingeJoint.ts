import { IHingeJoint } from "@galacean/engine-design";
import { MathUtil, Quaternion, Vector3 } from "@galacean/engine";
import { PhysXActor } from "../PhysXActor";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXJoint } from "./PhysXJoint";

/**
 * PhysX revolute joint.
 */
export class PhysXHingeJoint extends PhysXJoint implements IHingeJoint {
  private static _toLimitRadians(degrees: number): number {
    // Largest Float32 strictly below PhysX's open limit of two pi radians.
    const max = 6.283185005187988;
    return MathUtil.clamp(MathUtil.degreeToRadian(degrees), -max, max);
  }

  private _anchor = Vector3._zero;
  private _connectedAnchor = Vector3._zero;
  private readonly _axisRotationQuaternion = new Quaternion();
  private readonly _connectedAxisRotationQuaternion = new Quaternion();

  constructor(physXPhysics: PhysXPhysics, actor: PhysXActor, connectedActor: PhysXActor | null) {
    super(physXPhysics, actor, connectedActor, "createRevoluteJoint");
  }

  /**
   * {@inheritDoc IHingeJoint.setAxis }
   */
  setAxis(value: Vector3): void {
    const { x, y, z } = value;
    const axisRotationQuaternion = this._axisRotationQuaternion;
    // Rotate PhysX’s local X axis onto the requested hinge axis.
    const lateral = Math.hypot(y, z);
    if (lateral > 0) {
      const halfAngle = Math.atan2(lateral, x) * 0.5;
      const sine = Math.sin(halfAngle);
      axisRotationQuaternion.set(0, (-z / lateral) * sine, (y / lateral) * sine, Math.cos(halfAngle));
    } else if (x < 0) {
      // Use a stable rotation axis for the antiparallel case.
      axisRotationQuaternion.set(0, 1, 0, 0);
    } else {
      axisRotationQuaternion.set(0, 0, 0, 1);
    }
    this._pxJoint.setLocalPose(0, this._anchor, axisRotationQuaternion);
    this._updateConnectedRotation();
    this.setConnectedAnchor(this._connectedAnchor);
  }

  /**
   * {@inheritDoc IJoint.setAnchor }
   */
  override setAnchor(value: Vector3): void {
    this._pxJoint.setLocalPose(0, value, this._axisRotationQuaternion);
    this._anchor = value;
  }

  /**
   * {@inheritDoc IJoint.setConnectedAnchor }
   */
  override setConnectedAnchor(value: Vector3, rotation?: Quaternion): void {
    if (rotation) {
      this._connectedRotation.copyFrom(rotation);
      this._updateConnectedRotation();
    }
    this._pxJoint.setLocalPose(1, value, this._connectedAxisRotationQuaternion);
    this._connectedAnchor = value;
  }

  /**
   * {@inheritDoc IHingeJoint.getAngle }
   */
  getAngle(): number {
    return MathUtil.radianToDegree(this._pxJoint.getAngle());
  }

  /**
   * {@inheritDoc IHingeJoint.getVelocity }
   */
  getVelocity(): number {
    return this._pxJoint.getVelocity();
  }

  /**
   * {@inheritDoc IHingeJoint.setHardLimit }
   */
  setHardLimit(lowerLimit: number, upperLimit: number, contactDist: number): void {
    this._pxJoint.setHardLimit(
      PhysXHingeJoint._toLimitRadians(lowerLimit),
      PhysXHingeJoint._toLimitRadians(upperLimit),
      MathUtil.degreeToRadian(contactDist)
    );
  }

  /**
   * {@inheritDoc IHingeJoint.setSoftLimit }
   */
  setSoftLimit(lowerLimit: number, upperLimit: number, stiffness: number, damping: number): void {
    this._pxJoint.setSoftLimit(
      PhysXHingeJoint._toLimitRadians(lowerLimit),
      PhysXHingeJoint._toLimitRadians(upperLimit),
      stiffness,
      damping
    );
  }

  /**
   * {@inheritDoc IHingeJoint.setDriveVelocity }
   */
  setDriveVelocity(velocity: number): void {
    this._pxJoint.setDriveVelocity(MathUtil.clamp(velocity, -PhysXJoint._maxFloat32, PhysXJoint._maxFloat32), false);
  }

  /**
   * {@inheritDoc IHingeJoint.setDriveForceLimit }
   */
  setDriveForceLimit(limit: number): void {
    this._pxJoint.setDriveForceLimit(Math.min(limit, PhysXJoint._maxFloat32));
  }

  /**
   * {@inheritDoc IHingeJoint.setDriveGearRatio }
   */
  setDriveGearRatio(ratio: number): void {
    this._pxJoint.setDriveGearRatio(ratio);
  }

  /**
   * {@inheritDoc IHingeJoint.setLimitEnabled }
   */
  setLimitEnabled(enabled: boolean): void {
    this._pxJoint.setRevoluteJointFlag(1, enabled); // eLIMIT_ENABLED
  }

  /**
   * {@inheritDoc IHingeJoint.setDriveEnabled }
   */
  setDriveEnabled(enabled: boolean): void {
    this._pxJoint.setRevoluteJointFlag(2, enabled); // eDRIVE_ENABLED
  }

  /**
   * {@inheritDoc IHingeJoint.setDriveFreeSpin }
   */
  setDriveFreeSpin(enabled: boolean): void {
    this._pxJoint.setRevoluteJointFlag(4, enabled); // eDRIVE_FREESPIN
  }

  private _updateConnectedRotation(): void {
    Quaternion.multiply(this._connectedRotation, this._axisRotationQuaternion, this._connectedAxisRotationQuaternion);
  }
}
