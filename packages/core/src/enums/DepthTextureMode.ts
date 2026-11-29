/**
 * Depth texture mode.
 */
export enum DepthTextureMode {
  /** No depth texture. */
  None = 0,
  /** Generate depth texture (`camera_DepthTexture`) by pre-pass rendering. */
  PrePass = 1,
  /** Generate depth (`camera_DepthTexture`) and world-space normal/roughness (`camera_DepthNormalsTexture`) textures by pre-pass rendering. */
  DepthNormals = 2
  // /* Generate depth texture by copy depth buffer after opaque pass. */
  // CopyAfterOpaque
}
