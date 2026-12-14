/**
 * Depth texture mode.
 */
export enum DepthTextureMode {
  /** No depth texture. */
  None = 0,
  /** @deprecated Use `DepthOnly` instead. */
  PrePass = 1,
  /** Generate only the depth texture (`camera_DepthTexture`). */
  DepthOnly = PrePass,
  /** Generate depth (`camera_DepthTexture`) and world-space normal (`camera_DepthNormalsTexture`) textures. Decode normals via `unpackDepthNormals` in `ShaderLibrary/Pipeline/DepthNormalsCommon.glsl`. */
  DepthNormals = 2
}
