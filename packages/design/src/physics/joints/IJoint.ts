import { Quaternion, Vector3 } from "@galacean/engine-math";

/**
 * Common configuration for native joints.
 * @remarks New joints have identity local frames, unit mass and inertia multipliers,
 * and unlimited break force and torque. Implementations may retain each anchor by reference
 * until that anchor is set again or the joint is destroyed. Treat the anchor as read-only.
 */
export interface IJoint {
  /**
   * Set the anchor and optionally the rotation in the connected actor's frame or in world space.
   * @param value - The connected anchor.
   * @param rotation - A temporary rotation. Copy it during this call if needed later.
   * Omit it to keep the current rotation.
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
   */
  setBreakForce(force: number, torque: number): void;

  /**
   * Destroy the joint.
   */
  destroy(): void;
}
