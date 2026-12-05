#ifndef GBUFFER_COMMON_INCLUDED
#define GBUFFER_COMMON_INCLUDED

#include "ShaderLibrary/Lighting/Light.glsl"

// G-buffer layout shared by every material that can be drawn by a deferred pipeline:
//   gb0: albedo.rgb + ambient occlusion (a)
//   gb1: octahedral-encoded world normal (rg) + roughness (b) + metallic (a)
//   gb2: emissive.rgb + coverage (a)
//   gb3: world-space position (rgb)
//   gb4: renderer layer mask packed into 4 bytes (low 16 bits, high 16 bits)
// All members must be vec4 with an explicit, unique location.
struct GBufferOutput {
  layout(location = 0) vec4 gb0;
  layout(location = 1) vec4 gb1;
  layout(location = 2) vec4 gb2;
  layout(location = 3) vec4 gb3;
  layout(location = 4) vec4 gb4;
};

// `renderer_Layer` comes from Light.glsl above; both the forward and the G-buffer pass read
// the same per-renderer uniform, the engine uploads it once per draw call.

// Packs the two 16-bit halves of the layer mask into RGBA8 without losing a bit, so the
// full-screen lighting pass can evaluate Light.cullingMask per pixel instead of per draw call.
vec4 encodeLayerMask(ivec2 layer) {
  int low = layer.x;
  int high = layer.y;
  return vec4(
    float(low & 255),
    float((low >> 8) & 255),
    float(high & 255),
    float((high >> 8) & 255)
  ) / 255.0;
}

// Octahedral normal encoding: a unit vector becomes a 2-component value in [0, 1].
// Cheaper and far more precise than spherical coordinates at 8 bit per channel.
vec2 encodeNormalOctahedral(vec3 normal) {
  normal /= (abs(normal.x) + abs(normal.y) + abs(normal.z));
  vec2 encoded = normal.z >= 0.0 ? normal.xy : (1.0 - abs(normal.yx)) * sign(normal.xy);
  return encoded * 0.5 + 0.5;
}

#endif
