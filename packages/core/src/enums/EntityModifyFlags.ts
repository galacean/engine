/**
 * The entity modify flags.
 */
export enum EntityModifyFlags {
  /** The parent changes. */
  Parent = 0x1,
  /** The child changes. */
  Child = 0x2
}

/** @internal */
export const enum EntityInternalModifyFlags {
  // Values 0x4 through 0x20 are used by UI and physics.
  SceneExit = 0x40
}
