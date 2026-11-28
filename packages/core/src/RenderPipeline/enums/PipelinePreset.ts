/**
 * Frame flow a configurable pipeline assembles.
 * @remarks
 * A preset only selects which built-in step list is installed; the steps themselves keep reading
 * the pipeline state they were built for. Adding a new flow means adding a preset and one factory,
 * not writing another pipeline class.
 */
export enum PipelinePreset {
  /** Single-pass forward: opaque, background, transparent, post-process. */
  Forward = 0,

  /**
   * Forward plus tiled light culling.
   * @remarks
   * Reserved: the current tile culling lives in the deferred lighting pass, so this preset installs
   * the forward step list for now. The clustered forward steps land in the next stage.
   */
  ForwardPlus = 1,

  /** G-buffer for opaque geometry plus a full-screen lighting pass, forward for the rest. */
  Deferred = 2
}
