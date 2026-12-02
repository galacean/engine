#ifndef SSR_LINEAR_DEPTH_INCLUDED
#define SSR_LINEAR_DEPTH_INCLUDED

#include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

highp sampler2D renderer_BlitTexture;
#ifdef SSR_DOWNSAMPLE_FROM_FULL_DEPTH
  vec4 renderer_texelSize;
  vec4 material_SSRDestTexelSize;

  // Each destination texel covers an inclusive source rectangle, including shared edge pixels at odd sizes.
  ivec4 getSSRDepthFootprint(ivec2 coord, ivec2 srcSize, ivec2 dstSize) {
    ivec2 first = clamp(coord * srcSize / dstSize, ivec2(0), srcSize - 1);
    ivec2 last = clamp(((coord + 1) * srcSize + dstSize - 1) / dstSize - 1, first, srcSize - 1);
    return ivec4(first, last);
  }
#endif

void buildLinearDepthFragment(Varyings v) {
  #ifdef SSR_DOWNSAMPLE_FROM_FULL_DEPTH
    ivec2 srcSize = max(ivec2(renderer_texelSize.zw), ivec2(1));
    vec2 invSrc = 1.0 / vec2(srcSize);
    ivec2 dstSize = ivec2(material_SSRDestTexelSize.zw);
    ivec4 footprint = getSSRDepthFootprint(ivec2(gl_FragCoord.xy), srcSize, dstSize);
    float minD = 1.0;
    for (int dy = 0; dy < 3; ++dy) {
      int sy = footprint.y + dy;
      if (sy > footprint.w) {
        break;
      }
      for (int dx = 0; dx < 3; ++dx) {
        int sx = footprint.x + dx;
        if (sx > footprint.z) {
          break;
        }
        vec2 sampleUV = (vec2(float(sx), float(sy)) + vec2(0.5)) * invSrc;
        minD = min(minD, textureLod(renderer_BlitTexture, sampleUV, 0.0).r);
      }
    }
  #else
    float minD = textureLod(renderer_BlitTexture, v.v_uv, 0.0).r;
  #endif

  float farClip = camera_ProjectionParams.z;
  float eyeDepth = minD >= 1.0 ? farClip : remapDepthBufferEyeDepth(minD);
  gl_FragColor = encodeSSRDepth(eyeDepth, farClip);
}

#endif
