import { IDynamicActor, IPhysicsActor, RigidbodyConstraints } from "@galacean/engine-design";
import { Quaternion, Utils, Vector3 } from "@galacean/engine";
import type { PhysXPhysics } from "./PhysXPhysics";
import type { PhysXPhysicsScene } from "./PhysXPhysicsScene";
import { PhysXShape } from "./PhysXShape";

/**
 * PhysX rigid actor with a set of attached shapes.
 */
export class PhysXActor implements IPhysicsActor {
  /** @internal */
  _scene: PhysXPhysicsScene | null;
  /** @internal */
  readonly _pxActor: any;
  /** @internal */
  _shapeIds = new Array<number>();

  constructor(
    physics: PhysXPhysics,
    position: Vector3,
    rotation: Quaternion,
    create: "createRigidStatic" | "createRigidDynamic"
  ) {
    const { x, y, z } = position;
    this._pxActor = physics._pxPhysics[create](x, y, z, rotation.x, rotation.y, rotation.z, rotation.w);
  }

  addShape(shape: PhysXShape): void {
    this._pxActor.attachShape(shape._pxShape);
    this._shapeIds.push(shape._id);
  }

  removeShape(shape: PhysXShape): void {
    this._pxActor.detachShape(shape._pxShape, true);
    Utils.removeFromArray(this._shapeIds, shape._id);
    this._scene?._removeShape(shape._id);
  }

  replaceShape(previousShape: PhysXShape, newShape: PhysXShape): void {
    this._pxActor.attachShape(newShape._pxShape);
    this._pxActor.detachShape(previousShape._pxShape, true);
    // Keep trigger overlaps tied to this collider ID across shape replacement.
    this._scene?._replaceShape(newShape._id);
  }

  setWorldTransform(position: Vector3, rotation: Quaternion): void {
    this._pxActor.setWorldPose(position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w);
  }

  destroy(): void {
    this._pxActor.release();
  }
}

/**
 * Dynamic PhysX rigid actor controlled by forces or kinematic motion.
 */
export class PhysXDynamicActor extends PhysXActor implements IDynamicActor {
  private static readonly _identityRotation = new Quaternion();

  private readonly _physX: any;

  constructor(physics: PhysXPhysics, position: Vector3, rotation: Quaternion) {
    super(physics, position, rotation, "createRigidDynamic");
    this._physX = physics._physX;
  }

  getWorldTransform(outPosition: Vector3, outRotation: Quaternion): void {
    const { translation, rotation } = this._pxActor.getGlobalPose();
    outPosition.copyFrom(translation);
    outRotation.copyFrom(rotation);
  }

  setLinearDamping(value: number): void {
    this._pxActor.setLinearDamping(value);
  }

  setAngularDamping(value: number): void {
    this._pxActor.setAngularDamping(value);
  }

  getLinearVelocity(out: Vector3): Vector3 {
    return out.copyFrom(this._pxActor.getLinearVelocity());
  }

  setLinearVelocity(value: Vector3): void {
    this._pxActor.setLinearVelocity(value.x, value.y, value.z, true);
  }

  getAngularVelocity(out: Vector3): Vector3 {
    return out.copyFrom(this._pxActor.getAngularVelocity());
  }

  setAngularVelocity(value: Vector3): void {
    this._pxActor.setAngularVelocity(value.x, value.y, value.z, true);
  }

  setMassProperties(mass?: number, centerOfMass?: Vector3, inertiaTensor?: Vector3): void {
    mass !== undefined && this._pxActor.setMass(mass);
    this._applyMassFrame(centerOfMass, inertiaTensor);
  }

  updateMassAndInertia(mass: number, centerOfMass: Vector3 | null, inertiaTensor: Vector3 | null): void {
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
    this._applyMassFrame(centerOfMass, inertiaTensor);
  }

  getCenterOfMass(out: Vector3): Vector3 {
    return out.copyFrom(this._pxActor.getCMassLocalPose().translation);
  }

  getInertiaTensor(out: Vector3): Vector3 {
    return out.copyFrom(this._pxActor.getMassSpaceInertiaTensor());
  }

  setMaxAngularVelocity(value: number): void {
    this._pxActor.setMaxAngularVelocity(value);
  }

  setMaxDepenetrationVelocity(value: number): void {
    this._pxActor.setMaxDepenetrationVelocity(value);
  }

  setSleepThreshold(value: number): void {
    this._pxActor.setSleepThreshold(value);
  }

  setSolverIterations(positionIterations: number): void {
    this._pxActor.setSolverIterationCounts(positionIterations, 1);
  }

  setUseGravity(value: boolean): void {
    this._pxActor.setActorFlag(this._physX.PxActorFlag.eDISABLE_GRAVITY, !value);
  }

  setMotionState(isKinematic: boolean, useCCD: boolean): void {
    const { eENABLE_CCD, eENABLE_SPECULATIVE_CCD, eKINEMATIC, eUSE_KINEMATIC_TARGET_FOR_SCENE_QUERIES } =
      this._physX.PxRigidBodyFlag;
    const actor = this._pxActor;
    // PhysX 4.1 rejects swept CCD combined with either kinematic motion or speculative CCD.
    actor.setRigidBodyFlag(isKinematic ? eENABLE_CCD : eENABLE_SPECULATIVE_CCD, false);
    actor.setRigidBodyFlag(eKINEMATIC, isKinematic);
    actor.setRigidBodyFlag(eUSE_KINEMATIC_TARGET_FOR_SCENE_QUERIES, isKinematic);
    actor.setRigidBodyFlag(isKinematic ? eENABLE_SPECULATIVE_CCD : eENABLE_CCD, useCCD);
  }

  setConstraints(flags: RigidbodyConstraints): void {
    this._pxActor.setRigidDynamicLockFlags(flags);
  }

  addForce(force: Vector3): void {
    this._pxActor.addForce(force.x, force.y, force.z, 0);
  }

  addForceAtPosition(force: Vector3, position: Vector3): void {
    const { x, y, z } = position;
    this._pxActor.addForceAtPos(force.x, force.y, force.z, x, y, z);
  }

  addTorque(torque: Vector3): void {
    this._pxActor.addTorque(torque.x, torque.y, torque.z, 0);
  }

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

  sleep(): void {
    this._pxActor.putToSleep();
  }

  isSleeping(): boolean {
    return this._pxActor.isSleeping();
  }

  wakeUp(): void {
    this._pxActor.wakeUp();
  }

  private _applyMassFrame(centerOfMass?: Vector3 | null, inertiaTensor?: Vector3 | null): void {
    const actor = this._pxActor;
    if (centerOfMass) actor.setCMassLocalPose(centerOfMass);
    if (inertiaTensor) {
      actor.setMassSpaceInertiaTensor(inertiaTensor);
      actor.setInertiaTensorRotation(PhysXDynamicActor._identityRotation);
    }
  }
}
