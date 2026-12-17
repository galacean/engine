/**
 * The entity modify flags.
 */
export enum EntityModifyFlags {
  /** The parent changes. */
  Parent = 0x1,
  /** The child changes. */
  Child = 0x2,
  // 0x4 and 0x8 are used by EntityUIModifyFlags.
  /** @internal The local Rigidbody may have changed collider ownership. */
  RigidbodyChanged = 0x10
}
