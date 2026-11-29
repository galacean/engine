Shader "Lighting/ScreenSpaceReflection" {
  SubShader "Default" {
    Pass "BuildHiZMip0" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = buildHiZMip0Fragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/BuildHiZMip0.glsl"
    }

    Pass "BuildHiZMipN" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = buildHiZMipNFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 material_SSRSourceTexelSize;
      vec4 material_SSRDestTexelSize;
      float renderer_BlitMipLevel;

      void buildHiZMipNFragment(Varyings v) {
        float farClip = camera_ProjectionParams.z;
        vec2 invSrc = material_SSRSourceTexelSize.xy;
        ivec2 srcSize = ivec2(material_SSRSourceTexelSize.zw);
        ivec2 dstSize = ivec2(material_SSRDestTexelSize.zw);
        ivec4 footprint = getSSRDepthFootprint(ivec2(floor(gl_FragCoord.xy)), srcSize, dstSize);

        float minD = farClip;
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
            minD = min(minD, decodeSSRDepth(textureLod(renderer_BlitTexture, sampleUV, renderer_BlitMipLevel), farClip));
          }
        }

        gl_FragColor = encodeSSRDepth(minD, farClip);
      }
    }

    Pass "CopyTexture" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = copyTextureFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 renderer_SourceScaleOffset;
      float renderer_BlitMipLevel;

      void copyTextureFragment(Varyings v) {
        vec2 uv = v.v_uv * renderer_SourceScaleOffset.xy + renderer_SourceScaleOffset.zw;
        gl_FragColor = textureLod(renderer_BlitTexture, uv, renderer_BlitMipLevel);
      }
    }

    Pass "HiZTrace" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = hiZTraceFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

      highp sampler2D material_SSRHiZTexture;
      highp sampler2D camera_DepthTexture;
      highp sampler2D camera_DepthNormalsTexture;
      highp sampler2D material_SSRPrevColorPyramidTexture;
      highp sampler2D material_SSRPrevTraceDepthTexture;

      mat4 material_SSRInvProjMat;
      mat4 camera_ViewInvMat;
      mat4 material_SSRPrevVPMat;
      vec4 material_SSRPrevViewZRow;

      vec4 material_SSRTraceTexelSize;     // 1/w, 1/h, w, h
      vec3 material_SSRColorPyramidInfo;  // x: maxColorMip, y: colorH, z: frameJitter
      vec4 material_SSRTraceSettings;     // x: maxDistance, y: thickness, z: maxRoughness, w: edgeFade
      float material_SSRMaxSteps;
      float material_SSRHiZMaxMip;
      float material_SSRIntensity;

      struct SSRTraceOutput {
        layout(location = 0) vec4 reflection;
        #ifdef SSR_OUTPUT_HIT_DIST
          layout(location = 1) vec4 hitDist;
        #endif
      };

      float computeBorderFade(vec2 uv, float edgeFade) {
        if (edgeFade <= 0.0) {
          return (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) ? 1.0 : 0.0;
        }
        vec2 edge = min(uv, vec2(1.0) - uv);
        return saturate(min(edge.x, edge.y) / edgeFade);
      }

      bool refineSSRBinaryHit(
        float lo,
        float hi,
        float hiSceneZ,
        int maxRefineSteps,
        vec2 startUV,
        vec2 dirUV,
        float q0,
        float qDelta,
        float invW0,
        float invWDelta,
        float farClip,
        float farSentinel,
        float thicknessFloor,
        inout float hitF,
        inout float hitSceneDepth,
        inout float hitEffThickness
      ) {
        for (int b = 0; b < 4; ++b) {
          if (b >= maxRefineSteps) {
            break;
          }
          float mid = 0.5 * (lo + hi);
          float mZ = (q0 + qDelta * mid) / max(invW0 + invWDelta * mid, EPSILON);
          float mS = decodeSSRDepth(textureLod(material_SSRHiZTexture, startUV + dirUV * mid, 0.0), farClip);
          if (mZ - mS >= 0.0) {
            hi = mid;
            hiSceneZ = mS;
          } else {
            lo = mid;
          }
        }
        float zLo = (q0 + qDelta * lo) / max(invW0 + invWDelta * lo, EPSILON);
        float zHi = (q0 + qDelta * hi) / max(invW0 + invWDelta * hi, EPSILON);
        float effT = max(thicknessFloor, hiSceneZ * 0.015 + abs(zHi - zLo) * 1.5);
        if (hiSceneZ < farSentinel && zHi <= hiSceneZ + effT) {
          float denom = qDelta - hiSceneZ * invWDelta;
          hitF = abs(denom) > 1e-7 ? clamp((hiSceneZ * invW0 - q0) / denom, lo, hi) : 0.5 * (lo + hi);
          hitSceneDepth = hiSceneZ;
          hitEffThickness = effT;
          return true;
        }
        return false;
      }

      bool trySSRDirectHit(
        float f,
        float rayZ,
        float prevRayZ,
        float sceneZ,
        float diff,
        float thicknessFloor,
        inout float hitF,
        inout float hitSceneDepth,
        inout float hitEffThickness
      ) {
        float directTol = max(thicknessFloor, sceneZ * 0.015 + abs(rayZ - prevRayZ) * 0.5);
        if (diff <= directTol) {
          hitF = f;
          hitSceneDepth = sceneZ;
          hitEffThickness = directTol;
          return true;
        }
        return false;
      }

      SSRTraceOutput hiZTraceFragment(Varyings v) {
        SSRTraceOutput output;
        output.reflection = vec4(0.0);
        #ifdef SSR_OUTPUT_HIT_DIST
          output.hitDist = vec4(0.0);
        #endif

        float farClip = camera_ProjectionParams.z;
        float farSentinel = getSSRFarSentinel(farClip);
        float nearClip = camera_ProjectionParams.y;

        float rawStartDepth = texture2D(camera_DepthTexture, v.v_uv).r;
        if (rawStartDepth >= 1.0) {
          return output;
        }
        float startEyeDepth = remapDepthBufferEyeDepth(rawStartDepth);
        if (startEyeDepth <= 0.0 || startEyeDepth >= farSentinel) {
          return output;
        }

        vec3 worldNormal;
        float roughness;
        if (!unpackDepthNormals(texture2D(camera_DepthNormalsTexture, v.v_uv), worldNormal, roughness)) {
          return output;
        }

        float maxRoughness = material_SSRTraceSettings.z;
        if (roughness >= maxRoughness) {
          return output;
        }

        vec3 startPosVS = reconstructSSRViewPosition(v.v_uv, startEyeDepth, material_SSRInvProjMat);
        vec3 normalVS = normalize(mat3(camera_ViewMat) * worldNormal);
        #ifdef CAMERA_ORTHOGRAPHIC
          vec3 viewRayVS = vec3(0.0, 0.0, -1.0);
        #else
          vec3 viewRayVS = normalize(startPosVS);
        #endif

        if (dot(-viewRayVS, normalVS) <= 0.0) {
          return output;
        }

        vec3 reflDirVS = normalize(reflect(viewRayVS, normalVS));
        float normalBias = max(0.008, startEyeDepth * 0.004);
        vec3 rayStartVS = startPosVS + normalVS * normalBias;

        float maxDistance = min(material_SSRTraceSettings.x, farClip);
        if (reflDirVS.z > 1e-5) {
          float tNear = (-nearClip - 0.01 - rayStartVS.z) / reflDirVS.z;
          if (tNear <= 0.0) {
            return output;
          }
          maxDistance = min(maxDistance, tNear);
        }

        vec3 rayEndVS = rayStartVS + reflDirVS * maxDistance;
        vec4 startCS = camera_ProjMat * vec4(rayStartVS, 1.0);
        vec4 endCS = camera_ProjMat * vec4(rayEndVS, 1.0);
        if (startCS.w <= EPSILON || endCS.w <= EPSILON) {
          return output;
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
          return output;
        }

        vec2 clippedEndUV = mix(startUV, endUV, clipFrac);
        vec2 dirUV = clippedEndUV - startUV;
        vec2 traceSize = material_SSRTraceTexelSize.zw;
        float totalPx = length(dirUV * traceSize);
        if (totalPx < 1.0) {
          return output;
        }

        float invW0 = 1.0 / startCS.w;
        float invW1 = mix(invW0, 1.0 / endCS.w, clipFrac);
        float zOverW0 = rayStartVS.z * invW0;
        float zOverW1 = mix(zOverW0, rayEndVS.z / endCS.w, clipFrac);
        float q0 = -zOverW0;
        float q1 = -zOverW1;
        float qDelta = q1 - q0;
        float invWDelta = invW1 - invW0;

        float dfPerPx = 1.0 / totalPx;
        float jitter = interleavedGradientNoise(gl_FragCoord.xy + vec2(material_SSRColorPyramidInfo.z));
        int maxSteps = int(material_SSRMaxSteps);
        float thicknessFloor = material_SSRTraceSettings.y;

        bool hit = false;
        float hitF = 0.0;
        float hitSceneDepth = farClip;
        float hitEffThickness = thicknessFloor;

        #ifdef SSR_LINEAR_TRACE
          // Near-dense, far-sparse mip-0 linear trace (0 Hi-Z build passes) + 4-step binary refinement
          float fSteps = material_SSRMaxSteps;
          float fStart = min(dfPerPx * (1.0 + jitter * 0.5), 0.999);
          float fSpan = 1.0 - fStart;
          float prevF = fStart;
          float prevRayZ = q0 / max(invW0, EPSILON);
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

            float rayZ = (q0 + qDelta * f) / max(invW0 + invWDelta * f, EPSILON);
            float sceneZ = decodeSSRDepth(textureLod(material_SSRHiZTexture, uv, 0.0), farClip);
            float diff = rayZ - sceneZ;

            if (diff >= 0.0 && sceneZ < farSentinel) {
              if (prevDiff < 0.0 && f > prevF && binaryRefines < 3) {
                binaryRefines++;
                if (
                  refineSSRBinaryHit(
                    prevF, f, sceneZ, 4, startUV, dirUV, q0, qDelta, invW0, invWDelta, farClip, farSentinel, thicknessFloor,
                    hitF, hitSceneDepth, hitEffThickness
                  )
                ) {
                  hit = true;
                  break;
                }
              } else if (prevDiff >= 0.0 || f <= prevF) {
                if (trySSRDirectHit(f, rayZ, prevRayZ, sceneZ, diff, thicknessFloor, hitF, hitSceneDepth, hitEffThickness)) {
                  hit = true;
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
            float rayZ0 = (q0 + qDelta * f) / max(invW0 + invWDelta * f, EPSILON);
            float rayZ1 = (q0 + qDelta * fExit) / max(invW0 + invWDelta * fExit, EPSILON);
            float rayMinZ = min(rayZ0, rayZ1);
            float rayMaxZ = max(rayZ0, rayZ1);

            float cellMinDepth = decodeSSRDepth(textureLod(material_SSRHiZTexture, uv, float(mip)), farClip);

            if (rayMaxZ < cellMinDepth) {
              f = fNext;
              prevLinearF = f;
              prevLinearDiff = rayMaxZ - cellMinDepth;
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
              float fgTol = max(thicknessFloor, cellMinDepth * 0.02);
              if (rayMinZ > cellMinDepth + fgTol) {
                fgBlockCount++;
                if (fgBlockCount >= 3) {
                  escapeToLinear = true;
                  break;
                }
              } else if (rayZ0 < cellMinDepth && rayZ1 >= cellMinDepth) {
                float denom = qDelta - cellMinDepth * invWDelta;
                if (abs(denom) > 1e-7) {
                  float fPlane = (cellMinDepth * invW0 - q0) / denom;
                  if (fPlane > f && fPlane < fExit) {
                    f = max(f, fPlane - dfPerPx * 0.05);
                  }
                }
              }
              mip--;
              mipScale *= 2.0;
            } else {
              float spanZ = abs(rayZ1 - rayZ0);
              float effThickness = max(thicknessFloor, cellMinDepth * 0.015 + spanZ * 1.5);
              if (cellMinDepth < farSentinel && rayMinZ <= cellMinDepth + effThickness) {
                // Analytic intersection within the Point-filtered mip 0 cell [f, fExit]
                float denom = qDelta - cellMinDepth * invWDelta;
                if (abs(denom) > 1e-7) {
                  hitF = clamp((cellMinDepth * invW0 - q0) / denom, f, fExit);
                } else {
                  hitF = 0.5 * (f + fExit);
                }
                hitSceneDepth = cellMinDepth;
                hitEffThickness = effThickness;
                hit = true;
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
          if (escapeToLinear && !hit && stepsUsed < maxSteps && f < 1.0) {
            int remainingSteps = maxSteps - stepsUsed;
            float strideF = max((1.0 - f) / float(remainingSteps), dfPerPx * 2.0);
            float prevRayZ = (q0 + qDelta * prevLinearF) / max(invW0 + invWDelta * prevLinearF, EPSILON);
            int binaryRefines = 0;

            for (int j = 0; j < 12; ++j) {
              if (stepsUsed >= maxSteps || f >= 1.0) {
                break;
              }
              stepsUsed++;

              float fNext = min(1.0, f + strideF);
              vec2 uvNext = startUV + dirUV * fNext;
              if (uvNext.x < 0.0 || uvNext.x > 1.0 || uvNext.y < 0.0 || uvNext.y > 1.0) {
                break;
              }

              float rayZ = (q0 + qDelta * fNext) / max(invW0 + invWDelta * fNext, EPSILON);
              float sceneZ = decodeSSRDepth(textureLod(material_SSRHiZTexture, uvNext, 0.0), farClip);
              float diff = rayZ - sceneZ;

              if (diff >= 0.0 && prevLinearDiff < 0.0 && binaryRefines < 2) {
                binaryRefines++;
                if (
                  refineSSRBinaryHit(
                    prevLinearF, fNext, sceneZ, 2, startUV, dirUV, q0, qDelta, invW0, invWDelta, farClip, farSentinel, thicknessFloor,
                    hitF, hitSceneDepth, hitEffThickness
                  )
                ) {
                  hit = true;
                  break;
                }
              } else if (diff >= 0.0 && prevLinearDiff >= 0.0 && sceneZ < farSentinel) {
                if (trySSRDirectHit(fNext, rayZ, prevRayZ, sceneZ, diff, thicknessFloor, hitF, hitSceneDepth, hitEffThickness)) {
                  hit = true;
                  break;
                }
              }

              prevLinearF = fNext;
              prevLinearDiff = diff;
              prevRayZ = rayZ;
              f = fNext;
            }
          }
        #endif

        if (!hit) {
          return output;
        }

        vec2 hitUV = startUV + dirUV * hitF;
        vec3 hitPosVS = reconstructSSRViewPosition(hitUV, hitSceneDepth, material_SSRInvProjMat);
        float hitDist = length(hitPosVS - startPosVS);
        if (hitDist > maxDistance) {
          return output;
        }

        vec3 hitPosWS = (camera_ViewInvMat * vec4(hitPosVS, 1.0)).xyz;
        vec4 prevClip = material_SSRPrevVPMat * vec4(hitPosWS, 1.0);
        if (prevClip.w <= EPSILON) {
          return output;
        }

        vec2 prevColorUV = prevClip.xy / prevClip.w * 0.5 + 0.5;
        float edgeFade = material_SSRTraceSettings.w;
        float screenFade = computeBorderFade(hitUV, edgeFade) * computeBorderFade(prevColorUV, edgeFade);
        if (screenFade <= 0.0) {
          return output;
        }

        // Disocclusion check strictly at mip 0 of Frame N-1 Hi-Z pyramid to prevent coarse-mip grazing artifacts.
        float prevHitEyeDepth = -dot(material_SSRPrevViewZRow, vec4(hitPosWS, 1.0));
        float prevSceneEyeDepth = decodeSSRDepth(textureLod(material_SSRPrevTraceDepthTexture, prevColorUV, 0.0), farClip);
        float disoccTolerance = max(0.15, prevSceneEyeDepth * 0.05 + hitDist * 0.02);
        float disoccDiff = abs(prevHitEyeDepth - prevSceneEyeDepth);
        float historyConfidence = (prevSceneEyeDepth <= 0.0 || prevSceneEyeDepth >= farSentinel)
          ? 0.0
          : (1.0 - smoothstep(disoccTolerance * 0.5, disoccTolerance * 1.5, disoccDiff));
        if (historyConfidence <= 0.001) {
          return output;
        }

        float distFade = 1.0 - smoothstep(maxDistance * 0.75, maxDistance, hitDist);
        float hitRayZ = (q0 + qDelta * hitF) / max(invW0 + invWDelta * hitF, EPSILON);
        float hitDepthDelta = max(hitRayZ - hitSceneDepth, 0.0);
        float thicknessFade = 1.0 - smoothstep(hitEffThickness * 0.7, hitEffThickness, hitDepthDelta);
        float roughFade = 1.0 - smoothstep(maxRoughness * 0.85, maxRoughness, roughness);
        float baseConfidence = screenFade * historyConfidence * distFade * thicknessFade * roughFade;
        if (baseConfidence <= 0.001) {
          return output;
        }
        float confidence = baseConfidence * material_SSRIntensity;

        // Distance-aware cone mip lookup into previous linear color pyramid
        float projScale = abs(camera_ProjMat[1][1]) * material_SSRColorPyramidInfo.y * 0.5;
        #ifdef CAMERA_ORTHOGRAPHIC
          float coneRadiusPx = hitDist * roughness * roughness * projScale;
        #else
          float coneRadiusPx = (hitDist * roughness * roughness * projScale) / max(hitSceneDepth, 0.1);
        #endif
        float maxColorMip = material_SSRColorPyramidInfo.x;
        float coneMip = min(log2(max(coneRadiusPx, 1.0)), maxColorMip);

        vec3 radiance = textureLod(material_SSRPrevColorPyramidTexture, prevColorUV, coneMip).rgb;
        radiance = max(radiance, vec3(0.0));

        vec3 premulRadiance = radiance * confidence;
        output.reflection = vec4(premulRadiance, confidence);
        #ifdef SSR_OUTPUT_HIT_DIST
          output.hitDist = encodeSSRDepth(hitDist, farClip);
        #endif
        return output;
      }
    }

    Pass "TemporalResolve" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = temporalResolveFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

      highp sampler2D material_SSRTraceRawTexture;
      highp sampler2D material_SSRPrevSSRTexture;
      highp sampler2D camera_DepthTexture;
      highp sampler2D camera_DepthNormalsTexture;
      highp sampler2D material_SSRPrevReceiverDepthTexture;

      vec4 material_SSRTraceTexelSize;
      vec4 material_SSRTraceSettings;     // x: maxDistance, y: thickness, z: maxRoughness, w: edgeFade
      mat4 material_SSRInvProjMat;
      mat4 camera_ViewInvMat;
      mat4 material_SSRPrevVPMat;
      vec4 material_SSRPrevViewZRow;
      float material_SSRTemporalBlend;

      #ifdef SSR_HIGH_VIRTUAL_REPROJECTION
        mat4 material_SSRPrevInvProjMat;
        mat4 material_SSRPrevInvViewMat;
        highp sampler2D material_SSRHitDistTexture;
        highp sampler2D material_SSRPrevNormalRoughnessTexture;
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
        vec4 currNRTexel = texture2D(camera_DepthNormalsTexture, uv);
        bool hasCurrNR = unpackDepthNormals(currNRTexel, currNormal, roughness);
        if (!hasCurrNR || roughness >= material_SSRTraceSettings.z) {
          gl_FragColor = vec4(0.0);
          return;
        }

        vec4 currCenter = texture2D(material_SSRTraceRawTexture, uv);

        vec3 surfacePosVS = reconstructSSRViewPosition(uv, currRecvEyeDepth, material_SSRInvProjMat);
        vec3 surfacePosWS = (camera_ViewInvMat * vec4(surfacePosVS, 1.0)).xyz;

        vec2 prevUV = vec2(0.0);
        float historyWeight = material_SSRTemporalBlend;
        bool virtValid = false;

        #ifdef SSR_HIGH_VIRTUAL_REPROJECTION
          float hitDist = decodeSSRDepth(texture2D(material_SSRHitDistTexture, uv), farClip);
          vec2 virtPrevUV = vec2(0.0);
          float virtNormalDot = 0.0;

          if (hasCurrNR && hitDist > 0.0 && hitDist < farSentinel) {
            #ifdef CAMERA_ORTHOGRAPHIC
              vec3 rayDirWS = normalize(-camera_ViewInvMat[2].xyz);
            #else
              vec3 rayDirWS = normalize(surfacePosWS - camera_ViewInvMat[3].xyz);
            #endif
            vec3 virtualPosWS = surfacePosWS + rayDirWS * hitDist;
            float surfFactor = smoothstep(0.05, 0.35, roughness);
            vec3 reprojWS = mix(virtualPosWS, surfacePosWS, surfFactor);

            vec4 virtPrevClip = material_SSRPrevVPMat * vec4(reprojWS, 1.0);
            if (virtPrevClip.w > EPSILON) {
              virtPrevUV = virtPrevClip.xy / virtPrevClip.w * 0.5 + 0.5;
              if (virtPrevUV.x >= 0.0 && virtPrevUV.x <= 1.0 && virtPrevUV.y >= 0.0 && virtPrevUV.y <= 1.0) {
                float virtPrevDepth = decodeSSRDepth(textureLod(material_SSRPrevReceiverDepthTexture, virtPrevUV, 0.0), farClip);
                if (virtPrevDepth > 0.0 && virtPrevDepth < farSentinel) {
                  vec3 virtPrevSurfVS = reconstructSSRViewPosition(virtPrevUV, virtPrevDepth, material_SSRPrevInvProjMat);
                  vec3 virtPrevSurfWS = (material_SSRPrevInvViewMat * vec4(virtPrevSurfVS, 1.0)).xyz;
                  float planeDist = abs(dot(virtPrevSurfWS - surfacePosWS, currNormal));
                  float planeTol = max(0.05, currRecvEyeDepth * 0.03);
                  if (planeDist <= planeTol) {
                    vec3 prevNormal;
                    float prevRoughness;
                    if (unpackDepthNormals(texture2D(material_SSRPrevNormalRoughnessTexture, virtPrevUV), prevNormal, prevRoughness)) {
                      virtNormalDot = dot(currNormal, prevNormal);
                      if (virtNormalDot > 0.5) {
                        virtValid = true;
                      }
                    }
                  }
                }
              }
            }
          }

          if (virtValid) {
            prevUV = virtPrevUV;
            historyWeight *= pow(saturate(virtNormalDot), 4.0);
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
          float surfPrevRecvDepth = decodeSSRDepth(textureLod(material_SSRPrevReceiverDepthTexture, prevUV, 0.0), farClip);
          float expectedPrevEyeDepth = -dot(material_SSRPrevViewZRow, vec4(surfacePosWS, 1.0));
          float recvTol = max(0.05, expectedPrevEyeDepth * 0.03);
          if (surfPrevRecvDepth <= 0.0 || surfPrevRecvDepth >= farSentinel || abs(expectedPrevEyeDepth - surfPrevRecvDepth) > recvTol) {
            gl_FragColor = currCenter;
            return;
          }
          #ifdef SSR_HIGH_VIRTUAL_REPROJECTION
            vec3 prevNormal;
            float prevRoughness;
            if (hasCurrNR && unpackDepthNormals(texture2D(material_SSRPrevNormalRoughnessTexture, prevUV), prevNormal, prevRoughness)) {
              float surfNormalDot = dot(currNormal, prevNormal);
              if (surfNormalDot <= 0.5) {
                gl_FragColor = currCenter;
                return;
              }
              historyWeight *= pow(saturate(surfNormalDot), 4.0);
            } else {
              gl_FragColor = currCenter;
              return;
            }
          #endif
        }

        // Neighborhood variance clamp on current raw trace (runs only when history passes validation;
        // Clamp-wrapped material_SSRTraceRawTexture eliminates per-tap UV clamp, and center is seeded directly).
        vec2 texel = material_SSRTraceTexelSize.xy;
        vec4 m1 = currCenter;
        vec4 m2 = currCenter * currCenter;
        #ifdef SSR_TEMPORAL_5TAP_CLAMP
          vec4 sL = texture2D(material_SSRTraceRawTexture, uv - vec2(texel.x, 0.0));
          vec4 sR = texture2D(material_SSRTraceRawTexture, uv + vec2(texel.x, 0.0));
          vec4 sD = texture2D(material_SSRTraceRawTexture, uv - vec2(0.0, texel.y));
          vec4 sU = texture2D(material_SSRTraceRawTexture, uv + vec2(0.0, texel.y));
          m1 += sL + sR + sD + sU;
          m2 += sL * sL + sR * sR + sD * sD + sU * sU;
          const float invTapCount = 0.2;
        #else
          for (int y = -1; y <= 1; ++y) {
            for (int x = -1; x <= 1; ++x) {
              if (x == 0 && y == 0) {
                continue;
              }
              vec4 sampleColor = texture2D(material_SSRTraceRawTexture, uv + vec2(float(x), float(y)) * texel);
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
    }

    Pass "ColorPyramidPrefilter" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = colorPyramidPrefilterFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      vec4 renderer_SourceScaleOffset;
      vec4 material_SSRDestTexelSize;

      vec3 sanitizeHDR(vec3 c) {
        vec3 nonNeg = vec3(
          c.r >= 0.0 ? c.r : 0.0,
          c.g >= 0.0 ? c.g : 0.0,
          c.b >= 0.0 ? c.b : 0.0
        );
        return min(nonNeg, vec3(65504.0));
      }

      float karisWeight(vec3 c) {
        float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
        return 1.0 / (1.0 + lum);
      }

      void colorPyramidPrefilterFragment(Varyings v) {
        vec2 scale = renderer_SourceScaleOffset.xy;
        vec2 offset = renderer_SourceScaleOffset.zw;
        vec2 baseUV = v.v_uv * scale + offset;
        vec2 hs = max(renderer_texelSize.xy * 0.5, material_SSRDestTexelSize.xy * scale * 0.25);
        vec2 inset = min(hs, scale * 0.5);
        vec2 uvMin = offset + inset;
        vec2 uvMax = offset + scale - inset;
        #ifdef SSR_COLOR_PYRAMID_FULL_RES
          vec3 avg = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV, uvMin, uvMax), 0.0).rgb);
          gl_FragColor = vec4(avg, 1.0);
        #else
          vec3 c0 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2(-hs.x, -hs.y), uvMin, uvMax), 0.0).rgb);
          vec3 c1 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2( hs.x, -hs.y), uvMin, uvMax), 0.0).rgb);
          vec3 c2 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2(-hs.x,  hs.y), uvMin, uvMax), 0.0).rgb);
          vec3 c3 = sanitizeHDR(textureLod(renderer_BlitTexture, clamp(baseUV + vec2( hs.x,  hs.y), uvMin, uvMax), 0.0).rgb);

          float w0 = karisWeight(c0);
          float w1 = karisWeight(c1);
          float w2 = karisWeight(c2);
          float w3 = karisWeight(c3);
          vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-4);
          gl_FragColor = vec4(avg, 1.0);
        #endif
      }
    }

    Pass "ColorPyramidDownsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = colorPyramidDownsampleFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      highp sampler2D renderer_BlitTexture;
      float renderer_BlitMipLevel;
      vec4 material_SSRSourceTexelSize;

      #ifdef SSR_COLOR_PYRAMID_KARIS_DOWNSAMPLE
        float karisWeight(vec3 c) {
          float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
          return 1.0 / (1.0 + lum);
        }
      #endif

      void colorPyramidDownsampleFragment(Varyings v) {
        // 5-tap Dual Kawase downsample using bilinear taps at half-texel corners + center
        vec2 offset = material_SSRSourceTexelSize.xy;
        vec2 uvMin = offset * 0.5;
        vec2 uvMax = vec2(1.0) - uvMin;
        vec3 cCenter = textureLod(renderer_BlitTexture, clamp(v.v_uv, uvMin, uvMax), renderer_BlitMipLevel).rgb;
        vec3 c0 = textureLod(renderer_BlitTexture, clamp(v.v_uv + vec2(-offset.x, -offset.y), uvMin, uvMax), renderer_BlitMipLevel).rgb;
        vec3 c1 = textureLod(renderer_BlitTexture, clamp(v.v_uv + vec2( offset.x, -offset.y), uvMin, uvMax), renderer_BlitMipLevel).rgb;
        vec3 c2 = textureLod(renderer_BlitTexture, clamp(v.v_uv + vec2(-offset.x,  offset.y), uvMin, uvMax), renderer_BlitMipLevel).rgb;
        vec3 c3 = textureLod(renderer_BlitTexture, clamp(v.v_uv + vec2( offset.x,  offset.y), uvMin, uvMax), renderer_BlitMipLevel).rgb;
        #ifdef SSR_COLOR_PYRAMID_KARIS_DOWNSAMPLE
          float wCenter = 4.0 * karisWeight(cCenter);
          float w0 = karisWeight(c0);
          float w1 = karisWeight(c1);
          float w2 = karisWeight(c2);
          float w3 = karisWeight(c3);
          vec3 sum = (cCenter * wCenter + c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(wCenter + w0 + w1 + w2 + w3, 1e-4);
          gl_FragColor = vec4(max(sum, vec3(0.0)), 1.0);
        #else
          vec3 sum = cCenter * 4.0 + c0 + c1 + c2 + c3;
          gl_FragColor = vec4(max(sum * 0.125, vec3(0.0)), 1.0);
        #endif
      }
    }

    Pass "BilateralUpsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = false;
      }

      VertexShader = vert;
      FragmentShader = bilateralUpsampleFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Common/Common.glsl"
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

        vec2 traceSize = material_SSRTraceTexelSize.zw;
        vec2 invTraceSize = material_SSRTraceTexelSize.xy;
        vec2 tracePos = uv * traceSize - vec2(0.5);
        vec2 basePixel = floor(tracePos);
        vec2 frac = tracePos - basePixel;
        vec2 maxPixel = traceSize - vec2(1.0);
        float depthTolerance = max(0.02, fragEyeDepth * 0.008) + depthSlope * 2.0;
        float invTol = 1.0 / depthTolerance;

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
            float normalWeight = pow(saturate(dot(worldNormal, tapNormal)), 8.0);
            float w = (wx * wy) * depthWeight * normalWeight;
            if (w > 1e-4) {
              ssrAccum += texture2D(renderer_BlitTexture, sampleUV) * w;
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
    }

  }
}
