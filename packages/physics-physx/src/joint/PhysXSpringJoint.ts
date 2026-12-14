import type { PhysXApi, PxSpringJointHandle } from "../PhysXApi";
import { ISpringJoint } from "@galacean/engine-design";
import { PhysXActor } from "../PhysXActor";

import { PhysXJoint } from "./PhysXJoint";

/**
 * PhysX distance joint with a spring response.
 */
export class PhysXSpringJoint extends PhysXJoint<PxSpringJointHandle> implements ISpringJoint {
  constructor(api: PhysXApi, actor: PhysXActor, connectedActor: PhysXActor | null) {
    super(api, api._pxCreateDistanceJoint(actor._pxActor, connectedActor?._pxActor ?? 0));
  }

  setMinDistance(distance: number): void {
    this._physX._pxSpringSetMinDistance(this._pxJoint, distance);
  }

  setMaxDistance(distance: number): void {
    this._physX._pxSpringSetMaxDistance(this._pxJoint, Math.min(distance, PhysXJoint._maxFloat32));
  }

  setTolerance(tolerance: number): void {
    this._physX._pxSpringSetTolerance(this._pxJoint, tolerance);
  }

  setStiffness(stiffness: number): void {
    this._physX._pxSpringSetStiffness(this._pxJoint, stiffness);
  }

  setDamping(damping: number): void {
    this._physX._pxSpringSetDamping(this._pxJoint, damping);
  }
}
