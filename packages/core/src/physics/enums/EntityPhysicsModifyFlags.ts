// Extends EntityModifyFlags. EntityUIModifyFlags uses 0x4 and 0x8.
/**
 * @internal
 */
export const enum EntityPhysicsModifyFlags {
  // Recheck collider ownership when the local RigidBody is enabled in the scene or destroyed.
  RigidBodyChanged = 0x10,
  // The local RigidBody switched between dynamic and kinematic motion.
  RigidBodyIsKinematicChanged = 0x20
}
