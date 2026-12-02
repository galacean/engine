#ifndef SSR_TRACE_INCLUDED
#define SSR_TRACE_INCLUDED

#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
#include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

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

struct SSRRay {
  vec2 startUV;
  vec2 dirUV;
  float q0;
  float qDelta;
  float invW0;
  float invWDelta;
  float farClip;
  float farSentinel;
  float thicknessFloor;
};

struct SSRHit {
  bool valid;
  float f;
  float sceneDepth;
  float effThickness;
};

vec3 reconstructSSRViewPosition(vec2 uv, float eyeDepth, mat4 invProjMat) {
  vec2 ndc = uv * 2.0 - 1.0;
  #ifdef CAMERA_ORTHOGRAPHIC
    vec4 viewPoint = invProjMat * vec4(ndc, -1.0, 1.0);
    return vec3(viewPoint.xy / max(viewPoint.w, EPSILON), -eyeDepth);
  #else
    vec4 rayPoint = invProjMat * vec4(ndc, 0.0, 1.0);
    return rayPoint.xyz * (eyeDepth / max(-rayPoint.z, EPSILON));
  #endif
}

float evalSSRRayZ(SSRRay ray, float f) {
  return (ray.q0 + ray.qDelta * f) / max(ray.invW0 + ray.invWDelta * f, EPSILON);
}

float intersectSSRRayDepth(SSRRay ray, float depth, float lo, float hi) {
  float denom = ray.qDelta - depth * ray.invWDelta;
  return abs(denom) > 1e-7 ? clamp((depth * ray.invW0 - ray.q0) / denom, lo, hi) : 0.5 * (lo + hi);
}

float computeBorderFade(vec2 uv, float edgeFade) {
  if (edgeFade <= 0.0) {
    return (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) ? 1.0 : 0.0;
  }
  vec2 edge = min(uv, vec2(1.0) - uv);
  return saturate(min(edge.x, edge.y) / edgeFade);
}

bool refineSSRBinaryHit(SSRRay ray, float lo, float hi, float hiSceneZ, inout SSRHit hit) {
  for (int b = 0; b < 4; ++b) {
    float mid = 0.5 * (lo + hi);
    float mZ = evalSSRRayZ(ray, mid);
    float mS = decodeSSRDepth(textureLod(renderer_BlitTexture, ray.startUV + ray.dirUV * mid, 0.0), ray.farClip);
    if (mZ - mS >= 0.0) {
      hi = mid;
      hiSceneZ = mS;
    } else {
      lo = mid;
    }
  }
  float zLo = evalSSRRayZ(ray, lo);
  float zHi = evalSSRRayZ(ray, hi);
  float effT = max(ray.thicknessFloor, hiSceneZ * 0.015 + abs(zHi - zLo) * 1.5);
  if (hiSceneZ < ray.farSentinel && zHi <= hiSceneZ + effT) {
    hit.valid = true;
    hit.f = intersectSSRRayDepth(ray, hiSceneZ, lo, hi);
    hit.sceneDepth = hiSceneZ;
    hit.effThickness = effT;
    return true;
  }
  return false;
}

bool trySSRDirectHit(float f, float rayZ, float prevRayZ, float sceneZ, float diff, float thicknessFloor, inout SSRHit hit) {
  float directTol = max(thicknessFloor, sceneZ * 0.015 + abs(rayZ - prevRayZ) * 0.5);
  if (diff <= directTol) {
    hit.valid = true;
    hit.f = f;
    hit.sceneDepth = sceneZ;
    hit.effThickness = directTol;
    return true;
  }
  return false;
}

void traceFragment(Varyings v) {
  gl_FragColor = vec4(0.0);

  float farClip = camera_ProjectionParams.z;
  float farSentinel = getSSRFarSentinel(farClip);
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

  vec3 startPosVS = reconstructSSRViewPosition(v.v_uv, startEyeDepth, material_SSRInvProjMat);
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

  SSRRay ray;
  ray.startUV = startUV;
  ray.dirUV = dirUV;
  ray.q0 = q0;
  ray.qDelta = q1 - q0;
  ray.invW0 = invW0;
  ray.invWDelta = invW1 - invW0;
  ray.farClip = farClip;
  ray.farSentinel = farSentinel;
  ray.thicknessFloor = material_SSRTraceSettings.y;

  float dfPerPx = 1.0 / totalPx;
  float jitter = interleavedGradientNoise(gl_FragCoord.xy);
  float fSteps = material_SSRTraceParams.y;
  int maxSteps = int(fSteps);

  SSRHit hit;
  hit.valid = false;
  hit.f = 0.0;
  hit.sceneDepth = farClip;
  hit.effThickness = ray.thicknessFloor;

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

    float rayZ = evalSSRRayZ(ray, f);
    float sceneZ = decodeSSRDepth(textureLod(renderer_BlitTexture, uv, 0.0), farClip);
    float diff = rayZ - sceneZ;

    if (diff >= 0.0 && sceneZ < farSentinel) {
      if (prevDiff < 0.0 && f > prevF && binaryRefines < 3) {
        binaryRefines++;
        if (refineSSRBinaryHit(ray, prevF, f, sceneZ, hit)) {
          break;
        }
      } else {
        if (trySSRDirectHit(f, rayZ, prevRayZ, sceneZ, diff, ray.thicknessFloor, hit)) {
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

  if (!hit.valid) {
    return;
  }

  vec2 hitUV = startUV + dirUV * hit.f;
  vec3 hitPosVS = reconstructSSRViewPosition(hitUV, hit.sceneDepth, material_SSRInvProjMat);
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
  float prevSceneEyeDepth = decodeSSRDepth(textureLod(material_SSRPrevLinearDepthTexture, prevColorUV, 0.0), farClip);
  float disoccTolerance = max(0.15, prevSceneEyeDepth * 0.05 + hitDist * 0.02);
  float disoccDiff = abs(prevHitEyeDepth - prevSceneEyeDepth);
  float historyConfidence = (prevSceneEyeDepth <= 0.0 || prevSceneEyeDepth >= farSentinel)
    ? 0.0
    : (1.0 - smoothstep(disoccTolerance * 0.5, disoccTolerance * 1.5, disoccDiff));
  if (historyConfidence <= 0.001) {
    return;
  }

  float distFade = 1.0 - smoothstep(maxDistance * 0.75, maxDistance, hitDist);
  float hitRayZ = evalSSRRayZ(ray, hit.f);
  float hitDepthDelta = max(hitRayZ - hit.sceneDepth, 0.0);
  float thicknessFade = 1.0 - smoothstep(hit.effThickness * 0.7, hit.effThickness, hitDepthDelta);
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
    float coneRadiusPx = (hitDist * roughness * roughness * projScale) / max(hit.sceneDepth, 0.1);
  #endif
  float coneMip = min(log2(max(coneRadiusPx, 1.0)), material_SSRTraceParams.z);

  vec3 radiance = textureLod(material_SSRPrevColorPyramidTexture, prevColorUV, coneMip).rgb;
  radiance = max(radiance, vec3(0.0));

  vec3 premulRadiance = radiance * confidence;
  gl_FragColor = vec4(premulRadiance, confidence);
}

#endif
