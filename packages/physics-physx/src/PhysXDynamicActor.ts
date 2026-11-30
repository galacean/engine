import { ForceMode, IDynamicActor, RigidbodyConstraints } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine";
import { PhysXActor } from "./PhysXActor";
import { PhysXPhysics } from "./PhysXPhysics";

/**
 * Dynamic PhysX rigid actor controlled by forces or kinematic motion.
 */
export class PhysXDynamicActor extends PhysXActor implements IDynamicActor {
  private readonly _physXPhysics: PhysXPhysics;

  constructor(physXPhysics: PhysXPhysics, position: Vector3, rotation: Quaternion) {
    super();
    this._physXPhysics = physXPhysics;
    this._pxActor = physXPhysics._pxPhysics.createRigidDynamic(
      position.x,
      position.y,
      position.z,
      rotation.x,
      rotation.y,
      rotation.z,
      rotation.w
    );
  }

  /**
   * {@inheritDoc IDynamicActor.setLinearDamping }
   */
  setLinearDamping(value: number): void {
    this._pxActor.setLinearDamping(value);
  }

  /**
   * {@inheritDoc IDynamicActor.setAngularDamping }
   */
  setAngularDamping(value: number): void {
    this._pxActor.setAngularDamping(value);
  }

  /**
   * {@inheritDoc IDynamicActor.getLinearVelocity }
   */
  getLinearVelocity(out: Vector3): Vector3 {
    const velocity = this._pxActor.getLinearVelocity();
    return out.set(velocity.x, velocity.y, velocity.z);
  }

  /**
   * {@inheritDoc IDynamicActor.setLinearVelocity }
   */
  setLinearVelocity(value: Vector3): void {
    this._pxActor.setLinearVelocity(value.x, value.y, value.z, true);
  }

  /**
   * {@inheritDoc IDynamicActor.getAngularVelocity }
   */
  getAngularVelocity(out: Vector3): Vector3 {
    const velocity = this._pxActor.getAngularVelocity();
    return out.set(velocity.x, velocity.y, velocity.z);
  }

  /**
   * {@inheritDoc IDynamicActor.setAngularVelocity }
   */
  setAngularVelocity(value: Vector3): void {
    this._pxActor.setAngularVelocity(value.x, value.y, value.z, true);
  }

  /** {@inheritDoc IDynamicActor.setMassProperties } */
  setMassProperties(
    mass?: number,
    centerOfMass?: Vector3,
    inertiaTensor?: Vector3,
    inertiaTensorRotation?: Quaternion
  ): void {
    const actor = this._pxActor;
    mass !== undefined && actor.setMass(mass);
    centerOfMass && actor.setCMassLocalPose(centerOfMass);
    inertiaTensor && actor.setMassSpaceInertiaTensor(inertiaTensor);
    inertiaTensorRotation && actor.setInertiaTensorRotation(inertiaTensorRotation);
  }

  /** {@inheritDoc IDynamicActor.updateMassAndInertia } */
  updateMassAndInertia(
    mass: number,
    centerOfMass: Vector3 | null,
    inertiaTensor: Vector3 | null,
    inertiaTensorRotation: Quaternion | null
  ): void {
    const actor = this._pxActor;
    // Unit density computes the solid shapes' centroid and inertia in their mass frame.
    // Uniformly scaling the mass scales the diagonal without changing the principal axes.
    const inertiaMass = mass || 1;
    const unitMass = actor.setDensity(1, centerOfMass === null, inertiaTensor === null);
    if (unitMass === 0) {
      // The explicit-mass solver also sets the defaults for an empty body.
      const computed = actor.setMassAndUpdateInertia(inertiaMass);
      if (!computed || mass === 0) actor.setMass(mass);
    } else {
      if (unitMass !== mass) actor.setMass(mass);
      if (!inertiaTensor && unitMass !== inertiaMass) {
        const diagonal = actor.getMassSpaceInertiaTensor();
        const scale = inertiaMass / unitMass;
        diagonal.x *= scale;
        diagonal.y *= scale;
        diagonal.z *= scale;
        actor.setMassSpaceInertiaTensor(diagonal);
      }
    }
    centerOfMass && actor.setCMassLocalPose(centerOfMass);
    inertiaTensor && actor.setMassSpaceInertiaTensor(inertiaTensor);
    inertiaTensorRotation && actor.setInertiaTensorRotation(inertiaTensorRotation);
  }

  /**
   * {@inheritDoc IDynamicActor.getCenterOfMass }
   */
  getCenterOfMass(out: Vector3): Vector3 {
    const { translation } = this._pxActor.getCMassLocalPose();
    return out.set(translation.x, translation.y, translation.z);
  }

  /**
   * {@inheritDoc IDynamicActor.getInertiaTensor }
   */
  getInertiaTensor(out: Vector3): Vector3 {
    const inertia = this._pxActor.getMassSpaceInertiaTensor();
    return out.set(inertia.x, inertia.y, inertia.z);
  }

  /** {@inheritDoc IDynamicActor.getInertiaTensorRotation} */
  getInertiaTensorRotation(out: Quaternion): Quaternion {
    return out.copyFrom(this._pxActor.getCMassLocalPose().rotation);
  }

  /** {@inheritDoc IDynamicActor.setDensity } */
  setDensity(density: number, automaticCenterOfMass: boolean, automaticInertiaTensor: boolean): number {
    return this._pxActor.setDensity(density, automaticCenterOfMass, automaticInertiaTensor);
  }

  /** {@inheritDoc IDynamicActor.setMaxLinearVelocity} */
  setMaxLinearVelocity(value: number): void {
    this._pxActor.setMaxLinearVelocity(value);
  }

  /** {@inheritDoc IDynamicActor.setMaxAngularVelocity} */
  setMaxAngularVelocity(value: number): void {
    this._pxActor.setMaxAngularVelocity(value);
  }

  /**
   * {@inheritDoc IDynamicActor.setMaxDepenetrationVelocity }
   */
  setMaxDepenetrationVelocity(value: number): void {
    this._pxActor.setMaxDepenetrationVelocity(value);
  }

  /**
   * {@inheritDoc IDynamicActor.setSleepThreshold }
   */
  setSleepThreshold(value: number): void {
    this._pxActor.setSleepThreshold(value);
  }

  /**
   * {@inheritDoc IDynamicActor.setSolverIterations }
   */
  setSolverIterations(positionIterations: number, velocityIterations: number): void {
    this._pxActor.setSolverIterationCounts(positionIterations, velocityIterations);
  }

  /**
   * {@inheritDoc IDynamicActor.setUseGravity }
   */
  setUseGravity(value: boolean): void {
    this._pxActor.setActorFlag(this._physXPhysics._physX.PxActorFlag.eDISABLE_GRAVITY, !value);
  }

  /**
   * {@inheritDoc IDynamicActor.setMotionState }
   */
  setMotionState(isKinematic: boolean, useCCD: boolean): void {
    const { eENABLE_CCD, eENABLE_SPECULATIVE_CCD, eKINEMATIC, eUSE_KINEMATIC_TARGET_FOR_SCENE_QUERIES } =
      this._physXPhysics._physX.PxRigidBodyFlag;
    const actor = this._pxActor;
    // PhysX 4.1 rejects swept CCD combined with either kinematic motion or speculative CCD.
    actor.setRigidBodyFlag(isKinematic ? eENABLE_CCD : eENABLE_SPECULATIVE_CCD, false);
    actor.setRigidBodyFlag(eKINEMATIC, isKinematic);
    actor.setRigidBodyFlag(eUSE_KINEMATIC_TARGET_FOR_SCENE_QUERIES, isKinematic);
    actor.setRigidBodyFlag(isKinematic ? eENABLE_SPECULATIVE_CCD : eENABLE_CCD, useCCD);
  }

  /**
   * {@inheritDoc IDynamicActor.setConstraints }
   */
  setConstraints(flags: RigidbodyConstraints): void {
    this._pxActor.setRigidDynamicLockFlags(flags);
  }

  /**
   * {@inheritDoc IDynamicActor.addForce }
   */
  addForce(force: Vector3, mode: ForceMode): void {
    this._pxActor.addForce(force.x, force.y, force.z, this._physXPhysics._physX.PxForceMode.values[mode]);
  }

  /**
   * {@inheritDoc IDynamicActor.addForceAtPosition }
   */
  addForceAtPosition(force: Vector3, position: Vector3, impulse: boolean): void {
    const { x, y, z } = position;
    const actor = this._pxActor;
    if (impulse) {
      actor.addImpulseAtPos(force.x, force.y, force.z, x, y, z);
    } else {
      actor.addForceAtPos(force.x, force.y, force.z, x, y, z);
    }
  }

  /**
   * {@inheritDoc IDynamicActor.addTorque }
   */
  addTorque(torque: Vector3, mode: ForceMode): void {
    this._pxActor.addTorque(torque.x, torque.y, torque.z, this._physXPhysics._physX.PxForceMode.values[mode]);
  }

  /**
   * {@inheritDoc IDynamicActor.move }
   */
  move(position: Vector3 | null, rotation: Quaternion | null): void {
    this._pxActor.moveKinematic(
      position !== null,
      position?.x ?? 0,
      position?.y ?? 0,
      position?.z ?? 0,
      rotation !== null,
      rotation?.x ?? 0,
      rotation?.y ?? 0,
      rotation?.z ?? 0,
      rotation?.w ?? 1
    );
  }

  /**
   * {@inheritDoc IDynamicActor.sleep }
   */
  sleep(): void {
    this._pxActor.putToSleep();
  }

  /**
   * {@inheritDoc IDynamicActor.isSleeping }
   */
  isSleeping(): boolean {
    return this._pxActor.isSleeping();
  }

  /**
   * {@inheritDoc IDynamicActor.wakeUp }
   */
  wakeUp(): void {
    this._pxActor.wakeUp();
  }
}
