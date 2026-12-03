/** Controls how the renderer handles the existing contents of a color attachment before drawing. */
export enum RenderBufferLoadAction {
  /** Preserve the existing contents of the color attachment. */
  Load = 0,
  /** Allow the renderer to discard the existing contents when the draw overwrites every pixel. */
  DontCare = 1
}
