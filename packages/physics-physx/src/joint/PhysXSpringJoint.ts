import { ISpringJoint } from "@galacean/engine-design";
import { PhysXActor } from "../PhysXActor";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXJoint } from "./PhysXJoint";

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
