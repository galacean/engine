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
      // xy: sun screen UV, z: viewport aspect (width/height), w: radial disk falloff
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

    // Pass 3: 3D physical raymarch (Medium 16-step / High 32-step CSM + analytic Spot/Point lights)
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

      mat4 material_InvViewProjMat;
      // x: volumetricMaxDistance, y: anisotropy g, z: unused, w: unused
      vec4 material_VolumetricParams;
      // xyz: direction toward sun (-light.direction), w: anisotropy g
      vec4 material_SunDirG;
      // rgb: sunColor * scatteringAlbedo * scatteringIntensity * sunVolumetricIntensity
      vec4 material_SunScatterColor;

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
        vec4 material_VLSpotPosRange[4];
        vec4 material_VLSpotDirCos[4];
        vec4 material_VLSpotColorPen[4];
        vec4 material_VLSpotBounds[4];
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

        float density = camera_FogParams.x;
        float baseHeight = camera_FogParams.y;
        float heightFalloff = camera_FogParams.z;
        float startDistance = camera_FogParams.w;
        float maxDist = material_VolumetricParams.x;
        float g = material_VolumetricParams.y;

        float tStart = startDistance;
        float tEnd = min(sceneDist, maxDist);

        if (density <= 0.0 || tEnd <= tStart) {
          #ifdef FOG_VL_LOCAL_LIGHTS
            gl_FragColor = vec4(0.0, 0.0, 0.0, linear01Depth);
          #else
            gl_FragColor = vec4(0.0, linear01Depth, 0.0, 1.0);
          #endif
          return;
        }

        float jitter = interleavedGradientNoise(gl_FragCoord.xy);
        float fadeStart = maxDist * 0.85;
        float dirScatter = 0.0;

        #ifdef FOG_VL_DIRECT_LIGHT
          float span = tEnd - tStart;
          float dt = span / float(VL_DIR_STEPS);
          float phase = cornetteShanksPhase(dot(rayDir, material_SunDirG.xyz), g);
          float transmittance = 1.0;

          vec3 stepVec = rayDir * dt;
          float t = tStart + jitter * dt;
          vec3 posWS = rayOrigin + rayDir * t;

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

          bool uniformHeight = heightFalloff <= 1e-6;
          float hArg0 = heightFalloff * (posWS.y - baseHeight);
          float hArg1 = heightFalloff * (posWS.y + stepVec.y * float(VL_DIR_STEPS - 1) - baseHeight);
          bool useGeometricHeight = !uniformHeight && min(hArg0, hArg1) > -35.0 && max(hArg0, hArg1) < 70.0;
          float heightDecayStep = useGeometricHeight ? exp(-heightFalloff * stepVec.y) : 1.0;
          float sigma = uniformHeight ? density : (useGeometricHeight ? density * exp(-hArg0) : 0.0);
          float uniformStepExt = uniformHeight ? exp(-density * dt) : 1.0;

          for (int i = 0; i < VL_DIR_STEPS; i++) {
            if (!uniformHeight && !useGeometricHeight) {
              sigma = evalHeightFogDensity(posWS.y, density, baseHeight, heightFalloff);
            }
            float stepExt = uniformHeight ? uniformStepExt : exp(-sigma * dt);

            if (sigma > 1e-6) {
              float shadow = 1.0;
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
              float farFade = 1.0 - smoothstep(fadeStart, maxDist, t);
              dirScatter += transmittance * shadow * phase * farFade * (1.0 - stepExt);
              transmittance *= stepExt;
              if (transmittance < 0.004) {
                break;
              }
            }

            t += dt;
            posWS += stepVec;
            if (useGeometricHeight) {
              sigma *= heightDecayStep;
            }
            #ifdef FOG_VL_DIRECT_SHADOW
              #if SCENE_SHADOW_CASCADED_COUNT == 1
                scPos += scStep;
              #else
                if (prevCascade >= 0) {
                  scPos += scStep;
                }
              #endif
            #endif
          }
        #endif

        #ifdef FOG_VL_LOCAL_LIGHTS
          vec3 totalScatter = dirScatter * material_SunScatterColor.rgb;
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

            float segLen = segEnd - segStart;
            float ldt = segLen / float(VL_LOCAL_STEPS);
            float ySeg0 = rayOrigin.y + rayDir.y * segStart;
            float trans = exp(-evalHeightOpticalDepth(yStart, ySeg0, segStart - tStart, density, baseHeight, heightFalloff));
            vec3 lightColor = material_VLPointColor[li].rgb;

            float lt = segStart + jitter * ldt;
            vec3 lp = rayOrigin + rayDir * lt;
            vec3 lStep = rayDir * ldt;

            for (int s = 0; s < VL_LOCAL_STEPS; s++) {
              float sigma = evalHeightFogDensity(lp.y, density, baseHeight, heightFalloff);
              float stepExt = exp(-sigma * ldt);
              if (sigma > 1e-6) {
                vec3 toLight = lightPos - lp;
                float distSq = dot(toLight, toLight);
                float atten = evalVolumetricLightAttenuation(distSq, range);
                vec3 dirToLight = toLight * inversesqrt(max(distSq, 1e-6));
                float lPhase = cornetteShanksPhase(dot(rayDir, dirToLight), g);
                float farFade = 1.0 - smoothstep(fadeStart, maxDist, lt);
                totalScatter += lightColor * (trans * atten * lPhase * farFade * (1.0 - stepExt));
                trans *= stepExt;
              }
              lt += ldt;
              lp += lStep;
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

            float segLen = segEnd - segStart;
            float ldt = segLen / float(VL_LOCAL_STEPS);
            float ySeg0 = rayOrigin.y + rayDir.y * segStart;
            float trans = exp(-evalHeightOpticalDepth(yStart, ySeg0, segStart - tStart, density, baseHeight, heightFalloff));

            float lt = segStart + jitter * ldt;
            vec3 lp = rayOrigin + rayDir * lt;
            vec3 lStep = rayDir * ldt;

            for (int s = 0; s < VL_LOCAL_STEPS; s++) {
              float sigma = evalHeightFogDensity(lp.y, density, baseHeight, heightFalloff);
              float stepExt = exp(-sigma * ldt);
              if (sigma > 1e-6) {
                vec3 toLight = lightPos - lp;
                float distSq = dot(toLight, toLight);
                vec3 dirToLight = toLight * inversesqrt(max(distSq, 1e-6));
                float spotCos = dot(-dirToLight, lightDir);
                float spotAtten = smoothstep(penumbraCos, max(angleCos, penumbraCos + 1e-4), spotCos);
                if (spotAtten > 0.0) {
                  float atten = evalVolumetricLightAttenuation(distSq, range) * spotAtten;
                  float lPhase = cornetteShanksPhase(dot(rayDir, dirToLight), g);
                  float farFade = 1.0 - smoothstep(fadeStart, maxDist, lt);
                  totalScatter += lightColor * (trans * atten * lPhase * farFade * (1.0 - stepExt));
                }
                trans *= stepExt;
              }
              lt += ldt;
              lp += lStep;
            }
          }

          gl_FragColor = vec4(totalScatter, linear01Depth);
        #else
          gl_FragColor = vec4(dirScatter, linear01Depth, 0.0, 1.0);
        #endif
      }
    }

    // Pass 4: Separable relative-depth Cauchy bilateral blur (5-tap Medium / 7-tap High)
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
      // zw: single-texel blur direction offset (dx, 0) or (0, dy)
      vec4 renderer_SourceScaleOffset;

      void frag(Varyings v) {
        vec2 uv = v.v_uv;
        vec2 stepUV = renderer_SourceScaleOffset.zw;
        vec4 center = texture2D(renderer_BlitTexture, uv);

        #ifdef FOG_VL_LOCAL_LIGHTS
          float centerDepth = center.a;
          vec3 sum = center.rgb;
        #else
          float centerDepth = center.g;
          float sum = center.r;
        #endif

        #ifdef FOG_VL_QUALITY_HIGH
          float w0 = 0.20;
          sum *= w0;
          float totalWeight = w0;
          float weights[3];
          weights[0] = 0.18;
          weights[1] = 0.14;
          weights[2] = 0.08;

          for (int i = 1; i <= 3; i++) {
            vec2 offset = stepUV * float(i);
            float spatialW = weights[i - 1];

            vec4 sp = texture2D(renderer_BlitTexture, uv + offset);
            vec4 sn = texture2D(renderer_BlitTexture, uv - offset);

            #ifdef FOG_VL_LOCAL_LIGHTS
              float wp = spatialW * evalBilateralDepthWeight(centerDepth, sp.a);
              float wn = spatialW * evalBilateralDepthWeight(centerDepth, sn.a);
              sum += sp.rgb * wp + sn.rgb * wn;
            #else
              float wp = spatialW * evalBilateralDepthWeight(centerDepth, sp.g);
              float wn = spatialW * evalBilateralDepthWeight(centerDepth, sn.g);
              sum += sp.r * wp + sn.r * wn;
            #endif
            totalWeight += wp + wn;
          }
        #else
          // Single-pass 13-tap radius-2 Cauchy bilateral diamond for Medium tier (5x5 IGN footprint in 1 FBO pass)
          float w0 = 0.12;
          sum *= w0;
          float totalWeight = w0;
          for (int oy = -2; oy <= 2; oy++) {
            for (int ox = -2; ox <= 2; ox++) {
              int manhattan = (ox < 0 ? -ox : ox) + (oy < 0 ? -oy : oy);
              if (manhattan == 0 || manhattan > 2) continue;
              float spatialW = manhattan == 1 ? 0.10 : ((ox == 0 || oy == 0) ? 0.04 : 0.08);
              vec4 sp = texture2D(renderer_BlitTexture, uv + vec2(float(ox), float(oy)) * stepUV);
              #ifdef FOG_VL_LOCAL_LIGHTS
                float w = spatialW * evalBilateralDepthWeight(centerDepth, sp.a);
                sum += sp.rgb * w;
              #else
                float w = spatialW * evalBilateralDepthWeight(centerDepth, sp.g);
                sum += sp.r * w;
              #endif
              totalWeight += w;
            }
          }
        #endif

        float invW = 1.0 / max(totalWeight, 1e-5);
        #ifdef FOG_VL_LOCAL_LIGHTS
          gl_FragColor = vec4(sum * invW, centerDepth);
        #else
          gl_FragColor = vec4(sum * invW, centerDepth, 0.0, 1.0);
        #endif
      }
    }

    // Pass 5: 4-tap depth-aware bilateral upsample & additive composite onto colorTarget
    Pass "Composite3D" {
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
      vec4 renderer_texelSize;
      highp sampler2D camera_DepthTexture;
      vec4 material_SunScatterColor;

      void frag(Varyings v) {
        float rawDepth = texture2D(camera_DepthTexture, v.v_uv).r;
        float fullDepth = saturate(remapDepthBufferEyeDepth(rawDepth) / max(camera_ProjectionParams.z, 1e-4));

        vec2 lowSize = renderer_texelSize.zw;
        vec2 lowTexel = renderer_texelSize.xy;
        vec2 f = v.v_uv * lowSize - 0.5;
        vec2 base = floor(f);
        vec2 frac = f - base;
        vec2 uv00 = (base + 0.5) * lowTexel;

        vec4 s00 = texture2D(renderer_BlitTexture, uv00);
        vec4 s10 = texture2D(renderer_BlitTexture, uv00 + vec2(lowTexel.x, 0.0));
        vec4 s01 = texture2D(renderer_BlitTexture, uv00 + vec2(0.0, lowTexel.y));
        vec4 s11 = texture2D(renderer_BlitTexture, uv00 + lowTexel);

        float b00 = (1.0 - frac.x) * (1.0 - frac.y);
        float b10 = frac.x * (1.0 - frac.y);
        float b01 = (1.0 - frac.x) * frac.y;
        float b11 = frac.x * frac.y;

        #ifdef FOG_VL_LOCAL_LIGHTS
          float w00 = b00 * evalBilateralDepthWeight(fullDepth, s00.a) + 1e-5;
          float w10 = b10 * evalBilateralDepthWeight(fullDepth, s10.a) + 1e-5;
          float w01 = b01 * evalBilateralDepthWeight(fullDepth, s01.a) + 1e-5;
          float w11 = b11 * evalBilateralDepthWeight(fullDepth, s11.a) + 1e-5;
          vec3 scatter = (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / (w00 + w10 + w01 + w11);
        #else
          float w00 = b00 * evalBilateralDepthWeight(fullDepth, s00.g) + 1e-5;
          float w10 = b10 * evalBilateralDepthWeight(fullDepth, s10.g) + 1e-5;
          float w01 = b01 * evalBilateralDepthWeight(fullDepth, s01.g) + 1e-5;
          float w11 = b11 * evalBilateralDepthWeight(fullDepth, s11.g) + 1e-5;
          float scalar = (s00.r * w00 + s10.r * w10 + s01.r * w01 + s11.r * w11) / (w00 + w10 + w01 + w11);
          vec3 scatter = scalar * material_SunScatterColor.rgb;
        #endif

        gl_FragColor = vec4(scatter, 0.0);
      }
    }
  }
}
