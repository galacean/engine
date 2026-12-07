import { Quaternion, Vector3 } from "@galacean/engine-math";
import { IPhysicsShape } from "./IPhysicsShape";

/**
 * Interface of a native rigid actor that holds physics shapes.
 * @remarks Collision layers belong to the shapes attached to the actor.
 */
export interface IPhysicsActor {
  /**
   * Set the world-space pose of the actor.
   * @param position - The world-space position
   * @param rotation - The world-space rotation
   */
  setWorldTransform(position: Vector3, rotation: Quaternion): void;

  /**
   * Attach a shape.
   * @param shape - Shape to attach
   */
  addShape(shape: IPhysicsShape): void;

  /**
   * Detach an attached shape.
   * @param shape - The attached shape
   */
  removeShape(shape: IPhysicsShape): void;

  /**
   * Replace an attached shape with one that carries the same collider ID.
   * @param previousShape - The currently attached shape
   * @param newShape - The replacement shape
   */
  replaceShape(previousShape: IPhysicsShape, newShape: IPhysicsShape): void;

  /**
   * Release the actor and detach its shapes. The caller retains the shapes for reuse or destruction.
   */
  destroy(): void;
}

/**
 * Native dynamic rigid actor.
 * @remarks Setting its world transform immediately also updates any pending kinematic target.
 */
export interface IDynamicActor extends IPhysicsActor {
  /**
   * Write the current world-space pose of the actor.
   * @param outPosition - Receives the position
   * @param outRotation - Receives the rotation
   */
  getWorldTransform(outPosition: Vector3, outRotation: Quaternion): void;

  /**
   * Sets the linear damping coefficient.
   * @param value - Linear damping coefficient
   */
  setLinearDamping(value: number): void;

  /**
   * Sets the angular damping coefficient.
   * @param value - Angular damping coefficient
   */
  setAngularDamping(value: number): void;

  /**
   * Get the linear velocity of the actor.
   * @param out - The linear velocity of the actor
   */
  getLinearVelocity(out: Vector3): Vector3;

  /**
   * Sets the linear velocity of the actor.
   * @param value - New linear velocity of actor
   */
  setLinearVelocity(value: Vector3): void;

  /**
   * Gets the actor's angular velocity in radians per second.
   * @param out - The angular velocity of the actor
   */
  getAngularVelocity(out: Vector3): Vector3;

  /**
   * Sets the actor's angular velocity in radians per second.
   * @param value - New angular velocity of actor
   */
  setAngularVelocity(value: Vector3): void;

  /**
   * Sets any supplied explicit mass, center of mass, and diagonal inertia tensor (in the actor's local frame) without
   * recomputing automatic properties from attached shapes. Omitted properties remain unchanged.
   */
  setMassProperties(mass?: number, centerOfMass?: Vector3, inertiaTensor?: Vector3): void;

  /**
   * Updates the mass and recomputes automatic center of mass and/or inertia properties from attached solid shapes,
   * preserving any non-null manual overrides. A manual diagonal inertia tensor applies in the actor's local frame.
   * @param mass - Mass to apply. Zero gives infinite translational mass and uses unit mass for automatic inertia.
   * @param centerOfMass - Manual center of mass to preserve, or null to compute automatically
   * @param inertiaTensor - Manual diagonal inertia tensor to preserve, or null to compute automatically
   */
  updateMassAndInertia(mass: number, centerOfMass: Vector3 | null, inertiaTensor: Vector3 | null): void;

  /**
   * Gets the center of mass relative to the actor.
   * @param out - The center of mass of the actor
   */
  getCenterOfMass(out: Vector3): Vector3;

  /**
   * Gets the inertia tensor of the actor.
   * @param out - The mass space inertia tensor of the actor
   */
  getInertiaTensor(out: Vector3): Vector3;

  /**
   * Sets the actor's maximum angular velocity in radians per second.
   * @param value - Max allowable angular velocity for actor
   */
  setMaxAngularVelocity(value: number): void;

  /**
   * Sets the maximum depenetration velocity permitted to be introduced by the solver.
   * @param value - The maximum velocity to de-penetrate
   */
  setMaxDepenetrationVelocity(value: number): void;

  /**
   * Sets the mass-normalized kinetic energy threshold below which an actor may go to sleep.
   * @param value - Energy below which an actor may go to sleep
   */
  setSleepThreshold(value: number): void;

  /**
   * Sets the number of solver position iterations for the body.
   * @param positionIterations - Number of position iterations
   */
  setSolverIterations(positionIterations: number): void;

  /**
   * Whether the actor is affected by gravity.
   */
  setUseGravity(value: boolean): void;

  /**
   * Applies the kinematic state and CCD together so the backend can select the supported detection method.
   * @param isKinematic - Whether the dynamic actor is kinematic
   * @param useCCD - Whether to use continuous collision detection
   */
  setMotionState(isKinematic: boolean, useCCD: boolean): void;

  /**
   * Sets rigid dynamic lock flags.
   * @param flags - The constraint flags to apply
   */
  setConstraints(flags: RigidbodyConstraints): void;

  /**
   * Applies a world-space force at the center of mass.
   * @param force - World-space force
   */
  addForce(force: Vector3): void;

  /**
   * Applies a world-space force at a world-space position.
   * @param force - World-space force vector
   * @param position - The world-space position where the force is applied
   */
  addForceAtPosition(force: Vector3, position: Vector3): void;

  /**
   * Applies a world-space torque to the dynamic actor.
   * @param torque - World-space torque
   */
  addTorque(torque: Vector3): void;

  /**
   * Set a world-space target pose for the next simulation step.
   * @param position - The target position, or null to preserve the pending or current position
   * @param rotation - The target rotation, or null to preserve the pending or current rotation
   */
  move(position: Vector3 | null, rotation: Quaternion | null): void;

  /**
   * Forces an actor to sleep at least one frame.
   */
  sleep(): void;

  /**
   * Returns whether the actor is sleeping.
   */
  isSleeping(): boolean;

  /**
   * Forces an actor to wake up.
   */
  wakeUp(): void;
}

/**
 * Use these flags to constrain motion of a Rigidbody.
 */
export enum RigidbodyConstraints {
  /** Not Freeze. */
  None = 0,
  /** Freeze motion along the world X-axis. */
  FreezePositionX = 1,
  /** Freeze motion along the world Y-axis. */
  FreezePositionY = 2,
  /** Freeze motion along the world Z-axis. */
  FreezePositionZ = 4,
  /** Freeze rotation about the world X-axis. */
  FreezeRotationX = 8,
  /** Freeze rotation about the world Y-axis. */
  FreezeRotationY = 16,
  /** Freeze rotation about the world Z-axis. */
  FreezeRotationZ = 32,
  /** Freeze translation along all axes. */
  FreezePosition = FreezePositionX | FreezePositionY | FreezePositionZ,
  /** Freeze rotation about all axes. */
  FreezeRotation = FreezeRotationX | FreezeRotationY | FreezeRotationZ,
  /** Freeze all translation and rotation. */
  FreezeAll = FreezePosition | FreezeRotation
}
