#ifndef SSR_TRACE_INCLUDED
#define SSR_TRACE_INCLUDED

#include "ShaderLibrary/Common/Common.glsl"
#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"

highp sampler2D renderer_BlitTexture;
highp sampler2D camera_DepthTexture;
highp sampler2D camera_DepthNormalsTexture;
highp sampler2D material_SSRPrevColorPyramidTexture;
highp sampler2D material_SSRPrevLinearDepthTexture;

mat4 material_SSRInvProjMat;
mat4 camera_ViewInvMat;
mat4 material_SSRPrevVPMat;
vec4 material_SSRPrevViewZRow;

vec4 renderer_texelSize;             // 1/w, 1/h, w, h
vec4 material_SSRTraceSettings;      // x: maxDistance, y: thickness, z: maxRoughness, w: edgeFade
vec3 material_SSRTraceParams;        // x: intensity, y: maxSteps, z: maxColorMip

vec3 reconstructSSRViewPosition(vec2 uv, float eyeDepth) {
  vec2 ndc = uv * 2.0 - 1.0;
  #ifdef CAMERA_ORTHOGRAPHIC
    vec4 viewPoint = material_SSRInvProjMat * vec4(ndc, -1.0, 1.0);
    return vec3(viewPoint.xy / max(viewPoint.w, EPSILON), -eyeDepth);
  #else
    vec4 rayPoint = material_SSRInvProjMat * vec4(ndc, 0.0, 1.0);
    return rayPoint.xyz * (eyeDepth / max(-rayPoint.z, EPSILON));
  #endif
}

// rayQ: (q0, qDelta, invW0, invWDelta) for perspective-correct eye depth along f in [0, 1].
float evalSSRRayZ(vec4 rayQ, float f) {
  return (rayQ.x + rayQ.y * f) / max(rayQ.z + rayQ.w * f, EPSILON);
}

float computeBorderFade(vec2 uv, float edgeFade) {
  if (edgeFade <= 0.0) {
    return (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) ? 1.0 : 0.0;
  }
  vec2 edge = min(uv, vec2(1.0) - uv);
  return saturate(min(edge.x, edge.y) / edgeFade);
}

void traceFragment(Varyings v) {
  gl_FragColor = vec4(0.0);

  float farClip = camera_ProjectionParams.z;
  float farSentinel = min(farClip, 65000.0) * 0.999;
  float nearClip = camera_ProjectionParams.y;

  float rawStartDepth = textureLod(camera_DepthTexture, v.v_uv, 0.0).r;
  if (rawStartDepth >= 1.0) {
    return;
  }
  float startEyeDepth = remapDepthBufferEyeDepth(rawStartDepth);
  if (startEyeDepth <= 0.0 || startEyeDepth >= farSentinel) {
    return;
  }

  vec3 worldNormal;
  float roughness;
  if (!unpackDepthNormals(textureLod(camera_DepthNormalsTexture, v.v_uv, 0.0), worldNormal, roughness)) {
    return;
  }

  float maxRoughness = material_SSRTraceSettings.z;
  if (roughness >= maxRoughness) {
    return;
  }

  vec3 startPosVS = reconstructSSRViewPosition(v.v_uv, startEyeDepth);
  vec3 normalVS = normalize(mat3(camera_ViewMat) * worldNormal);
  #ifdef CAMERA_ORTHOGRAPHIC
    vec3 viewRayVS = vec3(0.0, 0.0, -1.0);
  #else
    vec3 viewRayVS = normalize(startPosVS);
  #endif

  if (dot(-viewRayVS, normalVS) <= 0.0) {
    return;
  }

  vec3 reflDirVS = normalize(reflect(viewRayVS, normalVS));
  float normalBias = max(0.008, startEyeDepth * 0.004);
  vec3 rayStartVS = startPosVS + normalVS * normalBias;

  float maxDistance = min(material_SSRTraceSettings.x, farClip);
  float traceDistance = maxDistance;
  if (reflDirVS.z > 1e-5) {
    float tNear = (-nearClip - 0.01 - rayStartVS.z) / reflDirVS.z;
    if (tNear <= 0.0) {
      return;
    }
    traceDistance = min(traceDistance, tNear);
  } else if (reflDirVS.z < -1e-5) {
    float tFar = (-farSentinel - rayStartVS.z) / reflDirVS.z;
    if (tFar <= 0.0) {
      return;
    }
    traceDistance = min(traceDistance, tFar);
  }

  vec3 rayEndVS = rayStartVS + reflDirVS * traceDistance;
  vec4 startCS = camera_ProjMat * vec4(rayStartVS, 1.0);
  vec4 endCS = camera_ProjMat * vec4(rayEndVS, 1.0);
  if (startCS.w <= EPSILON || endCS.w <= EPSILON) {
    return;
  }

  vec2 startUV = startCS.xy / startCS.w * 0.5 + 0.5;
  vec2 endUV = endCS.xy / endCS.w * 0.5 + 0.5;
  vec2 fullDeltaUV = endUV - startUV;

  vec2 traceMin = renderer_texelSize.xy * 0.5;
  vec2 traceMax = vec2(1.0) - traceMin;
  float clipFrac = 1.0;
  if (fullDeltaUV.x > EPSILON) {
    clipFrac = min(clipFrac, (traceMax.x - startUV.x) / fullDeltaUV.x);
  } else if (fullDeltaUV.x < -EPSILON) {
    clipFrac = min(clipFrac, (traceMin.x - startUV.x) / fullDeltaUV.x);
  }
  if (fullDeltaUV.y > EPSILON) {
    clipFrac = min(clipFrac, (traceMax.y - startUV.y) / fullDeltaUV.y);
  } else if (fullDeltaUV.y < -EPSILON) {
    clipFrac = min(clipFrac, (traceMin.y - startUV.y) / fullDeltaUV.y);
  }
  if (clipFrac <= 0.0) {
    return;
  }

  vec2 dirUV = fullDeltaUV * clipFrac;
  vec2 traceSize = renderer_texelSize.zw;
  float totalPx = length(dirUV * traceSize);
  if (totalPx < 1.0) {
    return;
  }

  float invW0 = 1.0 / startCS.w;
  float invW1 = mix(invW0, 1.0 / endCS.w, clipFrac);
  float q0 = -rayStartVS.z * invW0;
  float q1 = -mix(rayStartVS.z * invW0, rayEndVS.z / endCS.w, clipFrac);
  vec4 rayQ = vec4(q0, q1 - q0, invW0, invW1 - invW0);

  float thicknessFloor = material_SSRTraceSettings.y;
  float dfPerPx = 1.0 / totalPx;
  float jitter = interleavedGradientNoise(gl_FragCoord.xy);
  float fSteps = material_SSRTraceParams.y;
  int maxSteps = int(fSteps);

  bool hitValid = false;
  float hitF = 0.0;
  float hitSceneDepth = farClip;
  float hitEffThickness = thicknessFloor;

  // Near-dense, far-sparse linear trace + 4-step binary refinement
  float invSteps = 1.0 / fSteps;
  float jitterOffset = 0.25 + jitter * 0.75;
  bool shortRay = totalPx <= fSteps;
  float fStart = min(dfPerPx * (1.0 + jitter * 0.5), 0.999);
  float fSpan = 1.0 - fStart;
  float prevF = fStart;
  float prevRayZ = -rayStartVS.z;
  float prevDiff = -1.0;
  int binaryRefines = 0;

  for (int i = 0; i < 24; ++i) {
    if (i >= maxSteps) {
      break;
    }
    float f;
    if (shortRay) {
      f = min(1.0, fStart + float(i) * dfPerPx);
    } else {
      float u = (float(i) + jitterOffset) * invSteps;
      f = min(1.0, fStart + fSpan * (0.5 * u + 0.5 * u * u));
    }
    vec2 uv = startUV + dirUV * f;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      break;
    }

    float rayZ = evalSSRRayZ(rayQ, f);
    float sceneZ = textureLod(renderer_BlitTexture, uv, 0.0).r;
    float diff = rayZ - sceneZ;

    if (diff >= 0.0 && sceneZ < farSentinel) {
      if (prevDiff < 0.0 && f > prevF && binaryRefines < 3) {
        binaryRefines++;
        float lo = prevF;
        float hi = f;
        float hiSceneZ = sceneZ;
        for (int b = 0; b < 4; ++b) {
          float mid = 0.5 * (lo + hi);
          float mS = textureLod(renderer_BlitTexture, startUV + dirUV * mid, 0.0).r;
          if (evalSSRRayZ(rayQ, mid) - mS >= 0.0) {
            hi = mid;
            hiSceneZ = mS;
          } else {
            lo = mid;
          }
        }
        float zLo = evalSSRRayZ(rayQ, lo);
        float zHi = evalSSRRayZ(rayQ, hi);
        float effT = max(thicknessFloor, hiSceneZ * 0.015 + abs(zHi - zLo) * 1.5);
        if (hiSceneZ < farSentinel && zHi <= hiSceneZ + effT) {
          float denom = rayQ.y - hiSceneZ * rayQ.w;
          hitF = abs(denom) > 1e-7 ? clamp((hiSceneZ * rayQ.z - rayQ.x) / denom, lo, hi) : 0.5 * (lo + hi);
          hitSceneDepth = hiSceneZ;
          hitEffThickness = effT;
          hitValid = true;
          break;
        }
      } else {
        float directTol = max(thicknessFloor, sceneZ * 0.015 + abs(rayZ - prevRayZ) * 0.5);
        if (diff <= directTol) {
          hitF = f;
          hitSceneDepth = sceneZ;
          hitEffThickness = directTol;
          hitValid = true;
          break;
        }
      }
    }

    prevF = f;
    prevRayZ = rayZ;
    prevDiff = diff;
    if (f >= 1.0) {
      break;
    }
  }

  if (!hitValid) {
    return;
  }

  vec2 hitUV = startUV + dirUV * hitF;
  vec3 hitPosVS = reconstructSSRViewPosition(hitUV, hitSceneDepth);
  float hitDist = length(hitPosVS - startPosVS);
  if (hitDist > maxDistance) {
    return;
  }

  vec3 hitPosWS = (camera_ViewInvMat * vec4(hitPosVS, 1.0)).xyz;
  vec4 prevClip = material_SSRPrevVPMat * vec4(hitPosWS, 1.0);
  if (prevClip.w <= EPSILON) {
    return;
  }

  vec2 prevColorUV = prevClip.xy / prevClip.w * 0.5 + 0.5;
  float edgeFade = material_SSRTraceSettings.w;
  float screenFade = computeBorderFade(hitUV, edgeFade) * computeBorderFade(prevColorUV, edgeFade);
  if (screenFade <= 0.0) {
    return;
  }

  // Disocclusion check against Frame N-1 mip-0 linear depth.
  float prevHitEyeDepth = -dot(material_SSRPrevViewZRow, vec4(hitPosWS, 1.0));
  float prevSceneEyeDepth = textureLod(material_SSRPrevLinearDepthTexture, prevColorUV, 0.0).r;
  float disoccTolerance = max(0.15, prevSceneEyeDepth * 0.05 + hitDist * 0.02);
  float disoccDiff = abs(prevHitEyeDepth - prevSceneEyeDepth);
  float historyConfidence = (prevSceneEyeDepth <= 0.0 || prevSceneEyeDepth >= farSentinel)
    ? 0.0
    : (1.0 - smoothstep(disoccTolerance * 0.5, disoccTolerance * 1.5, disoccDiff));
  if (historyConfidence <= 0.001) {
    return;
  }

  float distFade = 1.0 - smoothstep(maxDistance * 0.75, maxDistance, hitDist);
  float hitDepthDelta = max(evalSSRRayZ(rayQ, hitF) - hitSceneDepth, 0.0);
  float thicknessFade = 1.0 - smoothstep(hitEffThickness * 0.7, hitEffThickness, hitDepthDelta);
  float roughFade = 1.0 - smoothstep(maxRoughness * 0.85, maxRoughness, roughness);
  float baseConfidence = screenFade * historyConfidence * distFade * thicknessFade * roughFade;
  if (baseConfidence <= 0.001) {
    return;
  }
  float confidence = baseConfidence * material_SSRTraceParams.x;

  // Distance-aware cone mip lookup into previous linear color pyramid
  float projScale = abs(camera_ProjMat[1][1]) * traceSize.y * 0.5;
  #ifdef CAMERA_ORTHOGRAPHIC
    float coneRadiusPx = hitDist * roughness * roughness * projScale;
  #else
    float coneRadiusPx = (hitDist * roughness * roughness * projScale) / max(hitSceneDepth, 0.1);
  #endif
  float coneMip = min(log2(max(coneRadiusPx, 1.0)), material_SSRTraceParams.z);

  vec3 radiance = max(textureLod(material_SSRPrevColorPyramidTexture, prevColorUV, coneMip).rgb, vec3(0.0));
  gl_FragColor = vec4(radiance * confidence, confidence);
}

#endif
