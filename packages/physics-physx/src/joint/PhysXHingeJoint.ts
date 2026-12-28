import type { PhysXApi, PxHingeJointHandle } from "../PhysXApi";
import { MathUtil, Quaternion, Vector3 } from "@galacean/engine";
import { IHingeJoint } from "@galacean/engine-design";
import { PhysXActor } from "../PhysXActor";

import { PhysXJoint } from "./PhysXJoint";

/**
 * PhysX revolute joint.
 */
export class PhysXHingeJoint extends PhysXJoint<PxHingeJointHandle> implements IHingeJoint {
  private static _toLimitRadians(degrees: number): number {
    // Leave 3° of margin before the solver wraps the hinge angle at ±180°.
    return MathUtil.degreeToRadian(MathUtil.clamp(degrees, -177, 177));
  }

  private readonly _anchor = new Vector3();
  private readonly _connectedAnchor = new Vector3();
  private readonly _axisRotationQuaternion = new Quaternion();
  private readonly _connectedAxisRotationQuaternion = new Quaternion();

  constructor(api: PhysXApi, actor: PhysXActor, connectedActor: PhysXActor | null) {
    super(api, api._pxCreateRevoluteJoint(actor._pxActor, connectedActor?._pxActor ?? 0));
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
    this._setLocalPose(0, this._anchor, axisRotationQuaternion);
    this._updateConnectedRotation();
    this._setLocalPose(1, this._connectedAnchor, this._connectedAxisRotationQuaternion);
  }

  override setAnchor(value: Vector3): void {
    this._anchor.copyFrom(value);
    this._setLocalPose(0, this._anchor, this._axisRotationQuaternion);
  }

  override setConnectedAnchor(value: Vector3, rotation?: Quaternion): void {
    this._connectedAnchor.copyFrom(value);
    if (rotation) {
      this._connectedRotation.copyFrom(rotation);
      this._updateConnectedRotation();
    }
    this._setLocalPose(1, this._connectedAnchor, this._connectedAxisRotationQuaternion);
  }

  getAngle(): number {
    return MathUtil.radianToDegree(this._physX._pxHingeGetAngle(this._pxJoint));
  }

  getVelocity(): number {
    return MathUtil.radianToDegree(this._physX._pxHingeGetVelocity(this._pxJoint));
  }

  setHardLimit(lowerLimit: number, upperLimit: number, contactDistance: number): void {
    this._physX._pxHingeSetHardLimit(
      this._pxJoint,
      PhysXHingeJoint._toLimitRadians(lowerLimit),
      PhysXHingeJoint._toLimitRadians(upperLimit),
      MathUtil.degreeToRadian(contactDistance)
    );
  }

  setSoftLimit(lowerLimit: number, upperLimit: number, stiffness: number, damping: number): void {
    this._physX._pxHingeSetSoftLimit(
      this._pxJoint,
      PhysXHingeJoint._toLimitRadians(lowerLimit),
      PhysXHingeJoint._toLimitRadians(upperLimit),
      stiffness,
      damping
    );
  }

  setDriveVelocity(velocity: number): void {
    this._physX._pxHingeSetDriveVelocity(
      this._pxJoint,
      MathUtil.clamp(MathUtil.degreeToRadian(velocity), -PhysXJoint._maxFloat32, PhysXJoint._maxFloat32)
    );
  }

  setDriveForceLimit(limit: number): void {
    this._physX._pxHingeSetDriveForceLimit(this._pxJoint, Math.min(limit, PhysXJoint._maxFloat32));
  }

  setDriveGearRatio(ratio: number): void {
    this._physX._pxHingeSetDriveGearRatio(this._pxJoint, ratio);
  }

  setLimitEnabled(enabled: boolean): void {
    this._physX._pxHingeSetFlag(this._pxJoint, 1, enabled ? 1 : 0); // eLIMIT_ENABLED
  }

  setDriveEnabled(enabled: boolean): void {
    this._physX._pxHingeSetFlag(this._pxJoint, 2, enabled ? 1 : 0); // eDRIVE_ENABLED
  }

  setDriveFreeSpin(enabled: boolean): void {
    this._physX._pxHingeSetFlag(this._pxJoint, 4, enabled ? 1 : 0); // eDRIVE_FREESPIN
  }

  private _updateConnectedRotation(): void {
    Quaternion.multiply(this._connectedRotation, this._axisRotationQuaternion, this._connectedAxisRotationQuaternion);
  }
}
