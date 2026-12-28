import type { PhysXApi, PxJointHandle } from "../PhysXApi";
import { Quaternion, Vector3 } from "@galacean/engine";
import { IJoint } from "@galacean/engine-design";

/**
 * Shared actor frames and constraint settings for PhysX joints.
 */
export class PhysXJoint<T extends PxJointHandle = PxJointHandle> implements IJoint {
  protected static readonly _maxFloat32 = 3.4028234663852886e38;
  private static readonly _identity = new Quaternion();

  protected readonly _connectedRotation = new Quaternion();

  constructor(
    protected readonly _physX: PhysXApi,
    protected readonly _pxJoint: T
  ) {}

  setAnchor(value: Vector3): void {
    this._setLocalPose(0, value, PhysXJoint._identity);
  }

  setConnectedAnchor(value: Vector3, rotation?: Quaternion): void {
    if (rotation) this._connectedRotation.copyFrom(rotation);
    this._setLocalPose(1, value, this._connectedRotation);
  }

  setMassScale(value: number): void {
    this._physX._pxJointSetScale0(this._pxJoint, 1 / value);
  }

  setConnectedMassScale(value: number): void {
    this._physX._pxJointSetScale1(this._pxJoint, 1 / value);
  }

  setBreakForce(force: number, torque: number, jointId: number): void {
    this._physX._pxJointSetBreakForce(
      this._pxJoint,
      Math.min(force, PhysXJoint._maxFloat32),
      Math.min(torque, PhysXJoint._maxFloat32),
      jointId
    );
  }

  destroy(): void {
    this._physX._pxJointRelease(this._pxJoint);
  }

  protected _setLocalPose(index: number, p: Vector3, q: Quaternion): void {
    this._physX._pxJointSetLocalPose(this._pxJoint, index, p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  }
}
