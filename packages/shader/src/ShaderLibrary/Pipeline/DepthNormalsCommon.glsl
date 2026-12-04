#ifndef DEPTH_NORMALS_COMMON_INCLUDED
#define DEPTH_NORMALS_COMMON_INCLUDED

// Pack unit world-space normal (12+12-bit octahedral in RGB, code 0 reserved for empty texels)
// and roughness in [0, 1] (8-bit in A) for R8G8B8A8_UNorm camera_DepthNormalsTexture.
vec4 packDepthNormals(vec3 unitWorldNormal, float roughness) {
  highp vec3 n = unitWorldNormal;
  highp float l1 = abs(n.x) + abs(n.y) + abs(n.z);
  if (!(l1 > 0.0) || isinf(l1)) {
    return vec4(0.0);
  }
  highp vec2 oct = n.xy / l1;
  if (n.z < 0.0) {
    oct = (1.0 - abs(oct.yx)) * vec2(oct.x >= 0.0 ? 1.0 : -1.0, oct.y >= 0.0 ? 1.0 : -1.0);
  }
  // Map [-1, 1] to integer codes [1, 4095] so code 2048 hits 0.0 exactly and RGB (0, 0, 0) stays reserved for empty texels.
  highp vec2 q = floor(clamp(oct * 0.5 + 0.5, 0.0, 1.0) * 4094.0 + 0.5) + 1.0;
  highp vec2 hi = floor(q * (1.0 / 16.0));
  highp vec2 lo = q - hi * 16.0;
  return vec4(hi * (1.0 / 255.0), (lo.x * 16.0 + lo.y) * (1.0 / 255.0), clamp(roughness, 0.0, 1.0));
}

// Unpack a texel sampled from camera_DepthNormalsTexture into unit worldNormal and roughness in [0, 1].
// Returns false for empty background or invalid texels, writing fallback (0, 1, 0) and 1.0.
bool unpackDepthNormals(vec4 texel, out vec3 worldNormal, out float roughness) {
  highp vec3 rgb = floor(texel.rgb * 255.0 + 0.5);
  highp float xLo = floor(rgb.b * (1.0 / 16.0));
  highp float yLo = rgb.b - xLo * 16.0;
  highp vec2 q = rgb.rg * 16.0 + vec2(xLo, yLo);
  if (min(q.x, q.y) < 0.5) {
    worldNormal = vec3(0.0, 1.0, 0.0);
    roughness = 1.0;
    return false;
  }
  highp vec2 oct = (q - 1.0) * (2.0 / 4094.0) - 1.0;
  highp vec3 n = vec3(oct, 1.0 - abs(oct.x) - abs(oct.y));
  highp float t = max(-n.z, 0.0);
  n.x += n.x >= 0.0 ? -t : t;
  n.y += n.y >= 0.0 ? -t : t;
  worldNormal = normalize(n);
  roughness = texel.a;
  return true;
}

#endif
