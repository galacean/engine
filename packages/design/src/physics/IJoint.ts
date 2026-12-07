import { Quaternion, Vector3 } from "@galacean/engine-math";

/**
 * Common configuration for native joints.
 * @remarks New joints have identity local frames, unit mass and inertia multipliers,
 * and unlimited break force and torque.
 */
export interface IJoint {
  /**
   * Set the anchor and optionally the rotation in the connected actor's frame or in world space.
   */
  setConnectedAnchor(value: Vector3, rotation?: Quaternion): void;

  /**
   * Set the anchor in the owning actor’s frame.
   */
  setAnchor(value: Vector3): void;

  /**
   * Set the connected actor’s mass and inertia multiplier for this constraint.
   */
  setConnectedMassScale(value: number): void;

  /**
   * Set the owning actor’s mass and inertia multiplier for this constraint.
   */
  setMassScale(value: number): void;

  /**
   * Set the maximum force and torque the joint can apply before breaking.
   */
  setBreakForce(force: number, torque: number): void;

  /**
   * Destroy the joint.
   */
  destroy(): void;
}

/**
 * A spring joint that constrains the distance between two anchors.
 */
export interface ISpringJoint extends IJoint {
  /**
   * Set the allowed minimum distance for the joint.
   * @param distance the minimum distance
   */
  setMinDistance(distance: number): void;

  /**
   * Set the allowed maximum distance for the joint.
   * @param distance the maximum distance
   */
  setMaxDistance(distance: number): void;

  /**
   * Set the error tolerance of the joint.
   * @param tolerance the distance beyond the allowed range at which the joint becomes active
   */
  setTolerance(tolerance: number): void;

  /**
   * Set the strength of the joint spring.
   * @param stiffness the spring strength of the joint
   */
  setStiffness(stiffness: number): void;

  /**
   * Set the damping of the joint spring.
   * @param damping the degree of damping of the joint spring
   */
  setDamping(damping: number): void;
}

/**
 * A joint that allows rotation around one axis.
 * @remarks The initial axis is local +X, and the drive and limits are disabled.
 */
export interface IHingeJoint extends IJoint {
  /**
   * Set the normalized hinge axis in the owning actor’s frame.
   */
  setAxis(value: Vector3): void;

  /**
   * The current angle in degrees of the joint relative to its rest position.
   */
  getAngle(): number;

  /**
   * The signed relative angular velocity along the hinge axis in radians per second.
   */
  getVelocity(): number;

  /**
   * Set an angular hard limit.
   * @param lowerLimit - The lower angle in degrees
   * @param upperLimit - The upper angle in degrees
   * @param contactDist - How far inside the limit it becomes active, in degrees
   */
  setHardLimit(lowerLimit: number, upperLimit: number, contactDist: number): void;

  /**
   * Set an angular limit with spring response.
   * @param lowerLimit - The lower angle in degrees
   * @param upperLimit - The upper angle in degrees
   * @param stiffness - The limit spring stiffness
   * @param damping - The limit spring damping
   */
  setSoftLimit(lowerLimit: number, upperLimit: number, stiffness: number, damping: number): void;

  /**
   * Set the drive target velocity.
   * @param velocity - Target angular velocity in radians per second.
   */
  setDriveVelocity(velocity: number): void;

  /**
   * Set the maximum torque the drive can exert.
   * @param limit - The maximum torque
   */
  setDriveForceLimit(limit: number): void;

  /**
   * Set the gear ratio for the drive.
   * @param ratio - The gear ratio
   */
  setDriveGearRatio(ratio: number): void;

  /**
   * Enable or disable angular limits.
   * @param enabled - Whether angular limits are enforced
   */
  setLimitEnabled(enabled: boolean): void;

  /**
   * Enable or disable the angular drive motor.
   * @param enabled - Whether the drive motor is active
   */
  setDriveEnabled(enabled: boolean): void;

  /**
   * Enable or disable free spin when exceeding target drive velocity.
   * @param enabled - Whether free spin is allowed
   */
  setDriveFreeSpin(enabled: boolean): void;
}
