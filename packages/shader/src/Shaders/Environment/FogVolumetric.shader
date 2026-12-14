Shader "Environment/FogVolumetric" {
  SubShader "Default" {
    // Pass 0: Low-tier 2D radial mask extraction
    Pass "RadialExtract" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/FogVolumetricCommon.glsl"

      sampler2D renderer_BlitTexture;
      #ifdef FOG_VL_USE_DEPTH
        highp sampler2D camera_DepthTexture;
      #endif
      // xy: sun screen UV, z: viewport aspect (width/height), w: unused
      vec4 material_SunScreenPos;

      void frag(Varyings v) {
        vec2 uv = v.v_uv;
        vec3 col = texture2D(renderer_BlitTexture, uv).rgb;
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));

        #ifdef FOG_VL_USE_DEPTH
          float rawDepth = texture2D(camera_DepthTexture, uv).r;
          float mask = smoothstep(0.999, 0.9999, rawDepth);
        #else
          float mask = smoothstep(0.45, 1.15, lum);
        #endif

        vec2 toSun = uv - material_SunScreenPos.xy;
        toSun.x *= material_SunScreenPos.z;
        float radialDisk = 1.0 - smoothstep(0.15, 0.9, length(toSun));

        vec3 chroma = lum > 1e-4 ? col / lum : vec3(1.0);
        vec3 extracted = mix(vec3(1.0), min(chroma, vec3(2.0)), 0.35) * min(lum, 2.0) * mask * radialDisk;
        gl_FragColor = vec4(extracted, 1.0);
      }
    }

    // Pass 1: Low-tier 8-tap radial blur (invoked twice: coarse then fine = 64 effective taps)
    Pass "RadialBlur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/FogVolumetricCommon.glsl"

      sampler2D renderer_BlitTexture;
      vec4 material_SunScreenPos;
      // x: stepScale, y: decay, z: maxUVSpan, w: unused
      vec4 material_RadialParams;

      void frag(Varyings v) {
        vec2 uv = v.v_uv;
        vec2 delta = material_SunScreenPos.xy - uv;
        float len = length(delta);
        if (len > material_RadialParams.z) {
          delta *= material_RadialParams.z / max(len, 1e-5);
        }
        vec2 stepUV = delta * material_RadialParams.x;

        vec3 accum = vec3(0.0);
        float weightSum = 0.0;
        float weight = 1.0;
        float decay = material_RadialParams.y;
        vec2 sampleUV = uv;

        for (int i = 0; i < 8; i++) {
          if (sampleUV.x >= 0.0 && sampleUV.x <= 1.0 && sampleUV.y >= 0.0 && sampleUV.y <= 1.0) {
            accum += texture2D(renderer_BlitTexture, sampleUV).rgb * weight;
          }
          weightSum += weight;
          weight *= decay;
          sampleUV += stepUV;
        }

        gl_FragColor = vec4(accum / max(weightSum, 1e-4), 1.0);
      }
    }

    // Pass 2: Low-tier additive composite with Cornette-Shanks angular response
    Pass "CompositeLow" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.One;
        DestinationColorBlendFactor = BlendFactor.One;
        ColorBlendOperation = BlendOperation.Add;
        SourceAlphaBlendFactor = BlendFactor.Zero;
        DestinationAlphaBlendFactor = BlendFactor.One;
        AlphaBlendOperation = BlendOperation.Add;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/FogVolumetricCommon.glsl"

      sampler2D renderer_BlitTexture;
      mat4 material_InvViewProjMat;
      vec3 camera_Position;
      vec3 camera_Forward;
      // xyz: direction toward sun (-light.direction), w: anisotropy g
      vec4 material_SunDirG;
      // rgb: sunColor * scatteringAlbedo * scatteringIntensity * lightIntensity * densityScale * forwardFade
      vec4 material_SunScatterColor;

      void frag(Varyings v) {
        vec2 ndc = vec2(v.v_uv.x * 2.0 - 1.0, 1.0 - v.v_uv.y * 2.0);
        #ifdef CAMERA_ORTHOGRAPHIC
          vec3 rayDir = camera_Forward;
        #else
          vec4 farH = material_InvViewProjMat * vec4(ndc, 1.0, 1.0);
          vec3 rayDir = safeNormalize(farH.xyz / farH.w - camera_Position);
        #endif

        float g = material_SunDirG.w;
        float cosTheta = dot(rayDir, material_SunDirG.xyz);
        float phase = cornetteShanksPhase(cosTheta, g) / max(cornetteShanksPhase(1.0, g), 1.0);
        vec3 shaft = texture2D(renderer_BlitTexture, v.v_uv).rgb;
        gl_FragColor = vec4(shaft * material_SunScatterColor.rgb * phase, 0.0);
      }
    }

    // Pass 3: Unified 3D Volumetric Fog & LocalFogVolume Raymarch -> RGBA16F(inScatter.rgb, transmittance)
    Pass "Raymarch" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/FogVolumetricCommon.glsl"

      highp sampler2D camera_DepthTexture;
      vec3 camera_Position;
      vec3 camera_Forward;
      // x: density, y: baseHeight, z: heightFalloff, w: startDistance
      vec4 camera_FogParams;
      // rgb: constant color or sky tint, a: maxOpacity
      vec4 camera_FogColor;

      struct EnvMapLight {
        vec3 diffuse;
        float mipMapLevel;
        float diffuseIntensity;
        float specularIntensity;
      };
      EnvMapLight scene_EnvMapLight;
      #ifdef SCENE_USE_SH
        vec3 scene_EnvSH[9];
      #endif
      #ifdef SCENE_USE_SPECULAR_ENV
        samplerCube scene_EnvSpecularSampler;
      #endif

      mat4 material_InvViewProjMat;
      // x: volumetricMaxDistance, y: anisotropy g, z: globalScatteringIntensity, w: unused
      vec4 material_VolumetricParams;
      // xyz: direction toward sun (-light.direction), w: anisotropy g
      vec4 material_SunDirG;
      // rgb: sunColor * scatteringAlbedo * scatteringIntensity * sunVolumetricIntensity
      vec4 material_SunScatterColor;
      // rgb: sunColor * sunVolumetricIntensity (un-tinted for LocalFogVolume albedo weighting)
      vec4 material_SunBaseColor;

      vec3 evalSceneSkyRadiance(vec3 rayDir) {
        #ifdef SCENE_USE_SPECULAR_ENV
          return textureLod(
            scene_EnvSpecularSampler,
            rayDir,
            scene_EnvMapLight.mipMapLevel * 0.75
          ).rgb * scene_EnvMapLight.specularIntensity;
        #elif defined(SCENE_USE_SH)
          vec3 l0 = scene_EnvSH[0] * 0.31830989;
          vec3 l1 = (
            scene_EnvSH[1] * rayDir.y +
            scene_EnvSH[2] * rayDir.z +
            scene_EnvSH[3] * rayDir.x
          ) * 0.47746483;
          vec3 l2 = (
            scene_EnvSH[4] * (rayDir.y * rayDir.x) +
            scene_EnvSH[5] * (rayDir.y * rayDir.z) +
            scene_EnvSH[6] * (3.0 * rayDir.z * rayDir.z - 1.0) +
            scene_EnvSH[7] * (rayDir.z * rayDir.x) +
            scene_EnvSH[8] * (rayDir.x * rayDir.x - rayDir.y * rayDir.y)
          ) * 1.27323954;
          return max(l0 + l1 + l2, vec3(0.0)) * scene_EnvMapLight.diffuseIntensity;
        #else
          return scene_EnvMapLight.diffuse * scene_EnvMapLight.diffuseIntensity;
        #endif
      }

      vec3 evalGlobalFogAmbientColor(vec3 rayDir) {
        #ifdef CAMERA_FOG_COLOR_SKY
          return evalSceneSkyRadiance(rayDir) * camera_FogColor.rgb;
        #else
          return camera_FogColor.rgb;
        #endif
      }

      #ifdef FOG_VL_DIRECT_LIGHT
        #ifdef FOG_VL_DIRECT_SHADOW
          mat4 scene_ShadowMatrices[SCENE_SHADOW_CASCADED_COUNT + 1];
          vec4 scene_ShadowSplitSpheres[4];
          vec4 scene_ShadowInfo;
          mediump sampler2DShadow scene_ShadowMap;

          mediump int computeVolumetricCascade(vec3 posWS) {
            vec3 d0 = posWS - scene_ShadowSplitSpheres[0].xyz;
            vec3 d1 = posWS - scene_ShadowSplitSpheres[1].xyz;
            vec3 d2 = posWS - scene_ShadowSplitSpheres[2].xyz;
            vec3 d3 = posWS - scene_ShadowSplitSpheres[3].xyz;
            mediump vec4 cmp = vec4(
              dot(d0, d0) < scene_ShadowSplitSpheres[0].w,
              dot(d1, d1) < scene_ShadowSplitSpheres[1].w,
              dot(d2, d2) < scene_ShadowSplitSpheres[2].w,
              dot(d3, d3) < scene_ShadowSplitSpheres[3].w
            );
            cmp.yzw = clamp(cmp.yzw - cmp.xyz, 0.0, 1.0);
            return 4 - int(dot(cmp, vec4(4.0, 3.0, 2.0, 1.0)));
          }

          float sampleVolumetricShadow(vec3 posWS, vec3 scPos) {
            if (scPos.z > 0.0 && scPos.z < 1.0 && scPos.x > 0.0 && scPos.x < 1.0 && scPos.y > 0.0 && scPos.y < 1.0) {
              float rawShadow = textureLod(scene_ShadowMap, scPos, 0.0);
              vec3 camToPos = posWS - camera_Position;
              float fade = saturate(dot(camToPos, camToPos) * scene_ShadowInfo.z + scene_ShadowInfo.w);
              return mix(1.0, mix(rawShadow, 1.0, fade), scene_ShadowInfo.x);
            }
            return 1.0;
          }
        #endif
        #ifdef SCENE_CLOUD_SHADOW
          sampler2D scene_CloudDirectionCache;
          vec4 scene_CloudShadowOrigin;
          vec4 scene_CloudShadowSunDir;
          vec4 scene_CloudLayerParams;

          float sampleVolumetricCloudShadow(vec3 positionWS) {
            float strength = scene_CloudShadowOrigin.w;
            float ready = scene_CloudLayerParams.w;
            if (strength <= 1e-4 || ready < 0.5) {
              return 1.0;
            }
            vec3 sunDir = scene_CloudShadowSunDir.xyz;
            if (sunDir.y <= 1e-3) {
              return 1.0 - strength;
            }
            float planetR = scene_CloudLayerParams.x;
            float cloudBase = scene_CloudLayerParams.y;
            vec3 origin = scene_CloudShadowOrigin.xyz;
            vec3 center = vec3(origin.x, -planetR, origin.z);
            vec3 oc = positionWS - center;
            float r = planetR + cloudBase;
            float b = dot(oc, sunDir);
            float c = dot(oc, oc) - r * r;
            float disc = b * b - c;
            if (disc < 0.0) {
              return 1.0;
            }
            float hitDist = max(-b + sqrt(disc), 0.0);
            vec3 cloudPoint = positionWS + sunDir * hitDist;
            vec3 relDir = cloudPoint - origin;
            if (relDir.y <= 1e-3) {
              return 1.0;
            }
            vec3 relRay = normalize(relDir);
            vec2 octD = relRay.xz / max(abs(relRay.x) + max(relRay.y, 0.0) + abs(relRay.z), 1e-5);
            vec2 uv = vec2(octD.x + octD.y, octD.x - octD.y) * 0.5 + 0.5;
            float halfTexel = 0.5 * scene_CloudShadowSunDir.w;
            uv = clamp(uv, vec2(halfTexel), vec2(1.0 - halfTexel));
            float cloudAlpha = texture2D(scene_CloudDirectionCache, uv).a;
            return clamp(1.0 - cloudAlpha * strength, 0.0, 1.0);
          }
        #endif
      #endif

      #ifdef FOG_VL_LOCAL_LIGHTS
        // x: pointCount, y: spotCount
        vec4 material_VLLightCounts;
        vec4 material_VLPointPosRange[4];
        vec4 material_VLPointColor[4];
        vec4 material_VLPointBaseColor[4];
        vec4 material_VLSpotPosRange[4];
        vec4 material_VLSpotDirCos[4];
        vec4 material_VLSpotColorPen[4];
        vec4 material_VLSpotBaseColor[4];
        vec4 material_VLSpotBounds[4];
      #endif

      #ifdef FOG_VL_LOCAL_VOLUMES
        float material_LFVCount;
        vec4 material_LFVRow0[8];
        vec4 material_LFVRow1[8];
        vec4 material_LFVRow2[8];
        // rgb: albedo, w: peak density
        vec4 material_LFVColorDensity[8];
        // x: shape (0=Box, 1=Sphere), y: edgeFalloff, z: heightFalloff, w: anisotropy g
        vec4 material_LFVParams[8];
        // xyz: world bounding sphere center, w: radius
        vec4 material_LFVBounds[8];

        void sampleAllLocalVolumes(
          vec3 posWS,
          float t,
          int lfvCount,
          float lfvTMin[8],
          float lfvTMax[8],
          out float totalSigma,
          out vec3 weightedAlbedo,
          out float weightedG
        ) {
          totalSigma = 0.0;
          weightedAlbedo = vec3(0.0);
          weightedG = 0.0;
          for (int vi = 0; vi < 8; vi++) {
            if (vi >= lfvCount) break;
            if (t < lfvTMin[vi] || t > lfvTMax[vi]) continue;
            vec3 q = vec3(
              dot(material_LFVRow0[vi].xyz, posWS) + material_LFVRow0[vi].w,
              dot(material_LFVRow1[vi].xyz, posWS) + material_LFVRow1[vi].w,
              dot(material_LFVRow2[vi].xyz, posWS) + material_LFVRow2[vi].w
            );
            vec4 cd = material_LFVColorDensity[vi];
            vec4 pr = material_LFVParams[vi];
            float s = evalLocalFogVolumeShapeDensity(q, cd.w, pr.x, pr.y, pr.z);
            if (s > 1e-6) {
              totalSigma += s;
              weightedAlbedo += cd.rgb * s;
              weightedG += pr.w * s;
            }
          }
        }
      #endif

      #ifdef FOG_VL_QUALITY_HIGH
        #define VL_DIR_STEPS 32
        #define VL_LOCAL_STEPS 12
      #else
        #define VL_DIR_STEPS 16
        #define VL_LOCAL_STEPS 8
      #endif

      void frag(Varyings v) {
        float rawDepth = texture2D(camera_DepthTexture, v.v_uv).r;
        vec3 rayOrigin;
        vec3 rayDir;
        float sceneDist;
        float linear01Depth;
        reconstructVolumetricRay(
          v.v_uv,
          rawDepth,
          material_InvViewProjMat,
          camera_Position,
          camera_Forward,
          rayOrigin,
          rayDir,
          sceneDist,
          linear01Depth
        );

        #ifdef FOG_VL_GLOBAL_FOG
          float density = camera_FogParams.x;
          float baseHeight = camera_FogParams.y;
          float heightFalloff = camera_FogParams.z;
          float startDistance = camera_FogParams.w;
          float maxOpacity = camera_FogColor.a;
          float maxDist = material_VolumetricParams.x;
        #else
          float density = 0.0;
          float baseHeight = 0.0;
          float heightFalloff = 0.0;
          float startDistance = 0.0;
          float maxOpacity = 0.0;
          float maxDist = camera_ProjectionParams.z;
        #endif

        float g = material_VolumetricParams.y;
        float tStart = startDistance;
        float tEnd = min(sceneDist, maxDist);

        #ifdef FOG_VL_LOCAL_VOLUMES
          int lfvCount = int(material_LFVCount + 0.5);
          float lfvTMin[8];
          float lfvTMax[8];
          bool hitAnyVolume = false;
          float tightMin = sceneDist;
          float tightMax = 0.0;
          float lfvSpanEnd = sceneDist;
          #ifdef FOG_VL_GLOBAL_FOG
            lfvSpanEnd = tEnd;
          #endif
          for (int vi = 0; vi < 8; vi++) {
            lfvTMin[vi] = 0.0;
            lfvTMax[vi] = -1.0;
            if (vi >= lfvCount) continue;
            vec4 b = material_LFVBounds[vi];
            float s0;
            float s1;
            if (intersectRaySphereSpan(rayOrigin, rayDir, b.xyz, b.w, 0.0, lfvSpanEnd, s0, s1)) {
              lfvTMin[vi] = s0;
              lfvTMax[vi] = s1;
              tightMin = min(tightMin, s0);
              tightMax = max(tightMax, s1);
              hitAnyVolume = true;
            }
          }
          #ifndef FOG_VL_GLOBAL_FOG
            if (!hitAnyVolume || tightMax <= tightMin) {
              gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
              return;
            }
            tStart = tightMin;
            tEnd = tightMax;
          #endif
        #endif

        if (tEnd <= tStart) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        float jitter = interleavedGradientNoise(gl_FragCoord.xy);
        float fadeStart = maxDist * 0.85;

        vec3 totalScatter = vec3(0.0);
        float minGlobalTrans = 1.0 - maxOpacity;
        float transGlobal = 1.0;
        float transLocal = 1.0;
        float transShaft = 1.0;

        vec3 globalAmbientColor = evalGlobalFogAmbientColor(rayDir);
        #ifdef FOG_VL_LOCAL_VOLUMES
          vec3 sceneAmbientRadiance = evalSceneSkyRadiance(rayDir);
        #endif

        // Primary raymarch: global 3D fog extinction + ambient/sky + directional CSM shafts + LocalFogVolumes
        #if defined(FOG_VL_GLOBAL_FOG) || defined(FOG_VL_LOCAL_VOLUMES)
          float span = tEnd - tStart;
          float dt = span / float(VL_DIR_STEPS);
          vec3 stepVec = rayDir * dt;
          float t = tStart + jitter * dt;
          vec3 posWS = rayOrigin + rayDir * t;

          #ifdef FOG_VL_DIRECT_LIGHT
            float sunCos = dot(rayDir, material_SunDirG.xyz);
            float globalSunPhase = cornetteShanksPhase(sunCos, g);
            #ifdef FOG_VL_DIRECT_SHADOW
              #if SCENE_SHADOW_CASCADED_COUNT == 1
                vec3 scPos = (scene_ShadowMatrices[0] * vec4(posWS, 1.0)).xyz;
                vec3 scStep = (scene_ShadowMatrices[0] * vec4(stepVec, 0.0)).xyz;
              #else
                int prevCascade = -1;
                vec3 scPos = vec3(0.0);
                vec3 scStep = vec3(0.0);
              #endif
            #endif
          #endif

          #ifdef FOG_VL_GLOBAL_FOG
            bool hasGlobalDensity = density > 0.0;
            bool uniformGlobalHeight = heightFalloff <= 1e-6;
            float hArg0 = heightFalloff * (posWS.y - baseHeight);
            float hArg1 = heightFalloff * (posWS.y + stepVec.y * float(VL_DIR_STEPS - 1) - baseHeight);
            bool useGeomHeight = hasGlobalDensity && !uniformGlobalHeight && min(hArg0, hArg1) > -35.0 && max(hArg0, hArg1) < 70.0;
            float heightDecayStep = useGeomHeight ? exp(-heightFalloff * stepVec.y) : 1.0;
            float sigmaGCur = hasGlobalDensity ? (uniformGlobalHeight ? density : (useGeomHeight ? density * exp(-hArg0) : 0.0)) : 0.0;
            float uniformStepExtG = (hasGlobalDensity && uniformGlobalHeight) ? exp(-density * dt) : 1.0;
          #endif

          for (int i = 0; i < VL_DIR_STEPS; i++) {
            float sigmaG = 0.0;
            #ifdef FOG_VL_GLOBAL_FOG
              if (hasGlobalDensity) {
                sigmaG = (uniformGlobalHeight || useGeomHeight) ? sigmaGCur : evalHeightFogDensity(posWS.y, density, baseHeight, heightFalloff);
              }
            #endif

            float sigmaL = 0.0;
            vec3 localAlbedoSum = vec3(0.0);
            float localGSum = 0.0;
            #ifdef FOG_VL_LOCAL_VOLUMES
              if (hitAnyVolume) {
                sampleAllLocalVolumes(posWS, t, lfvCount, lfvTMin, lfvTMax, sigmaL, localAlbedoSum, localGSum);
              }
            #endif

            float shadow = 1.0;
            #ifdef FOG_VL_DIRECT_LIGHT
              #if defined(FOG_VL_DIRECT_SHADOW) || defined(SCENE_CLOUD_SHADOW)
                if (sigmaG > 1e-6 || sigmaL > 1e-6) {
                  #ifdef FOG_VL_DIRECT_SHADOW
                    #if SCENE_SHADOW_CASCADED_COUNT > 1
                      int cascade = computeVolumetricCascade(posWS);
                      if (cascade != prevCascade) {
                        prevCascade = cascade;
                        mat4 shadowMat = scene_ShadowMatrices[cascade];
                        scPos = (shadowMat * vec4(posWS, 1.0)).xyz;
                        scStep = (shadowMat * vec4(stepVec, 0.0)).xyz;
                      }
                    #endif
                    shadow = sampleVolumetricShadow(posWS, scPos);
                  #endif
                  #ifdef SCENE_CLOUD_SHADOW
                    shadow *= sampleVolumetricCloudShadow(posWS);
                  #endif
                }
              #endif
            #endif

            #ifdef FOG_VL_GLOBAL_FOG
              if (sigmaG > 1e-6) {
                float stepExtG = uniformGlobalHeight ? uniformStepExtG : exp(-sigmaG * dt);
                float prevG = max(transGlobal, minGlobalTrans);
                float nextRawG = transGlobal * stepExtG;
                float nextG = max(nextRawG, minGlobalTrans);
                float deltaG = prevG - nextG;

                // Global 3D ambient / sky fog in-scattering (exact match to A1 maxOpacity cap)
                if (deltaG > 0.0) {
                  totalScatter += globalAmbientColor * (transLocal * deltaG);
                }

                // Directional sun volumetric shafts in global medium (works with CSM shadows and/or volumetric cloud shadows)
                #ifdef FOG_VL_DIRECT_LIGHT
                  #if defined(FOG_VL_DIRECT_SHADOW) || defined(SCENE_CLOUD_SHADOW)
                    float farFade = 1.0 - smoothstep(fadeStart, maxDist, t);
                    totalScatter += material_SunScatterColor.rgb * (transShaft * transLocal * shadow * globalSunPhase * farFade * (1.0 - stepExtG));
                  #endif
                #endif

                transGlobal = nextRawG;
                transShaft *= stepExtG;
              }
            #endif

            #ifdef FOG_VL_LOCAL_VOLUMES
              if (sigmaL > 1e-6) {
                float stepExtL = exp(-sigmaL * dt);
                float stepScatterL = 1.0 - stepExtL;
                vec3 avgAlbedo = localAlbedoSum / sigmaL;
                float avgG = localGSum / sigmaL;

                vec3 localStepRadiance = sceneAmbientRadiance;
                #ifdef FOG_VL_DIRECT_LIGHT
                  float localSunPhase = cornetteShanksPhase(sunCos, avgG);
                  localStepRadiance += material_SunBaseColor.rgb * (shadow * localSunPhase);
                #endif

                float visTrans = max(transGlobal, minGlobalTrans) * transLocal;
                totalScatter += avgAlbedo * localStepRadiance * (visTrans * stepScatterL);
                transLocal *= stepExtL;
              }
            #endif

            if (transLocal < 0.004 && transShaft < 0.004 && max(transGlobal, minGlobalTrans) * transLocal < 0.004) {
              break;
            }

            t += dt;
            posWS += stepVec;
            #ifdef FOG_VL_GLOBAL_FOG
              if (useGeomHeight) {
                sigmaGCur *= heightDecayStep;
              }
            #endif
            #ifdef FOG_VL_DIRECT_LIGHT
              #ifdef FOG_VL_DIRECT_SHADOW
                #if SCENE_SHADOW_CASCADED_COUNT == 1
                  scPos += scStep;
                #else
                  if (prevCascade >= 0) {
                    scPos += scStep;
                  }
                #endif
              #endif
            #endif
          }
        #endif

        // Analytic local PointLights & SpotLights (illuminate both global medium and LocalFogVolumes)
        #ifdef FOG_VL_LOCAL_LIGHTS
          int pointCount = int(material_VLLightCounts.x + 0.5);
          int spotCount = int(material_VLLightCounts.y + 0.5);
          float yStart = rayOrigin.y + rayDir.y * tStart;

          for (int li = 0; li < 4; li++) {
            if (li >= pointCount) break;
            vec4 posRange = material_VLPointPosRange[li];
            vec3 lightPos = posRange.xyz;
            float range = posRange.w;
            float segStart;
            float segEnd;
            if (!intersectRaySphereSpan(rayOrigin, rayDir, lightPos, range, tStart, tEnd, segStart, segEnd)) {
              continue;
            }

            float ySeg0 = rayOrigin.y + rayDir.y * segStart;
            float trans = exp(-evalHeightOpticalDepth(yStart, ySeg0, segStart - tStart, density, baseHeight, heightFalloff));
            vec3 lightColor = material_VLPointColor[li].rgb;
            vec3 baseColor = material_VLPointBaseColor[li].rgb;

            float tClosest;
            float perpDist;
            float theta0;
            float dTheta;
            setupEquiAngularSpan(rayOrigin, rayDir, lightPos, segStart, segEnd, tClosest, perpDist, theta0, dTheta, float(VL_LOCAL_STEPS));
            float eqBase = dTheta / perpDist;
            float tPrev = segStart;

            for (int s = 0; s < VL_LOCAL_STEPS; s++) {
              float thetaNext = theta0 + float(s + 1) * dTheta;
              float tNext = (s == VL_LOCAL_STEPS - 1) ? segEnd : clamp(tClosest + perpDist * tan(thetaNext), tPrev, segEnd);
              float ldt = max(tNext - tPrev, 0.0);
              float thetaS = theta0 + (float(s) + jitter) * dTheta;
              float lt = clamp(tClosest + perpDist * tan(thetaS), tPrev, tNext);
              vec3 lp = rayOrigin + rayDir * lt;

              float sigmaG = density > 0.0 ? evalHeightFogDensity(lp.y, density, baseHeight, heightFalloff) : 0.0;
              float sigmaL = 0.0;
              vec3 localAlbedoSum = vec3(0.0);
              float localGSum = 0.0;
              #ifdef FOG_VL_LOCAL_VOLUMES
                if (hitAnyVolume) {
                  sampleAllLocalVolumes(lp, lt, lfvCount, lfvTMin, lfvTMax, sigmaL, localAlbedoSum, localGSum);
                }
              #endif

              float sigmaTotal = sigmaG + sigmaL;
              if (sigmaTotal > 1e-6 && ldt > 0.0) {
                float stepExt = exp(-sigmaTotal * ldt);
                float opticalStep = sigmaTotal * ldt;
                float avgTrans = opticalStep > 1e-3 ? (1.0 - stepExt) / opticalStep : (1.0 - opticalStep * (0.5 - opticalStep * 0.16666667));
                vec3 toLight = lightPos - lp;
                float distSq = dot(toLight, toLight);
                float rangeWindow = evalVolumetricRangeWindow(distSq, range);
                vec3 dirToLight = toLight * inversesqrt(max(distSq, 1e-6));
                float cosL = dot(rayDir, dirToLight);

                vec3 stepLight = vec3(0.0);
                if (sigmaG > 1e-6) {
                  float farFade = 1.0 - smoothstep(fadeStart, maxDist, lt);
                  stepLight += lightColor * (cornetteShanksPhase(cosL, g) * farFade * (sigmaG / sigmaTotal));
                }
                #ifdef FOG_VL_LOCAL_VOLUMES
                  if (sigmaL > 1e-6) {
                    float localPhase = cornetteShanksPhase(cosL, localGSum / sigmaL);
                    stepLight += baseColor * (localAlbedoSum / sigmaTotal) * localPhase;
                  }
                #endif

                totalScatter += stepLight * (trans * sigmaTotal * eqBase * rangeWindow * avgTrans);
                trans *= stepExt;
              }
              tPrev = tNext;
            }
          }

          for (int li = 0; li < 4; li++) {
            if (li >= spotCount) break;
            vec4 posRange = material_VLSpotPosRange[li];
            vec4 dirCos = material_VLSpotDirCos[li];
            vec4 colorPen = material_VLSpotColorPen[li];
            vec4 bounds = material_VLSpotBounds[li];

            float segStart;
            float segEnd;
            if (!intersectRaySphereSpan(rayOrigin, rayDir, bounds.xyz, bounds.w, tStart, tEnd, segStart, segEnd)) {
              continue;
            }

            vec3 lightPos = posRange.xyz;
            float range = posRange.w;
            vec3 lightDir = dirCos.xyz;
            float angleCos = dirCos.w;
            float penumbraCos = colorPen.w;
            vec3 lightColor = colorPen.rgb;
            vec3 baseColor = material_VLSpotBaseColor[li].rgb;

            float ySeg0 = rayOrigin.y + rayDir.y * segStart;
            float trans = exp(-evalHeightOpticalDepth(yStart, ySeg0, segStart - tStart, density, baseHeight, heightFalloff));

            float tClosest;
            float perpDist;
            float theta0;
            float dTheta;
            setupEquiAngularSpan(rayOrigin, rayDir, lightPos, segStart, segEnd, tClosest, perpDist, theta0, dTheta, float(VL_LOCAL_STEPS));
            float eqBase = dTheta / perpDist;
            float tPrev = segStart;

            for (int s = 0; s < VL_LOCAL_STEPS; s++) {
              float thetaNext = theta0 + float(s + 1) * dTheta;
              float tNext = (s == VL_LOCAL_STEPS - 1) ? segEnd : clamp(tClosest + perpDist * tan(thetaNext), tPrev, segEnd);
              float ldt = max(tNext - tPrev, 0.0);
              float thetaS = theta0 + (float(s) + jitter) * dTheta;
              float lt = clamp(tClosest + perpDist * tan(thetaS), tPrev, tNext);
              vec3 lp = rayOrigin + rayDir * lt;

              float sigmaG = density > 0.0 ? evalHeightFogDensity(lp.y, density, baseHeight, heightFalloff) : 0.0;
              float sigmaL = 0.0;
              vec3 localAlbedoSum = vec3(0.0);
              float localGSum = 0.0;
              #ifdef FOG_VL_LOCAL_VOLUMES
                if (hitAnyVolume) {
                  sampleAllLocalVolumes(lp, lt, lfvCount, lfvTMin, lfvTMax, sigmaL, localAlbedoSum, localGSum);
                }
              #endif

              float sigmaTotal = sigmaG + sigmaL;
              if (sigmaTotal > 1e-6 && ldt > 0.0) {
                float stepExt = exp(-sigmaTotal * ldt);
                vec3 toLight = lightPos - lp;
                float distSq = dot(toLight, toLight);
                vec3 dirToLight = toLight * inversesqrt(max(distSq, 1e-6));
                float spotCos = dot(-dirToLight, lightDir);
                float spotAtten = smoothstep(penumbraCos, max(angleCos, penumbraCos + 1e-4), spotCos);
                if (spotAtten > 0.0) {
                  float opticalStep = sigmaTotal * ldt;
                  float avgTrans = opticalStep > 1e-3 ? (1.0 - stepExt) / opticalStep : (1.0 - opticalStep * (0.5 - opticalStep * 0.16666667));
                  float rangeWindow = evalVolumetricRangeWindow(distSq, range) * spotAtten;
                  float cosL = dot(rayDir, dirToLight);

                  vec3 stepLight = vec3(0.0);
                  if (sigmaG > 1e-6) {
                    float farFade = 1.0 - smoothstep(fadeStart, maxDist, lt);
                    stepLight += lightColor * (cornetteShanksPhase(cosL, g) * farFade * (sigmaG / sigmaTotal));
                  }
                  #ifdef FOG_VL_LOCAL_VOLUMES
                    if (sigmaL > 1e-6) {
                      float localPhase = cornetteShanksPhase(cosL, localGSum / sigmaL);
                      stepLight += baseColor * (localAlbedoSum / sigmaTotal) * localPhase;
                    }
                  #endif

                  totalScatter += stepLight * (trans * sigmaTotal * eqBase * rangeWindow * avgTrans);
                }
                trans *= stepExt;
              }
              tPrev = tNext;
            }
          }
        #endif

        float finalTransmittance = max(transGlobal, minGlobalTrans) * transLocal;
        gl_FragColor = vec4(totalScatter, finalTransmittance);
      }
    }

    // Pass 4: Unified separable relative-depth Cauchy bilateral blur for RGBA16F(inScatter.rgb, transmittance)
    Pass "BilateralBlur" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/FogVolumetricCommon.glsl"

      sampler2D renderer_BlitTexture;
      highp sampler2D camera_DepthTexture;
      // zw: single-texel blur direction offset (dx, 0) or (0, dy)
      vec4 renderer_SourceScaleOffset;

      void frag(Varyings v) {
        vec2 uv = v.v_uv;
        vec2 stepUV = renderer_SourceScaleOffset.zw;
        float centerDepth = evalLinear01Depth(texture2D(camera_DepthTexture, uv).r);
        vec4 center = texture2D(renderer_BlitTexture, uv);

        #ifdef FOG_VL_QUALITY_HIGH
          float w0 = 0.20;
          vec4 sum = center * w0;
          float totalWeight = w0;
          float weights[3];
          weights[0] = 0.18;
          weights[1] = 0.14;
          weights[2] = 0.08;

          for (int i = 1; i <= 3; i++) {
            vec2 offset = stepUV * float(i);
            float spatialW = weights[i - 1];

            vec2 uvp = uv + offset;
            vec2 uvn = uv - offset;
            float dp = evalLinear01Depth(texture2D(camera_DepthTexture, uvp).r);
            float dn = evalLinear01Depth(texture2D(camera_DepthTexture, uvn).r);
            float wp = spatialW * evalBilateralDepthWeight(centerDepth, dp);
            float wn = spatialW * evalBilateralDepthWeight(centerDepth, dn);

            sum += texture2D(renderer_BlitTexture, uvp) * wp + texture2D(renderer_BlitTexture, uvn) * wn;
            totalWeight += wp + wn;
          }
        #else
          // Single-pass 13-tap radius-2 Cauchy bilateral diamond for Medium tier (5x5 IGN footprint in 1 FBO pass)
          float w0 = 0.12;
          vec4 sum = center * w0;
          float totalWeight = w0;
          for (int oy = -2; oy <= 2; oy++) {
            for (int ox = -2; ox <= 2; ox++) {
              int manhattan = (ox < 0 ? -ox : ox) + (oy < 0 ? -oy : oy);
              if (manhattan == 0 || manhattan > 2) continue;
              float spatialW = manhattan == 1 ? 0.10 : ((ox == 0 || oy == 0) ? 0.04 : 0.08);
              vec2 uvS = uv + vec2(float(ox), float(oy)) * stepUV;
              float dS = evalLinear01Depth(texture2D(camera_DepthTexture, uvS).r);
              float w = spatialW * evalBilateralDepthWeight(centerDepth, dS);
              sum += texture2D(renderer_BlitTexture, uvS) * w;
              totalWeight += w;
            }
          }
        #endif

        gl_FragColor = sum / max(totalWeight, 1e-5);
      }
    }

    // Pass 5: Unified 4-tap depth-aware bilateral upsample & premultiplied-transmittance composite (Out = scatter + T * Dst)
    Pass "Composite3D" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.One;
        DestinationColorBlendFactor = BlendFactor.SourceAlpha;
        ColorBlendOperation = BlendOperation.Add;
        SourceAlphaBlendFactor = BlendFactor.Zero;
        DestinationAlphaBlendFactor = BlendFactor.One;
        AlphaBlendOperation = BlendOperation.Add;
      }

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/FogVolumetricCommon.glsl"

      sampler2D renderer_BlitTexture;
      vec4 renderer_texelSize;
      highp sampler2D camera_DepthTexture;

      void frag(Varyings v) {
        float fullDepth = evalLinear01Depth(texture2D(camera_DepthTexture, v.v_uv).r);

        vec2 lowSize = renderer_texelSize.zw;
        vec2 lowTexel = renderer_texelSize.xy;
        vec2 f = v.v_uv * lowSize - 0.5;
        vec2 base = floor(f);
        vec2 frac = f - base;
        vec2 uv00 = (base + 0.5) * lowTexel;
        vec2 uv10 = uv00 + vec2(lowTexel.x, 0.0);
        vec2 uv01 = uv00 + vec2(0.0, lowTexel.y);
        vec2 uv11 = uv00 + lowTexel;

        vec4 s00 = texture2D(renderer_BlitTexture, uv00);
        vec4 s10 = texture2D(renderer_BlitTexture, uv10);
        vec4 s01 = texture2D(renderer_BlitTexture, uv01);
        vec4 s11 = texture2D(renderer_BlitTexture, uv11);

        float d00 = evalLinear01Depth(texture2D(camera_DepthTexture, uv00).r);
        float d10 = evalLinear01Depth(texture2D(camera_DepthTexture, uv10).r);
        float d01 = evalLinear01Depth(texture2D(camera_DepthTexture, uv01).r);
        float d11 = evalLinear01Depth(texture2D(camera_DepthTexture, uv11).r);

        float w00 = (1.0 - frac.x) * (1.0 - frac.y) * evalBilateralDepthWeight(fullDepth, d00) + 1e-5;
        float w10 = frac.x * (1.0 - frac.y) * evalBilateralDepthWeight(fullDepth, d10) + 1e-5;
        float w01 = (1.0 - frac.x) * frac.y * evalBilateralDepthWeight(fullDepth, d01) + 1e-5;
        float w11 = frac.x * frac.y * evalBilateralDepthWeight(fullDepth, d11) + 1e-5;

        gl_FragColor = (s00 * w00 + s10 * w10 + s01 * w01 + s11 * w11) / (w00 + w10 + w01 + w11);
      }
    }
  }
}
