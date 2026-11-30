#ifndef SSR_TEMPORAL_RESOLVE_INCLUDED
#define SSR_TEMPORAL_RESOLVE_INCLUDED

#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
#include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

highp sampler2D renderer_BlitTexture;
highp sampler2D material_SSRPrevSSRTexture;
highp sampler2D camera_DepthTexture;
highp sampler2D camera_DepthNormalsTexture;
highp sampler2D material_SSRPrevHiZTexture;

vec4 material_SSRTraceTexelSize;
vec4 material_SSRTraceSettings;     // x: maxDistance, y: thickness, z: maxRoughness, w: edgeFade
mat4 material_SSRInvProjMat;
mat4 camera_ViewInvMat;
mat4 material_SSRPrevVPMat;
vec4 material_SSRPrevViewZRow;

#ifdef SSR_HIGH_VIRTUAL_REPROJECTION
  mat4 material_SSRPrevInvProjMat;
  mat4 material_SSRPrevInvViewMat;
  highp sampler2D material_SSRHitDistTexture;
  highp sampler2D material_SSRPrevNormalRoughnessTexture;

  bool tryVirtualReprojection(
    vec2 uv,
    vec3 surfacePosWS,
    vec3 currNormal,
    float roughness,
    float currRecvEyeDepth,
    float farClip,
    float farSentinel,
    out vec2 prevUV,
    out float normalDot
  ) {
    float hitDist = decodeSSRDepth(texture2D(material_SSRHitDistTexture, uv), farClip);
    if (hitDist <= 0.0 || hitDist >= farSentinel) {
      return false;
    }

    #ifdef CAMERA_ORTHOGRAPHIC
      vec3 rayDirWS = normalize(-camera_ViewInvMat[2].xyz);
    #else
      vec3 rayDirWS = normalize(surfacePosWS - camera_ViewInvMat[3].xyz);
    #endif
    vec3 virtualPosWS = surfacePosWS + rayDirWS * hitDist;
    vec3 reprojWS = mix(virtualPosWS, surfacePosWS, smoothstep(0.05, 0.35, roughness));

    vec4 virtPrevClip = material_SSRPrevVPMat * vec4(reprojWS, 1.0);
    if (virtPrevClip.w <= EPSILON) {
      return false;
    }
    prevUV = virtPrevClip.xy / virtPrevClip.w * 0.5 + 0.5;
    if (prevUV.x < 0.0 || prevUV.x > 1.0 || prevUV.y < 0.0 || prevUV.y > 1.0) {
      return false;
    }

    float virtPrevDepth = decodeSSRDepth(textureLod(material_SSRPrevHiZTexture, prevUV, 0.0), farClip);
    if (virtPrevDepth <= 0.0 || virtPrevDepth >= farSentinel) {
      return false;
    }

    vec3 virtPrevSurfVS = reconstructSSRViewPosition(prevUV, virtPrevDepth, material_SSRPrevInvProjMat);
    vec3 virtPrevSurfWS = (material_SSRPrevInvViewMat * vec4(virtPrevSurfVS, 1.0)).xyz;
    float planeDist = abs(dot(virtPrevSurfWS - surfacePosWS, currNormal));
    if (planeDist > max(0.05, currRecvEyeDepth * 0.03)) {
      return false;
    }

    vec3 prevNormal;
    float prevRoughness;
    if (!unpackDepthNormals(texture2D(material_SSRPrevNormalRoughnessTexture, prevUV), prevNormal, prevRoughness)) {
      return false;
    }

    normalDot = dot(currNormal, prevNormal);
    return normalDot > 0.5;
  }
#endif

void temporalResolveFragment(Varyings v) {
  float farClip = camera_ProjectionParams.z;
  float farSentinel = getSSRFarSentinel(farClip);
  vec2 uv = v.v_uv;

  float rawCurrDepth = texture2D(camera_DepthTexture, uv).r;
  if (rawCurrDepth >= 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  float currRecvEyeDepth = remapDepthBufferEyeDepth(rawCurrDepth);
  if (currRecvEyeDepth <= 0.0 || currRecvEyeDepth >= farSentinel) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec3 currNormal;
  float roughness;
  if (!unpackDepthNormals(texture2D(camera_DepthNormalsTexture, uv), currNormal, roughness) || roughness >= material_SSRTraceSettings.z) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec4 currCenter = texture2D(renderer_BlitTexture, uv);
  vec3 surfacePosVS = reconstructSSRViewPosition(uv, currRecvEyeDepth, material_SSRInvProjMat);
  vec3 surfacePosWS = (camera_ViewInvMat * vec4(surfacePosVS, 1.0)).xyz;

  vec2 prevUV = vec2(0.0);
  float historyWeight = 0.85;
  bool virtValid = false;

  #ifdef SSR_HIGH_VIRTUAL_REPROJECTION
    float virtNormalDot = 0.0;
    virtValid = tryVirtualReprojection(
      uv, surfacePosWS, currNormal, roughness, currRecvEyeDepth, farClip, farSentinel, prevUV, virtNormalDot
    );
    if (virtValid) {
      float d = saturate(virtNormalDot);
      float d2 = d * d;
      historyWeight *= d2 * d2;
    }
  #endif

  if (!virtValid) {
    vec4 surfPrevClip = material_SSRPrevVPMat * vec4(surfacePosWS, 1.0);
    if (surfPrevClip.w <= EPSILON) {
      gl_FragColor = currCenter;
      return;
    }
    prevUV = surfPrevClip.xy / surfPrevClip.w * 0.5 + 0.5;
    if (prevUV.x < 0.0 || prevUV.x > 1.0 || prevUV.y < 0.0 || prevUV.y > 1.0) {
      gl_FragColor = currCenter;
      return;
    }
    float surfPrevRecvDepth = decodeSSRDepth(textureLod(material_SSRPrevHiZTexture, prevUV, 0.0), farClip);
    float expectedPrevEyeDepth = -dot(material_SSRPrevViewZRow, vec4(surfacePosWS, 1.0));
    float recvTol = max(0.05, expectedPrevEyeDepth * 0.03);
    if (surfPrevRecvDepth <= 0.0 || surfPrevRecvDepth >= farSentinel || abs(expectedPrevEyeDepth - surfPrevRecvDepth) > recvTol) {
      gl_FragColor = currCenter;
      return;
    }
    #ifdef SSR_HIGH_VIRTUAL_REPROJECTION
      vec3 prevNormal;
      float prevRoughness;
      if (!unpackDepthNormals(texture2D(material_SSRPrevNormalRoughnessTexture, prevUV), prevNormal, prevRoughness)) {
        gl_FragColor = currCenter;
        return;
      }
      float surfNormalDot = dot(currNormal, prevNormal);
      if (surfNormalDot <= 0.5) {
        gl_FragColor = currCenter;
        return;
      }
      float d = saturate(surfNormalDot);
      float d2 = d * d;
      historyWeight *= d2 * d2;
    #endif
  }

  // Neighborhood variance clamp on current raw trace (runs only when history passes validation;
  // Clamp-wrapped renderer_BlitTexture eliminates per-tap UV clamp, and center is seeded directly).
  vec2 texel = material_SSRTraceTexelSize.xy;
  vec4 m1 = currCenter;
  vec4 m2 = currCenter * currCenter;
  #ifdef SSR_TEMPORAL_5TAP_CLAMP
    vec4 sL = texture2D(renderer_BlitTexture, uv - vec2(texel.x, 0.0));
    vec4 sR = texture2D(renderer_BlitTexture, uv + vec2(texel.x, 0.0));
    vec4 sD = texture2D(renderer_BlitTexture, uv - vec2(0.0, texel.y));
    vec4 sU = texture2D(renderer_BlitTexture, uv + vec2(0.0, texel.y));
    m1 += sL + sR + sD + sU;
    m2 += sL * sL + sR * sR + sD * sD + sU * sU;
    const float invTapCount = 0.2;
  #else
    for (int y = -1; y <= 1; ++y) {
      for (int x = -1; x <= 1; ++x) {
        if (x == 0 && y == 0) {
          continue;
        }
        vec4 sampleColor = texture2D(renderer_BlitTexture, uv + vec2(float(x), float(y)) * texel);
        m1 += sampleColor;
        m2 += sampleColor * sampleColor;
      }
    }
    const float invTapCount = 1.0 / 9.0;
  #endif
  vec4 mean = m1 * invTapCount;
  vec4 variance = max(m2 * invTapCount - mean * mean, vec4(0.0));
  vec4 stddev = sqrt(variance);
  vec4 clampMin = max(vec4(0.0), mean - stddev * 1.25);
  vec4 clampMax = mean + stddev * 1.25;

  vec4 prevColor = clamp(texture2D(material_SSRPrevSSRTexture, prevUV), clampMin, clampMax);
  gl_FragColor = mix(currCenter, prevColor, historyWeight);
}

#endif
