#ifndef SSR_BILATERAL_UPSAMPLE_INCLUDED
#define SSR_BILATERAL_UPSAMPLE_INCLUDED

#include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"

highp sampler2D renderer_BlitTexture;
highp sampler2D camera_DepthTexture;
highp sampler2D camera_DepthNormalsTexture;
vec4 material_SSRTraceTexelSize; // x: 1/traceW, y: 1/traceH, z: traceW, w: traceH
vec4 material_SSRTraceSettings;  // z: maxRoughness

void bilateralUpsampleFragment(Varyings v) {
  vec2 uv = v.v_uv;
  // Evaluate screen-space derivatives in uniform control flow before any early return, and clamp
  // so silhouette discontinuities (e.g. foreground object vs sky/background) do not explode depthTolerance.
  float rawDepth = texture2D(camera_DepthTexture, uv).r;
  float fragEyeDepth = remapDepthBufferEyeDepth(rawDepth);
  float depthSlope = min(fwidth(fragEyeDepth), fragEyeDepth * 0.05);

  if (rawDepth >= 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec3 worldNormal;
  float roughness;
  float maxR = material_SSRTraceSettings.z;
  if (!unpackDepthNormals(texture2D(camera_DepthNormalsTexture, uv), worldNormal, roughness) || roughness >= maxR) {
    gl_FragColor = vec4(0.0);
    return;
  }
  float centerRoughFade = computeSSRRoughFade(roughness, maxR);
  if (centerRoughFade <= 1e-4) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec2 traceSize = material_SSRTraceTexelSize.zw;
  vec2 invTraceSize = material_SSRTraceTexelSize.xy;
  vec2 tracePos = uv * traceSize - vec2(0.5);
  vec2 basePixel = floor(tracePos);
  vec2 frac = tracePos - basePixel;
  vec2 maxPixel = traceSize - vec2(1.0);
  float depthTolerance = max(0.02, fragEyeDepth * 0.008) + depthSlope * 2.0;
  float invTol = 1.0 / depthTolerance;
  float invRoughTol = 1.0 / max(0.05, maxR * 0.15);

  vec4 ssrAccum = vec4(0.0);
  float weightSum = 0.0;
  for (int y = 0; y < 2; ++y) {
    float wy = y == 0 ? (1.0 - frac.y) : frac.y;
    for (int x = 0; x < 2; ++x) {
      float wx = x == 0 ? (1.0 - frac.x) : frac.x;
      vec2 samplePixel = clamp(basePixel + vec2(float(x), float(y)), vec2(0.0), maxPixel);
      vec2 sampleUV = (samplePixel + vec2(0.5)) * invTraceSize;
      float rawTapDepth = texture2D(camera_DepthTexture, sampleUV).r;
      if (rawTapDepth >= 1.0) {
        continue;
      }
      float tapEyeDepth = remapDepthBufferEyeDepth(rawTapDepth);
      float depthDiff = abs(fragEyeDepth - tapEyeDepth);
      if (depthDiff > depthTolerance * 2.0) {
        continue;
      }
      float depthRatio = depthDiff * invTol;
      float depthWeight = exp(-2.0 * depthRatio * depthRatio);

      vec3 tapNormal;
      float tapRoughness;
      if (!unpackDepthNormals(texture2D(camera_DepthNormalsTexture, sampleUV), tapNormal, tapRoughness) || tapRoughness >= maxR) {
        continue;
      }
      float tapRoughFade = computeSSRRoughFade(tapRoughness, maxR);
      if (tapRoughFade <= 1e-4) {
        continue;
      }
      float nDot = saturate(dot(worldNormal, tapNormal));
      float n2 = nDot * nDot;
      float n4 = n2 * n2;
      float normalWeight = n4 * n4;
      float roughRatio = abs(roughness - tapRoughness) * invRoughTol;
      float roughWeight = exp(-2.0 * roughRatio * roughRatio);
      float w = (wx * wy) * depthWeight * normalWeight * roughWeight;
      if (w > 1e-4) {
        // Rescale premultiplied RGBA down to the center surface's roughness fade without double-attenuating uniform materials.
        float fadeScale = min(1.0, centerRoughFade / tapRoughFade);
        ssrAccum += texture2D(renderer_BlitTexture, sampleUV) * (fadeScale * w);
        weightSum += w;
      }
    }
  }

  if (weightSum <= 1e-4) {
    gl_FragColor = vec4(0.0);
    return;
  }
  gl_FragColor = (ssrAccum / weightSum) * smoothstep(0.01, 0.1, weightSum);
}

#endif
