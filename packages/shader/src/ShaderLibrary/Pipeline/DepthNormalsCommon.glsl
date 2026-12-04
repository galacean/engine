#ifndef DEPTH_NORMALS_COMMON_INCLUDED
#define DEPTH_NORMALS_COMMON_INCLUDED

// RGBA16F channel layout (empty background is cleared to (0, 0, 0, 0)):
// rgb = unit worldNormal, a = roughness in [0, 1]
vec4 packDepthNormals(vec3 unitWorldNormal, float roughness) {
  return vec4(unitWorldNormal, roughness);
}

bool unpackDepthNormals(vec4 texel, out vec3 worldNormal, out float roughness) {
  float lenSq = dot(texel.rgb, texel.rgb);
  if (!(lenSq > 0.25) || isinf(lenSq)) {
    worldNormal = vec3(0.0, 1.0, 0.0);
    roughness = 1.0;
    return false;
  }
  worldNormal = texel.rgb * inversesqrt(lenSq);
  roughness = isnan(texel.a) ? 1.0 : clamp(texel.a, 0.0, 1.0);
  return true;
}

#endif
