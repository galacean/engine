import { Quaternion, Vector3 } from "@galacean/engine";
import { IJoint } from "@galacean/engine-design";
import { PhysXActor } from "../PhysXActor";
import { PhysXPhysics } from "../PhysXPhysics";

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
  }
}
