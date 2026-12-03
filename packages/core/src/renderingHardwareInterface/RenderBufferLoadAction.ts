/**
 * @internal
 * Controls how the renderer handles existing color attachment contents before drawing.
 */
export enum RenderBufferLoadAction {
  /** Preserve existing attachment contents. */
  Load = 0,
  /** Do not preserve existing attachment contents; unwritten pixels are undefined. */
  DontCare = 1
}
