/**
 * Pipeline stage.
 * @remarks Every shader pass declares the stage it belongs to through the `pipelineStage` tag,
 * and a render queue only submits the passes whose tag matches the stage name it is asked to
 * render. A material may therefore carry several passes (forward / depth only / shadow caster /
 * g-buffer) and the active pipeline picks the one it needs.
 */
export enum PipelineStage {
  /** DepthOnly stage. */
  DepthOnly = "DepthOnly",
  /** Shadow caster stage. */
  ShadowCaster = "ShadowCaster",
  /** Forward shading stage. */
  Forward = "Forward",
  /** G-buffer stage, writing surface attributes consumed by a deferred lighting pass. */
  GBuffer = "GBuffer"
}
