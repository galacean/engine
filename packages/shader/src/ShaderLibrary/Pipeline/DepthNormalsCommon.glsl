#ifndef DEPTH_NORMALS_COMMON_INCLUDED
#define DEPTH_NORMALS_COMMON_INCLUDED

#include "ShaderLibrary/Common/Common.glsl"

// RGBA16F channel layout (empty background is cleared to (0, 0, 0, 0)):
// rgb = unit worldNormal, a = roughness
vec4 packDepthNormals(vec3 worldNormal, float roughness) {
  return vec4(safeNormalize(worldNormal), saturate(roughness));
}

bool unpackDepthNormals(vec4 texel, out vec3 worldNormal, out float roughness) {
  float lenSq = dot(texel.rgb, texel.rgb);
  if (!(lenSq > 0.25)) {
    worldNormal = vec3(0.0, 1.0, 0.0);
    roughness = 1.0;
    return false;
  }
  worldNormal = texel.rgb * inversesqrt(lenSq);
  roughness = texel.a;
  return true;
}

#endif
