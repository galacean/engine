/**
 * Depth texture mode.
 */
export enum DepthTextureMode {
  /** No depth texture. */
  None = 0,
  /** Generate depth texture (`camera_DepthTexture`) by pre-pass rendering. */
  PrePass = 1,
  /** Generate depth (`camera_DepthTexture`) and world-space normal (`camera_DepthNormalsTexture`) textures by pre-pass rendering. Decode via `unpackDepthNormals` in `ShaderLibrary/Pipeline/DepthNormalsCommon.glsl` (roughness defaults to `1.0`). */
  DepthNormals = 2,
  /** Generate depth (`camera_DepthTexture`) and world-space normal/roughness (`camera_DepthNormalsTexture`) textures by pre-pass rendering. Decode via `unpackDepthNormals` in `ShaderLibrary/Pipeline/DepthNormalsCommon.glsl`. */
  DepthNormalsRoughness = 3
  // /* Generate depth texture by copy depth buffer after opaque pass. */
  // CopyAfterOpaque
}
