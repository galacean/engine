#ifndef SCREEN_SPACE_REFLECTION_COMMON_INCLUDED
#define SCREEN_SPACE_REFLECTION_COMMON_INCLUDED

#include "ShaderLibrary/Common/Common.glsl"

// Clamp below R16_SFloat max finite value (65504) to prevent Inf.
#define SSR_MAX_R16F_DEPTH 65000.0

// Positive linear eyeDepth (metres). 0.0 denotes cleared/miss; linear depth background uses farClip.
vec4 encodeSSRDepth(float eyeDepth, float farClip) {
  #ifdef SSR_PACKED_DEPTH_RG8
    if (eyeDepth <= 0.0) {
      return vec4(0.0);
    }
    float u = sqrt(min(eyeDepth / farClip, 1.0));
    float encoded = floor(u * 65535.0 + 0.5);
    float hi = floor(encoded / 256.0);
    float lo = encoded - hi * 256.0;
    return vec4(hi / 255.0, lo / 255.0, 0.0, 1.0);
  #else
    return vec4(clamp(eyeDepth, 0.0, SSR_MAX_R16F_DEPTH), 0.0, 0.0, 1.0);
  #endif
}

float decodeSSRDepth(vec4 texel, float farClip) {
  #ifdef SSR_PACKED_DEPTH_RG8
    vec2 bytes = floor(texel.rg * 255.0 + 0.5);
    float u = (bytes.x * 256.0 + bytes.y) / 65535.0;
    return (u * u) * farClip;
  #else
    return texel.r;
  #endif
}

float getSSRFarSentinel(float farClip) {
  #ifdef SSR_PACKED_DEPTH_RG8
    return farClip * 0.999;
  #else
    return min(farClip, SSR_MAX_R16F_DEPTH) * 0.999;
  #endif
}

#endif
