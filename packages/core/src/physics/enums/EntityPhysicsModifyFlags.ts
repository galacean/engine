// Extends EntityModifyFlags. EntityUIModifyFlags uses 0x4 and 0x8.
/**
 * @internal
 */
export const enum EntityPhysicsModifyFlags {
  // Recheck collider ownership when the local Rigidbody is enabled in the scene or destroyed.
  RigidbodyChanged = 0x10,
  // The local Rigidbody switched between dynamic and kinematic motion.
  RigidbodyIsKinematicChanged = 0x20,
  // An ancestor Rigidbody entered or left the scene.
  AncestorRigidbodyChanged = 0x80
}
