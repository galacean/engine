/**
 * @internal
 * Controls how the renderer handles attachment contents when finishing a render target.
 */
export enum RenderBufferStoreAction {
  /** Keep attachment contents in memory. */
  Store = 0,
  /** Discard attachment contents without writing them back to memory. */
  Discard = 1,
  /** Resolve MSAA samples to the single-sample attachment and discard the MSAA buffer. */
  Resolve = 2,
  /** Resolve MSAA samples to the single-sample attachment while keeping the MSAA buffer intact. */
  StoreAndResolve = 3
}
