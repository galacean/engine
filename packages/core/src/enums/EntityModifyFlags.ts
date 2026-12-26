/**
 * The entity modify flags.
 */
export enum EntityModifyFlags {
  /** The parent changes. */
  Parent = 0x1,
  /** The child changes. */
  Child = 0x2
}

/**
 * @internal
 */
export const enum EntityHierarchyModifyFlags {
  // The direct parent is unchanged, but an ancestor changed parents.
  AncestorParent = 0x40
}
