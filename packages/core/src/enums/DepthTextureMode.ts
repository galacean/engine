/**
 * Depth texture mode.
 * @remarks Supports bitwise OR (`|`) combinations.
 */
export enum DepthTextureMode {
  /** No depth texture. */
  None = 0,
  /** Generate depth texture (`camera_DepthTexture`) by pre-pass rendering. */
  PrePass = 1,
  /** Generate depth (`camera_DepthTexture`) and world-space normal (`camera_DepthNormalsTexture`, `rgb = worldNormal`, `a = 1.0`) textures by pre-pass rendering. */
  DepthNormals = 2,
  /** Generate depth (`camera_DepthTexture`) and world-space normal/roughness (`camera_DepthNormalsTexture`, `rgb = worldNormal`, `a = PBR effective roughness` or `1.0` for non-PBR) textures by pre-pass rendering. Implies `DepthNormals`. */
  DepthNormalsRoughness = 4
  // /* Generate depth texture by copy depth buffer after opaque pass. */
  // CopyAfterOpaque
}
