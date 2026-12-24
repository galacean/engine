/**
 * Depth texture mode.
 */
export enum DepthTextureMode {
  /** No depth texture. */
  None = 0,
  /** Generate depth texture (`camera_DepthTexture`) by pre-pass rendering. */
  PrePass = 1,
  /** Generate depth texture (`camera_DepthTexture`) by copying the depth buffer after the opaque pass. */
  CopyAfterOpaque = 2
}
