import { Quaternion, Vector3 } from "@galacean/engine-math";

/**
 * Common configuration for native joints.
 * @remarks New joints have identity local frames, unit mass and inertia multipliers,
 * and unlimited break force and torque. Treat vector and quaternion inputs as read-only.
 * Copy any values needed after the call.
 */
export interface IJoint {
  /**
   * Set the anchor and optionally the rotation in the connected actor's frame or in world space.
   * @param value - The connected anchor.
   * @param rotation - The connected rotation. Omit it to keep the current rotation.
   */
  setConnectedAnchor(value: Vector3, rotation?: Quaternion): void;

  /**
   * Set the anchor in the owning actor’s frame.
   */
  setAnchor(value: Vector3): void;

  /**
   * Set the connected actor’s mass and inertia multiplier for this constraint.
   */
  setConnectedMassScale?(value: number): void;

  /**
   * Set the owning actor’s mass and inertia multiplier for this constraint.
   */
  setMassScale?(value: number): void;

  /**
   * Set the maximum force and torque the joint can apply before breaking.
   * @param jointId - ID to report in IPhysicsEvents.brokenJointIds when the constraint breaks.
   */
  setBreakForce(force: number, torque: number, jointId: number): void;

  /**
   * Destroy the joint.
   */
  destroy(): void;
}
