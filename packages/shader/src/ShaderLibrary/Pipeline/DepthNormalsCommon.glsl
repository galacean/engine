#ifndef DEPTH_NORMALS_COMMON_INCLUDED
#define DEPTH_NORMALS_COMMON_INCLUDED

// RGBA16F stores signed world normals directly. RGBA8 uses 12+12-bit octahedral encoding.
// Both formats store roughness in alpha and reserve clear black for empty texels.
vec4 packDepthNormals(vec3 unitWorldNormal, float roughness) {
  highp vec3 n = unitWorldNormal;
  highp float l1 = abs(n.x) + abs(n.y) + abs(n.z);
  if (!(l1 > 0.0) || isinf(l1)) {
    return vec4(0.0);
  }
  roughness = clamp(roughness, 0.0, 1.0);
  #ifdef CAMERA_DEPTH_NORMALS_OCT
    highp vec2 oct = n.xy / l1;
    if (n.z < 0.0) {
      oct = (1.0 - abs(oct.yx)) * vec2(oct.x >= 0.0 ? 1.0 : -1.0, oct.y >= 0.0 ? 1.0 : -1.0);
    }
    // Map [-1, 1] to integer codes [1, 4095] so code 2048 hits 0.0 exactly and RGB (0, 0, 0) stays reserved for empty texels.
    highp vec2 q = floor(clamp(oct * 0.5 + 0.5, 0.0, 1.0) * 4094.0 + 0.5) + 1.0;
    highp vec2 hi = floor(q * (1.0 / 16.0));
    highp vec2 lo = q - hi * 16.0;
    return vec4(hi * (1.0 / 255.0), (lo.x * 16.0 + lo.y) * (1.0 / 255.0), roughness);
  #else
    return vec4(n, roughness);
  #endif
}

// Returns false for empty or invalid texels, including the camera's placeholder texture.
bool unpackDepthNormals(vec4 texel, out vec3 worldNormal, out float roughness) {
  #ifdef CAMERA_DEPTH_NORMALS_OCT
    highp vec3 rgb = floor(texel.rgb * 255.0 + 0.5);
    highp float xLo = floor(rgb.b * (1.0 / 16.0));
    highp float yLo = rgb.b - xLo * 16.0;
    highp vec2 q = rgb.rg * 16.0 + vec2(xLo, yLo);
    bool invalid = min(q.x, q.y) < 0.5;
  #else
    highp float lenSq = dot(texel.rgb, texel.rgb);
    bool invalid = !(lenSq > 0.25) || isinf(lenSq);
  #endif
  if (invalid) {
    worldNormal = vec3(0.0, 1.0, 0.0);
    roughness = 1.0;
    return false;
  }
  #ifdef CAMERA_DEPTH_NORMALS_OCT
    highp vec2 oct = (q - 1.0) * (2.0 / 4094.0) - 1.0;
    highp vec3 n = vec3(oct, 1.0 - abs(oct.x) - abs(oct.y));
    highp float t = max(-n.z, 0.0);
    n.x += n.x >= 0.0 ? -t : t;
    n.y += n.y >= 0.0 ? -t : t;
    worldNormal = normalize(n);
  #else
    worldNormal = texel.rgb * inversesqrt(lenSq);
  #endif
  roughness = texel.a;
  return true;
}

#endif
