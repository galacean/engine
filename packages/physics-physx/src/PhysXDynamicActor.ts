import type { PxDynamicActorHandle } from "./PhysXApi";
import { Quaternion, Vector3 } from "@galacean/engine";
import { IDynamicActor, RigidbodyConstraints } from "@galacean/engine-design";
import { PhysXActor } from "./PhysXActor";

/**
 * Dynamic PhysX rigid actor controlled by forces or kinematic motion.
 */
export class PhysXDynamicActor extends PhysXActor<PxDynamicActorHandle> implements IDynamicActor {
  private static readonly _tempInertia = new Vector3();
  private static readonly _minNormalFloat32 = 2 ** -126;

  getWorldTransform(outPosition: Vector3, outRotation: Quaternion): void {
    const offset = this._physX._pxBodyGetWorldPose(this._pxActor) >>> 2;
    const heap = this._physX.HEAPF32;
    outPosition.copyFromArray(heap, offset);
    outRotation.copyFromArray(heap, offset + 3);
  }

  setLinearDamping(value: number): void {
    this._physX._pxBodySetLinearDamping(this._pxActor, value);
  }

  setAngularDamping(value: number): void {
    this._physX._pxBodySetAngularDamping(this._pxActor, value);
  }

  getLinearVelocity(out: Vector3): Vector3 {
    const offset = this._physX._pxBodyGetLinearVelocity(this._pxActor) >>> 2;
    return out.copyFromArray(this._physX.HEAPF32, offset);
  }

  setLinearVelocity(value: Vector3): void {
    this._physX._pxBodySetLinearVelocity(this._pxActor, value.x, value.y, value.z);
  }

  getAngularVelocity(out: Vector3): Vector3 {
    const offset = this._physX._pxBodyGetAngularVelocity(this._pxActor) >>> 2;
    return out.copyFromArray(this._physX.HEAPF32, offset);
  }

  setAngularVelocity(value: Vector3): void {
    this._physX._pxBodySetAngularVelocity(this._pxActor, value.x, value.y, value.z);
  }

  setMassProperties(mass?: number, centerOfMass?: Vector3, inertiaTensor?: Vector3): void {
    this._setMass(false, mass, centerOfMass, inertiaTensor);
  }

  updateMassAndInertia(mass: number, centerOfMass: Vector3 | null, inertiaTensor: Vector3 | null): void {
    this._setMass(true, mass, centerOfMass, inertiaTensor);
    if (inertiaTensor) return;

    // PhysX stores inverse moments. Scaling by the requested mass can overflow their reciprocals,
    // which then read back as zero. Only an explicitly authored zero should lock an axis.
    const { x, y, z } = this.getInertiaTensor(PhysXDynamicActor._tempInertia);
    if (Math.min(x, y, z) < PhysXDynamicActor._minNormalFloat32 || !Number.isFinite(Math.max(x, y, z))) {
      this.setMassProperties(undefined, undefined, Vector3._one);
    }
  }

  getCenterOfMass(out: Vector3): Vector3 {
    const offset = this._physX._pxBodyGetCenterOfMass(this._pxActor) >>> 2;
    return out.copyFromArray(this._physX.HEAPF32, offset);
  }

  getInertiaTensor(out: Vector3): Vector3 {
    const offset = this._physX._pxBodyGetInertiaTensor(this._pxActor) >>> 2;
    return out.copyFromArray(this._physX.HEAPF32, offset);
  }

  setMaxAngularVelocity(value: number): void {
    this._physX._pxBodySetMaxAngularVelocity(this._pxActor, value);
  }

  setMaxDepenetrationVelocity(value: number): void {
    this._physX._pxBodySetMaxDepenetrationVelocity(this._pxActor, value);
  }

  setSleepThreshold(value: number): void {
    this._physX._pxBodySetSleepThreshold(this._pxActor, value);
  }

  setSolverIterations(positionIterations: number): void {
    this._physX._pxBodySetSolverIterations(this._pxActor, positionIterations);
  }

  setUseGravity(value: boolean): void {
    this._physX._pxBodySetUseGravity(this._pxActor, value ? 1 : 0);
  }

  setMotionState(isKinematic: boolean, useCCD: boolean): void {
    this._physX._pxBodySetMotionState(this._pxActor, isKinematic ? 1 : 0, useCCD ? 1 : 0);
  }

  setConstraints(flags: RigidbodyConstraints): void {
    this._physX._pxBodySetConstraints(this._pxActor, flags);
  }

  addForce(force: Vector3): void {
    this._physX._pxBodyAddForce(this._pxActor, force.x, force.y, force.z);
  }

  addForceAtPosition(force: Vector3, position: Vector3): void {
    const { x, y, z } = position;
    this._physX._pxBodyAddForceAtPosition(this._pxActor, force.x, force.y, force.z, x, y, z);
  }

  addTorque(torque: Vector3): void {
    this._physX._pxBodyAddTorque(this._pxActor, torque.x, torque.y, torque.z);
  }

  move(position: Vector3 | null, rotation: Quaternion | null): void {
    this._physX._pxBodyMove(
      this._pxActor,
      position ? 1 : 0,
      position?.x ?? 0,
      position?.y ?? 0,
      position?.z ?? 0,
      rotation ? 1 : 0,
      rotation?.x ?? 0,
      rotation?.y ?? 0,
      rotation?.z ?? 0,
      rotation?.w ?? 1
    );
  }

  sleep(): void {
    this._physX._pxBodySleep(this._pxActor);
  }

  isSleeping(): boolean {
    return this._physX._pxBodyIsSleeping(this._pxActor) !== 0;
  }

  wakeUp(): void {
    this._physX._pxBodyWakeUp(this._pxActor);
  }

  private _setMass(compute: boolean, mass?: number, center?: Vector3 | null, inertia?: Vector3 | null): void {
    this._physX._pxBodySetMass(
      this._pxActor,
      compute ? 1 : 0,
      mass !== undefined ? 1 : 0,
      mass ?? 0,
      center ? 1 : 0,
      center?.x ?? 0,
      center?.y ?? 0,
      center?.z ?? 0,
      inertia ? 1 : 0,
      inertia?.x ?? 0,
      inertia?.y ?? 0,
      inertia?.z ?? 0
    );
  }
}
