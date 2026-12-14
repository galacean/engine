/**
 * Depth texture mode.
 */
export enum DepthTextureMode {
  /** No depth texture. */
  None = 0,
  /** Generate depth texture (`camera_DepthTexture`) by pre-pass rendering. */
  PrePass = 1,
  // Value 2 is reserved for CopyAfterOpaque.
  /** Generate depth and world-space normals by pre-pass rendering. Decode `camera_DepthNormalsTexture` via `unpackDepthNormals`. */
  DepthNormals = 3
}
