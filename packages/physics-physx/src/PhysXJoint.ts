import { IHingeJoint, IJoint, ISpringJoint } from "@galacean/engine-design";
import { MathUtil, Quaternion, Vector3 } from "@galacean/engine";
import { PhysXActor } from "./PhysXActor";
import { PhysXPhysics } from "./PhysXPhysics";

/**
 * Shared actor frames and constraint settings for PhysX joints.
 */
export class PhysXJoint implements IJoint {
  protected static readonly _maxFloat32 = 3.4028234663852886e38;
  private static readonly _identity = new Quaternion();

  protected _pxJoint: any;
  protected readonly _connectedRotation = new Quaternion();

  constructor(
    physics: PhysXPhysics,
    actor: PhysXActor,
    connectedActor: PhysXActor | null,
    create: "createFixedJoint" | "createRevoluteJoint" | "createDistanceJoint"
  ) {
    this._pxJoint = physics._pxPhysics[create](
      actor._pxActor,
      Vector3._zero,
      PhysXJoint._identity,
      connectedActor?._pxActor ?? null,
      Vector3._zero,
      PhysXJoint._identity
    );
  }

  setAnchor(value: Vector3): void {
    this._pxJoint.setLocalPose(0, value, PhysXJoint._identity);
  }

  setConnectedAnchor(value: Vector3, rotation?: Quaternion): void {
    if (rotation) this._connectedRotation.copyFrom(rotation);
    this._pxJoint.setLocalPose(1, value, this._connectedRotation);
  }

  setMassScale(value: number): void {
    const inverse = 1 / value;
    this._pxJoint.setInvMassScale0(inverse);
    this._pxJoint.setInvInertiaScale0(inverse);
  }

  setConnectedMassScale(value: number): void {
    const inverse = 1 / value;
    this._pxJoint.setInvMassScale1(inverse);
    this._pxJoint.setInvInertiaScale1(inverse);
  }

  setBreakForce(force: number, torque: number): void {
    this._pxJoint.setBreakForce(Math.min(force, PhysXJoint._maxFloat32), Math.min(torque, PhysXJoint._maxFloat32));
  }

  destroy(): void {
    this._pxJoint.release();
    this._pxJoint = null;
  }
}

/**
 * PhysX distance joint with a spring response.
 */
export class PhysXSpringJoint extends PhysXJoint implements ISpringJoint {
  constructor(physXPhysics: PhysXPhysics, actor: PhysXActor, connectedActor: PhysXActor | null) {
    super(physXPhysics, actor, connectedActor, "createDistanceJoint");
    this._pxJoint.setDistanceJointFlag(2, true); // eMAX_DISTANCE_ENABLED
    this._pxJoint.setDistanceJointFlag(4, true); // eMIN_DISTANCE_ENABLED
    this._pxJoint.setDistanceJointFlag(8, true); // eSPRING_ENABLED
  }

  setMinDistance(distance: number): void {
    this._pxJoint.setMinDistance(distance);
  }

  setMaxDistance(distance: number): void {
    this._pxJoint.setMaxDistance(Math.min(distance, PhysXJoint._maxFloat32));
  }

  setTolerance(tolerance: number): void {
    this._pxJoint.setTolerance(tolerance);
  }

  setStiffness(stiffness: number): void {
    this._pxJoint.setStiffness(stiffness);
  }

  setDamping(damping: number): void {
    this._pxJoint.setDamping(damping);
  }
}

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

  override setAnchor(value: Vector3): void {
    this._pxJoint.setLocalPose(0, value, this._axisRotationQuaternion);
    this._anchor = value;
  }

  override setConnectedAnchor(value: Vector3, rotation?: Quaternion): void {
    if (rotation) {
      this._connectedRotation.copyFrom(rotation);
      this._updateConnectedRotation();
    }
    this._pxJoint.setLocalPose(1, value, this._connectedAxisRotationQuaternion);
    this._connectedAnchor = value;
  }

  getAngle(): number {
    return MathUtil.radianToDegree(this._pxJoint.getAngle());
  }

  getVelocity(): number {
    return this._pxJoint.getVelocity();
  }

  setHardLimit(lowerLimit: number, upperLimit: number, contactDist: number): void {
    this._pxJoint.setHardLimit(
      PhysXHingeJoint._toLimitRadians(lowerLimit),
      PhysXHingeJoint._toLimitRadians(upperLimit),
      MathUtil.degreeToRadian(contactDist)
    );
  }

  setSoftLimit(lowerLimit: number, upperLimit: number, stiffness: number, damping: number): void {
    this._pxJoint.setSoftLimit(
      PhysXHingeJoint._toLimitRadians(lowerLimit),
      PhysXHingeJoint._toLimitRadians(upperLimit),
      stiffness,
      damping
    );
  }

  setDriveVelocity(velocity: number): void {
    this._pxJoint.setDriveVelocity(MathUtil.clamp(velocity, -PhysXJoint._maxFloat32, PhysXJoint._maxFloat32), false);
  }

  setDriveForceLimit(limit: number): void {
    this._pxJoint.setDriveForceLimit(Math.min(limit, PhysXJoint._maxFloat32));
  }

  setDriveGearRatio(ratio: number): void {
    this._pxJoint.setDriveGearRatio(ratio);
  }

  setLimitEnabled(enabled: boolean): void {
    this._pxJoint.setRevoluteJointFlag(1, enabled); // eLIMIT_ENABLED
  }

  setDriveEnabled(enabled: boolean): void {
    this._pxJoint.setRevoluteJointFlag(2, enabled); // eDRIVE_ENABLED
  }

  setDriveFreeSpin(enabled: boolean): void {
    this._pxJoint.setRevoluteJointFlag(4, enabled); // eDRIVE_FREESPIN
  }

  private _updateConnectedRotation(): void {
    Quaternion.multiply(this._connectedRotation, this._axisRotationQuaternion, this._connectedAxisRotationQuaternion);
  }
}
