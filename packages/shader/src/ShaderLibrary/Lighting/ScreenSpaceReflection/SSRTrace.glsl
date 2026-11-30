#ifndef SSR_TRACE_INCLUDED
#define SSR_TRACE_INCLUDED

#include "ShaderLibrary/Common/Transform.glsl"
#include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
#include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

highp sampler2D material_SSRHiZTexture;
highp sampler2D camera_DepthTexture;
highp sampler2D camera_DepthNormalsTexture;
highp sampler2D material_SSRPrevColorPyramidTexture;
highp sampler2D material_SSRPrevHiZTexture;

mat4 material_SSRInvProjMat;
mat4 camera_ViewInvMat;
mat4 material_SSRPrevVPMat;
vec4 material_SSRPrevViewZRow;

vec4 material_SSRTraceTexelSize;     // 1/w, 1/h, w, h
vec3 material_SSRColorPyramidInfo;  // x: maxColorMip, y: colorH, z: frameJitter
vec4 material_SSRTraceSettings;     // x: maxDistance, y: thickness, z: maxRoughness, w: edgeFade
float material_SSRMaxSteps;
#ifndef SSR_LINEAR_TRACE
  float material_SSRHiZMaxMip;
#endif
float material_SSRIntensity;

struct SSRTraceOutput {
  layout(location = 0) vec4 reflection;
  #ifdef SSR_OUTPUT_HIT_DIST
    layout(location = 1) vec4 hitDist;
  #endif
};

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

bool refineSSRBinaryHit(SSRRay ray, float lo, float hi, float hiSceneZ, int maxRefineSteps, inout SSRHit hit) {
  for (int b = 0; b < 4; ++b) {
    if (b >= maxRefineSteps) {
      break;
    }
    float mid = 0.5 * (lo + hi);
    float mZ = evalSSRRayZ(ray, mid);
    float mS = decodeSSRDepth(textureLod(material_SSRHiZTexture, ray.startUV + ray.dirUV * mid, 0.0), ray.farClip);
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

SSRTraceOutput hiZTraceFragment(Varyings v) {
  SSRTraceOutput result;
  result.reflection = vec4(0.0);
  #ifdef SSR_OUTPUT_HIT_DIST
    result.hitDist = vec4(0.0);
  #endif

  float farClip = camera_ProjectionParams.z;
  float farSentinel = getSSRFarSentinel(farClip);
  float nearClip = camera_ProjectionParams.y;

  float rawStartDepth = texture2D(camera_DepthTexture, v.v_uv).r;
  if (rawStartDepth >= 1.0) {
    return result;
  }
  float startEyeDepth = remapDepthBufferEyeDepth(rawStartDepth);
  if (startEyeDepth <= 0.0 || startEyeDepth >= farSentinel) {
    return result;
  }

  vec3 worldNormal;
  float roughness;
  if (!unpackDepthNormals(texture2D(camera_DepthNormalsTexture, v.v_uv), worldNormal, roughness)) {
    return result;
  }

  float maxRoughness = material_SSRTraceSettings.z;
  if (roughness >= maxRoughness) {
    return result;
  }

  vec3 startPosVS = reconstructSSRViewPosition(v.v_uv, startEyeDepth, material_SSRInvProjMat);
  vec3 normalVS = normalize(mat3(camera_ViewMat) * worldNormal);
  #ifdef CAMERA_ORTHOGRAPHIC
    vec3 viewRayVS = vec3(0.0, 0.0, -1.0);
  #else
    vec3 viewRayVS = normalize(startPosVS);
  #endif

  if (dot(-viewRayVS, normalVS) <= 0.0) {
    return result;
  }

  vec3 reflDirVS = normalize(reflect(viewRayVS, normalVS));
  float normalBias = max(0.008, startEyeDepth * 0.004);
  vec3 rayStartVS = startPosVS + normalVS * normalBias;

  float maxDistance = min(material_SSRTraceSettings.x, farClip);
  if (reflDirVS.z > 1e-5) {
    float tNear = (-nearClip - 0.01 - rayStartVS.z) / reflDirVS.z;
    if (tNear <= 0.0) {
      return result;
    }
    maxDistance = min(maxDistance, tNear);
  } else if (reflDirVS.z < -1e-5) {
    float tFar = (-farSentinel - rayStartVS.z) / reflDirVS.z;
    if (tFar <= 0.0) {
      return result;
    }
    maxDistance = min(maxDistance, tFar);
  }

  vec3 rayEndVS = rayStartVS + reflDirVS * maxDistance;
  vec4 startCS = camera_ProjMat * vec4(rayStartVS, 1.0);
  vec4 endCS = camera_ProjMat * vec4(rayEndVS, 1.0);
  if (startCS.w <= EPSILON || endCS.w <= EPSILON) {
    return result;
  }

  vec2 startUV = startCS.xy / startCS.w * 0.5 + 0.5;
  vec2 endUV = endCS.xy / endCS.w * 0.5 + 0.5;
  vec2 fullDeltaUV = endUV - startUV;

  vec2 traceMin = material_SSRTraceTexelSize.xy * 0.5;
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
    return result;
  }

  vec2 clippedEndUV = mix(startUV, endUV, clipFrac);
  vec2 dirUV = clippedEndUV - startUV;
  vec2 traceSize = material_SSRTraceTexelSize.zw;
  float totalPx = length(dirUV * traceSize);
  if (totalPx < 1.0) {
    return result;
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
  float jitter = interleavedGradientNoise(gl_FragCoord.xy + vec2(material_SSRColorPyramidInfo.z));
  int maxSteps = int(material_SSRMaxSteps);

  SSRHit hit;
  hit.valid = false;
  hit.f = 0.0;
  hit.sceneDepth = farClip;
  hit.effThickness = ray.thicknessFloor;

  #ifdef SSR_LINEAR_TRACE
    // Near-dense, far-sparse mip-0 linear trace (0 Hi-Z build passes) + 4-step binary refinement
    float fSteps = material_SSRMaxSteps;
    float fStart = min(dfPerPx * (1.0 + jitter * 0.5), 0.999);
    float fSpan = 1.0 - fStart;
    float prevF = fStart;
    float prevRayZ = evalSSRRayZ(ray, 0.0);
    float prevDiff = -1.0;
    int binaryRefines = 0;

    for (int i = 0; i < 64; ++i) {
      if (i >= maxSteps) {
        break;
      }
      float u = (float(i) + 0.25 + jitter * 0.75) / fSteps;
      float f = (totalPx <= fSteps) ? min(1.0, fStart + float(i) * dfPerPx) : min(1.0, fStart + fSpan * (0.5 * u + 0.5 * u * u));
      vec2 uv = startUV + dirUV * f;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        break;
      }

      float rayZ = evalSSRRayZ(ray, f);
      float sceneZ = decodeSSRDepth(textureLod(material_SSRHiZTexture, uv, 0.0), farClip);
      float diff = rayZ - sceneZ;

      if (diff >= 0.0 && sceneZ < farSentinel) {
        if (prevDiff < 0.0 && f > prevF && binaryRefines < 3) {
          binaryRefines++;
          if (refineSSRBinaryHit(ray, prevF, f, sceneZ, 4, hit)) {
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
  #else
    float f = min(dfPerPx * (1.0 + jitter * 0.25), 0.999);

    vec2 dirSign = step(vec2(0.0), dirUV);
    bool validDirX = abs(dirUV.x) > 1e-6;
    bool validDirY = abs(dirUV.y) > 1e-6;
    vec2 invDirUV = vec2(validDirX ? 1.0 / dirUV.x : 0.0, validDirY ? 1.0 / dirUV.y : 0.0);

    int maxMip = int(material_SSRHiZMaxMip);
    int mip = 0;
    int prevMip = 0;
    float mipScale = 1.0;
    vec2 mipCount = traceSize;
    vec2 invMipCount = 1.0 / mipCount;

    int fgBlockCount = 0;
    int stepsUsed = 0;
    bool escapeToLinear = false;
    float prevLinearF = f;
    float prevLinearDiff = -1.0;

    // Stage 1: Conservative Hi-Z traversal. If the ray is repeatedly trapped behind a
    // foreground occluder (e.g. thin foreground tree branches dilating coarse min-depth tiles),
    // break out and finish with remaining budget in Stage 2 without branch divergence here.
    for (int i = 0; i < 64; ++i) {
      if (i >= maxSteps || f >= 1.0) {
        break;
      }
      stepsUsed = i + 1;

      vec2 uv = startUV + dirUV * f;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        break;
      }

      if (mip != prevMip) {
        mipCount = max(vec2(1.0), floor(traceSize * mipScale));
        invMipCount = 1.0 / mipCount;
        prevMip = mip;
      }
      vec2 cellIdx = floor(uv * mipCount);
      float tEdgeX = validDirX ? ((cellIdx.x + dirSign.x) * invMipCount.x - uv.x) * invDirUV.x : 1e6;
      float tEdgeY = validDirY ? ((cellIdx.y + dirSign.y) * invMipCount.y - uv.y) * invDirUV.y : 1e6;
      float fExit = min(1.0, f + max(min(tEdgeX, tEdgeY), 0.0));
      float fNext = min(1.0, fExit + dfPerPx * 0.15);

      // Always evaluate both endpoints cleanly because fNext advances by +dfPerPx*0.15 and mip drops hold/rewind f.
      float rayZ0 = evalSSRRayZ(ray, f);
      float rayZ1 = evalSSRRayZ(ray, fExit);
      float rayMinZ = min(rayZ0, rayZ1);
      float rayMaxZ = max(rayZ0, rayZ1);

      float cellMinDepth = decodeSSRDepth(textureLod(material_SSRHiZTexture, uv, float(mip)), farClip);

      if (cellMinDepth >= farSentinel || rayMaxZ < cellMinDepth) {
        f = fNext;
        prevLinearF = f;
        prevLinearDiff = min(rayMaxZ - cellMinDepth, -EPSILON);
        if (mip < maxMip) {
          vec2 parentMipCount = max(vec2(1.0), floor(traceSize * (mipScale * 0.5)));
          vec2 nextUV = startUV + dirUV * f;
          vec2 oldParent = floor(uv * parentMipCount);
          vec2 newParent = floor(nextUV * parentMipCount);
          if (oldParent.x != newParent.x || oldParent.y != newParent.y) {
            mip++;
            mipScale *= 0.5;
            mipCount = parentMipCount;
            invMipCount = 1.0 / mipCount;
            prevMip = mip;
          }
        }
      } else if (mip > 0) {
        float fgTol = max(ray.thicknessFloor, cellMinDepth * 0.02);
        if (rayMinZ > cellMinDepth + fgTol) {
          fgBlockCount++;
          if (fgBlockCount >= 3) {
            float mip0Z = decodeSSRDepth(textureLod(material_SSRHiZTexture, uv, 0.0), farClip);
            prevLinearF = f;
            prevLinearDiff = rayZ0 - mip0Z;
            escapeToLinear = true;
            break;
          }
        } else if (rayZ0 < cellMinDepth && rayZ1 >= cellMinDepth) {
          float denom = ray.qDelta - cellMinDepth * ray.invWDelta;
          if (abs(denom) > 1e-7) {
            float fPlane = (cellMinDepth * ray.invW0 - ray.q0) / denom;
            if (fPlane > f && fPlane < fExit) {
              f = max(f, fPlane - dfPerPx * 0.05);
            }
          }
        }
        mip--;
        mipScale *= 2.0;
      } else {
        float spanZ = abs(rayZ1 - rayZ0);
        float effThickness = max(ray.thicknessFloor, cellMinDepth * 0.015 + spanZ * 1.5);
        if (cellMinDepth < farSentinel && rayMinZ <= cellMinDepth + effThickness) {
          // Analytic intersection within the Point-filtered mip 0 cell [f, fExit]
          hit.valid = true;
          hit.f = intersectSSRRayDepth(ray, cellMinDepth, f, fExit);
          hit.sceneDepth = cellMinDepth;
          hit.effThickness = effThickness;
          break;
        }
        fgBlockCount++;
        if (fgBlockCount >= 3) {
          escapeToLinear = true;
          prevLinearF = f;
          prevLinearDiff = rayZ0 - cellMinDepth;
          f = fNext;
          break;
        }
        f = fNext;
      }
    }

    // Stage 2: Foreground-occluder escape using remaining step budget on Hi-Z mip 0.
    // Unobstructed warps skip this loop completely.
    if (escapeToLinear && !hit.valid && stepsUsed < maxSteps && f < 1.0) {
      int stage2Steps = min(maxSteps - stepsUsed, 12);
      float strideF = max((1.0 - f) / float(stage2Steps), dfPerPx * 2.0);
      float prevRayZ = evalSSRRayZ(ray, prevLinearF);
      int binaryRefines = 0;

      for (int j = 0; j < 12; ++j) {
        if (j >= stage2Steps || f >= 1.0) {
          break;
        }

        float fNext = min(1.0, f + strideF);
        vec2 uvNext = startUV + dirUV * fNext;
        if (uvNext.x < 0.0 || uvNext.x > 1.0 || uvNext.y < 0.0 || uvNext.y > 1.0) {
          break;
        }

        float rayZ = evalSSRRayZ(ray, fNext);
        float sceneZ = decodeSSRDepth(textureLod(material_SSRHiZTexture, uvNext, 0.0), farClip);
        float diff = rayZ - sceneZ;

        if (diff >= 0.0 && sceneZ < farSentinel) {
          if (prevLinearDiff < 0.0 && binaryRefines < 2) {
            binaryRefines++;
            if (refineSSRBinaryHit(ray, prevLinearF, fNext, sceneZ, 2, hit)) {
              break;
            }
          } else {
            if (trySSRDirectHit(fNext, rayZ, prevRayZ, sceneZ, diff, ray.thicknessFloor, hit)) {
              break;
            }
          }
        }

        prevLinearF = fNext;
        prevLinearDiff = diff;
        prevRayZ = rayZ;
        f = fNext;
      }
    }
  #endif

  if (!hit.valid) {
    return result;
  }

  vec2 hitUV = startUV + dirUV * hit.f;
  vec3 hitPosVS = reconstructSSRViewPosition(hitUV, hit.sceneDepth, material_SSRInvProjMat);
  float hitDist = length(hitPosVS - startPosVS);
  if (hitDist > maxDistance) {
    return result;
  }

  vec3 hitPosWS = (camera_ViewInvMat * vec4(hitPosVS, 1.0)).xyz;
  vec4 prevClip = material_SSRPrevVPMat * vec4(hitPosWS, 1.0);
  if (prevClip.w <= EPSILON) {
    return result;
  }

  vec2 prevColorUV = prevClip.xy / prevClip.w * 0.5 + 0.5;
  float edgeFade = material_SSRTraceSettings.w;
  float screenFade = computeBorderFade(hitUV, edgeFade) * computeBorderFade(prevColorUV, edgeFade);
  if (screenFade <= 0.0) {
    return result;
  }

  // Disocclusion check strictly at mip 0 of Frame N-1 Hi-Z pyramid to prevent coarse-mip grazing artifacts.
  float prevHitEyeDepth = -dot(material_SSRPrevViewZRow, vec4(hitPosWS, 1.0));
  float prevSceneEyeDepth = decodeSSRDepth(textureLod(material_SSRPrevHiZTexture, prevColorUV, 0.0), farClip);
  float disoccTolerance = max(0.15, prevSceneEyeDepth * 0.05 + hitDist * 0.02);
  float disoccDiff = abs(prevHitEyeDepth - prevSceneEyeDepth);
  float historyConfidence = (prevSceneEyeDepth <= 0.0 || prevSceneEyeDepth >= farSentinel)
    ? 0.0
    : (1.0 - smoothstep(disoccTolerance * 0.5, disoccTolerance * 1.5, disoccDiff));
  if (historyConfidence <= 0.001) {
    return result;
  }

  float distFade = 1.0 - smoothstep(maxDistance * 0.75, maxDistance, hitDist);
  float hitRayZ = evalSSRRayZ(ray, hit.f);
  float hitDepthDelta = max(hitRayZ - hit.sceneDepth, 0.0);
  float thicknessFade = 1.0 - smoothstep(hit.effThickness * 0.7, hit.effThickness, hitDepthDelta);
  float roughFade = 1.0 - smoothstep(maxRoughness * 0.85, maxRoughness, roughness);
  float baseConfidence = screenFade * historyConfidence * distFade * thicknessFade * roughFade;
  if (baseConfidence <= 0.001) {
    return result;
  }
  float confidence = baseConfidence * material_SSRIntensity;

  // Distance-aware cone mip lookup into previous linear color pyramid
  float projScale = abs(camera_ProjMat[1][1]) * material_SSRColorPyramidInfo.y * 0.5;
  #ifdef CAMERA_ORTHOGRAPHIC
    float coneRadiusPx = hitDist * roughness * roughness * projScale;
  #else
    float coneRadiusPx = (hitDist * roughness * roughness * projScale) / max(hit.sceneDepth, 0.1);
  #endif
  float maxColorMip = material_SSRColorPyramidInfo.x;
  float coneMip = min(log2(max(coneRadiusPx, 1.0)), maxColorMip);

  vec3 radiance = textureLod(material_SSRPrevColorPyramidTexture, prevColorUV, coneMip).rgb;
  radiance = max(radiance, vec3(0.0));

  vec3 premulRadiance = radiance * confidence;
  result.reflection = vec4(premulRadiance, confidence);
  #ifdef SSR_OUTPUT_HIT_DIST
    result.hitDist = encodeSSRDepth(hitDist, farClip);
  #endif
  return result;
}

#endif
