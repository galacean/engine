Shader "Environment/VolumetricCloud" {
  SubShader "Default" {
    // Pass 0: Hemi-Octahedron Direction Cache with TBDR-friendly temporal amortization
    Pass "DirectionCache" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert;
      FragmentShader = fragCache;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Environment/CloudShadow.glsl"
      #ifdef CAMERA_ATMOSPHERE
        #include "ShaderLibrary/Environment/AtmosphereCommon.glsl"
      #endif

      sampler2D material_NoiseAtlas;
      sampler2D material_WeatherMap;
      sampler2D material_MultiScatterLUT;
      sampler2D material_PrevCache;

      // x = planetRadiusM, y = altitudeM, z = thicknessM, w = observerAltitudeM
      vec4 material_LayerParams;
      // x = coverage, y = density, z = cloudType, w = erosion
      vec4 material_ShapeParams;
      // x = multiScattering, y = multiScatterDecodeScale, z = maxSteps, w = lightSteps
      vec4 material_ScatterParams;
      // xyz = sunDirection (toward light), w = hasAtmosphere (0 or 1)
      vec4 material_SunDir;
      // rgb = fallback/base light color, w = frameJitter (0..1)
      vec4 material_SunColor;
      // xy = totalWindOffsetXZ (m), zw = frameWindDeltaXZ (m)
      vec4 material_WindParams;
      // x = cacheSize, y = amortizationMod (1=burst, 2/4/8), z = framePhase, w = historyWeight
      vec4 material_TemporalParams;

      float cloudRemap(float v, float lo, float hi) {
        return clamp((v - lo) / max(hi - lo, 1e-4), 0.0, 1.0);
      }

      float cloudHG(float cosTheta, float g) {
        float g2 = g * g;
        float d = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
        return (1.0 - g2) / (4.0 * PI * d * sqrt(d));
      }

      float cloudDualPhase(float cosTheta) {
        return mix(cloudHG(cosTheta, 0.84), cloudHG(cosTheta, -0.30), 0.22);
      }

      vec2 cloudAtlasUV(vec2 xy, float slice) {
        float s = mod(slice, 64.0);
        vec2 tile = vec2(mod(s, 8.0), floor(s / 8.0));
        vec2 inside = (fract(xy) * 31.0 + 0.5) / 32.0;
        return (tile + inside) / 8.0;
      }

      vec4 sampleCloudNoise3D(vec3 p) {
        vec3 w = fract(p);
        float z = w.z * 64.0;
        float s0 = floor(z);
        return mix(
          textureLod(material_NoiseAtlas, cloudAtlasUV(w.xy, s0), 0.0),
          textureLod(material_NoiseAtlas, cloudAtlasUV(w.xy, s0 + 1.0), 0.0),
          fract(z)
        );
      }

      vec2 cloudLayerHit(vec3 ray, float planetR, float observerAlt, float baseAlt, float thickness) {
        float obsR = planetR + observerAlt;
        float inR = planetR + baseAlt;
        float outR = inR + thickness;
        float proj = obsR * ray.y;
        float p2 = proj * proj;
        float inDisc = p2 + (inR - obsR) * (inR + obsR);
        float outDisc = p2 + (outR - obsR) * (outR + obsR);
        float tNear = obsR < inR ? max(0.0, -proj + sqrt(max(inDisc, 0.0))) : 0.0;
        float tFar = max(0.0, -proj + sqrt(max(outDisc, 0.0)));
        return vec2(tNear, tFar);
      }

      float cloudHeightGradient(float h, float cloudType) {
        // 0 = stratus (thin flat), 0.5 = cumulus (puffy mid-top), 1.0 = cumulonimbus (tall anvil)
        float stratus = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.28, 0.48, h));
        float cumulus = smoothstep(0.0, 0.14, h) * (1.0 - smoothstep(0.55, 0.85, h));
        float anvil = smoothstep(0.0, 0.10, h) * (1.0 - smoothstep(0.82, 0.99, h));
        float lowMid = mix(stratus, cumulus, clamp(cloudType * 2.0, 0.0, 1.0));
        return mix(lowMid, anvil, clamp(cloudType * 2.0 - 1.0, 0.0, 1.0));
      }

      float sampleCloudDensity(vec3 pos, float h, float detailWeight) {
        float coverage = material_ShapeParams.x;
        if (coverage <= 0.001) return 0.0;

        vec2 advXZ = pos.xz - material_WindParams.xy;
        vec4 weather = textureLod(material_WeatherMap, fract(advXZ * 0.000055), 0.0);
        // Span cleanly from 0% clear sky (coverage=0) -> crisp broken cumulus (0.5) -> 100% overcast (coverage=1)
        float localCov = clamp((weather.r - (1.0 - coverage * 1.48)) / 0.52, 0.0, 1.0);
        if (localCov <= 0.001) return 0.0;

        float cType = clamp(material_ShapeParams.z + (weather.g - 0.5) * 0.45, 0.0, 1.0);
        float heightGrad = cloudHeightGradient(h, cType);
        if (heightGrad <= 0.001) return 0.0;

        // Top wind shear for natural leaning cumulus tops
        vec2 shearXZ = advXZ + vec2(h * 320.0, h * 180.0);
        vec3 baseCoord = vec3(shearXZ * 0.00024, h * 0.72);
        vec4 n = sampleCloudNoise3D(baseCoord);
        float lowFbm = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
        // Positive Worley cavity erosion carves dramatic 3D billowy cumulus puffs
        float baseShape = cloudRemap(n.r, (1.0 - lowFbm) * 0.48, 1.0) * heightGrad;
        float shaped = cloudRemap(baseShape, (1.0 - localCov) * 0.85, 1.0);
        if (shaped <= 0.001) return 0.0;

        float detailAmt = material_ShapeParams.w * detailWeight;
        if (detailAmt > 0.01) {
          vec4 dn = sampleCloudNoise3D(vec3(shearXZ * 0.00105, h * 2.6 + 0.17));
          float detailFbm = dn.g * 0.625 + dn.b * 0.25 + dn.a * 0.125;
          float detailMod = mix(detailFbm, 1.0 - detailFbm, clamp(h * 1.35, 0.0, 1.0));
          shaped = cloudRemap(shaped, detailMod * detailAmt * 0.52, 1.0);
        }
        return shaped * material_ShapeParams.y * 0.0038;
      }

      float sampleMultiScatterLUT(float cosTheta, float opticalDepth) {
        vec2 uv = vec2(
          (clamp(opticalDepth / 12.0, 0.0, 1.0) * 15.0 + 0.5) / 16.0,
          ((clamp(cosTheta, -1.0, 1.0) * 0.5 + 0.5) * 7.0 + 0.5) / 8.0
        );
        return textureLod(material_MultiScatterLUT, uv, 0.0).r * material_ScatterParams.y;
      }

      float marchLightOpticalDepth(vec3 pos, vec3 center, vec3 sunDir, float planetR, float baseAlt, float thickness) {
        float inR = planetR + baseAlt;
        float marchLen = min(thickness * 0.9, 2600.0);
        int lightSteps = int(material_ScatterParams.w + 0.5);
        float od = 0.0;
        float dist = 0.0;
        // Progressive non-uniform step weights concentrating detail near the sample point
        float totalW = 0.0;
        for (int i = 0; i < 6; i++) {
          if (i >= lightSteps) break;
          totalW += float(i + 1);
        }
        for (int i = 0; i < 6; i++) {
          if (i >= lightSteps) break;
          float seg = marchLen * float(i + 1) / max(totalW, 1.0);
          vec3 sp = pos + sunDir * (dist + seg * 0.5);
          float sh = clamp((length(sp - center) - inR) / max(thickness, 1.0), 0.0, 1.0);
          if (sh >= 1.0) break;
          od += sampleCloudDensity(sp, sh, i < 2 ? 1.0 : 0.0) * seg;
          dist += seg;
          if (od >= 12.0) break;
        }
        return min(od, 12.0);
      }

      void fragCache(Varyings v) {
        vec2 px = floor(gl_FragCoord.xy);
        float cacheSize = material_TemporalParams.x;
        float invSize = 1.0 / max(cacheSize, 1.0);
        vec2 uv = (px + 0.5) * invSize;
        vec3 ray = cloudHemiOctDecode(uv);

        float planetR = material_LayerParams.x;
        float baseAlt = material_LayerParams.y;
        float thickness = material_LayerParams.z;
        float obsAlt = material_LayerParams.w;

        // Reproject previous frame direction via representative cloud mid-layer distance
        vec2 seg = cloudLayerHit(ray, planetR, obsAlt, baseAlt, thickness);
        float midDist = mix(seg.x, seg.y, 0.35);
        vec3 prevRay = normalize(ray * midDist + vec3(-material_WindParams.z, 0.0, -material_WindParams.w));
        vec2 prevUV = clamp(cloudHemiOctEncode(prevRay), vec2(invSize * 0.5), vec2(1.0 - invSize * 0.5));
        float histValid = step(0.005, prevRay.y) * step(0.001, material_TemporalParams.w);
        vec4 prevSample = histValid > 0.5 ? textureLod(material_PrevCache, prevUV, 0.0) : vec4(0.0);

        // TBDR-friendly 2D Bayer temporal amortization: non-active pixels copy reprojected history (no discard, DontCare load!)
        float modN = material_TemporalParams.y;
        if (modN > 1.5 && histValid > 0.5) {
          float slot = modN < 2.5
            ? mod(px.x + px.y, 2.0)
            : (modN < 4.5 ? mod(px.x, 2.0) + mod(px.y, 2.0) * 2.0 : mod(px.x, 4.0) + mod(px.y, 2.0) * 4.0);
          if (abs(slot - material_TemporalParams.z) > 0.5) {
            gl_FragColor = prevSample;
            return;
          }
        }

        if (ray.y <= 0.004 || seg.y <= seg.x + 1.0 || material_ShapeParams.x <= 0.001 || material_ShapeParams.y <= 0.001) {
          gl_FragColor = vec4(0.0);
          return;
        }

        vec3 sunDir = normalize(material_SunDir.xyz);
        vec3 sunColor = material_SunColor.rgb;
        vec3 skyZenith = vec3(0.28, 0.42, 0.68);
        vec3 skyHorizon = vec3(0.55, 0.62, 0.72);
        vec3 horizonFogColor = skyHorizon;

        #ifdef CAMERA_ATMOSPHERE
          if (material_SunDir.w > 0.5) {
            float camR = max(camera_AtmosphereCameraParams.x, scene_AtmosphereRadiiParams.x + 0.001);
            vec3 cloudSampleWS = vec3(0.0, baseAlt + thickness * 0.5, 0.0);
            sunColor *= evaluateAtmosphereLightTransmittance(cloudSampleWS, sunDir);
            skyZenith = sampleAtmosphereSkyView(camera_AtmosphereSkyViewLUT, vec3(0.0, 1.0, 0.0), camR);
            skyHorizon = sampleAtmosphereSkyView(camera_AtmosphereSkyViewLUT, normalize(vec3(sunDir.x, 0.09, sunDir.z)), camR);
            horizonFogColor = sampleAtmosphereSkyView(camera_AtmosphereSkyViewLUT, ray, camR);
          }
        #endif

        float horizonFade = smoothstep(0.006, 0.11, ray.y);
        float maxDist = min(seg.y, 46000.0);
        float tStart = seg.x;
        float tEnd = max(tStart + 1.0, maxDist);
        int maxSteps = int(material_ScatterParams.z + 0.5);
        float stepLen = (tEnd - tStart) / float(maxSteps);

        // Interleaved gradient noise jitter; smoothly damped near grazing horizon on burst refreshes to prevent stipple moire
        float ign = fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))) + material_SunColor.w);
        float jitterAmp = histValid > 0.5 ? 1.0 : mix(0.0, 0.35, smoothstep(0.08, 0.35, ray.y));
        float t = tStart + stepLen * (0.5 + (ign - 0.5) * jitterAmp);

        vec3 center = vec3(0.0, -(planetR + obsAlt), 0.0);
        float inR = planetR + baseAlt;
        float cosTheta = dot(ray, sunDir);
        float phase = cloudDualPhase(cosTheta);
        float msScale = material_ScatterParams.x;
        float sunAbove = smoothstep(-0.04, 0.06, sunDir.y);
        float lowSun = 1.0 - smoothstep(0.02, 0.22, sunDir.y);
        vec3 bottomAmbient = skyZenith * 0.24 + skyHorizon * mix(0.18, 0.34, lowSun);
        vec3 topAmbient = skyZenith * 0.60 + skyHorizon * 0.28;

        vec3 luminance = vec3(0.0);
        float transmittance = 1.0;
        float weightedDist = 0.0;
        float weightSum = 0.0;

        for (int i = 0; i < 64; i++) {
          if (i >= maxSteps || t >= tEnd || transmittance < 0.015) break;
          vec3 p = ray * t;
          float h = clamp((length(p - center) - inR) / max(thickness, 1.0), 0.0, 1.0);
          // Distance-adaptive detail LOD eliminates sub-Nyquist horizon aliasing/moire
          float detailFade = 1.0 - smoothstep(9000.0, 24000.0, t);
          float d = sampleCloudDensity(p, h, detailFade);
          if (d > 1e-5) {
            float stepT = exp(-d * stepLen);
            float lightOD = marchLightOpticalDepth(p, center, sunDir, planetR, baseAlt, thickness);
            float single = exp(-lightOD) * phase;
            float multi = sampleMultiScatterLUT(cosTheta, lightOD) * msScale;
            float powder = mix(0.28, 1.0, 1.0 - exp(-lightOD * 2.4));
            vec3 direct = sunColor * sunAbove * (single * powder + multi * 0.85) * (4.0 * PI * 0.88);

            // Height-aware sky/horizon ambient bounce giving cool deep cloud bellies & warm sunlit sunset undersides
            vec3 ambient = mix(bottomAmbient, topAmbient, clamp(h * 1.15, 0.0, 1.0));
            ambient *= mix(0.34, 1.0, exp(-d * thickness * 0.16 * (1.0 - h)));

            vec3 stepLight = direct + ambient;
            float alphaStep = 1.0 - stepT;
            luminance += transmittance * stepLight * alphaStep;
            weightedDist += t * (transmittance * alphaStep);
            weightSum += transmittance * alphaStep;
            transmittance *= stepT;
          }
          t += stepLen;
        }

        float cloudAlpha = (1.0 - transmittance) * horizonFade;
        vec3 cloudColor = luminance * horizonFade;

        // Seamless atmospheric horizon blending for distant cloud decks
        if (weightSum > 1e-4) {
          float avgDist = weightedDist / weightSum;
          float aerialMix = smoothstep(14000.0, 44000.0, avgDist) * 0.72;
          cloudColor = mix(cloudColor, horizonFogColor * cloudAlpha, aerialMix);
        }

        vec4 current = vec4(max(cloudColor, vec3(0.0)), clamp(cloudAlpha, 0.0, 1.0));
        gl_FragColor = histValid > 0.5 ? mix(current, prevSample, material_TemporalParams.w) : current;
      }
    }

    // Pass 1: Background-independent Sky Composite (Depth <= 1.0, Premultiplied Alpha)
    Pass "Composite" {
      DepthState = { Enabled = true; WriteEnabled = false; CompareFunction = CompareFunction.LessEqual; }
      RasterState = { CullMode = CullMode.Off; }
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.One;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.Zero;
        DestinationAlphaBlendFactor = BlendFactor.One;
      }

      VertexShader = vertComposite;
      FragmentShader = fragComposite;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Environment/CloudShadow.glsl"

      mat4 camera_CloudInvViewProj;
      vec3 camera_Position;
      sampler2D material_CloudCache;
      vec4 material_CompositeParams; // x = invCacheSize

      struct Attributes {
        vec4 POSITION_UV;
      };

      struct Varyings {
        vec2 v_uv;
      };

      Varyings vertComposite(Attributes attr) {
        Varyings v;
        // Sit just inside Sky._epsilon (1e-6) so clouds pass depth test over SkyProcedural/Skybox while staying behind opaque geometry
        gl_Position = vec4(attr.POSITION_UV.xy, 1.0 - 2e-6, 1.0);
        v.v_uv = attr.POSITION_UV.zw;
        return v;
      }

      void fragComposite(Varyings v) {
        // Reconstruct world-space ray matching Galacean offscreen projection flip
        vec2 ndc = vec2(v.v_uv.x * 2.0 - 1.0, (v.v_uv.y * 2.0 - 1.0) * camera_ProjectionParams.x);
        vec4 farW = camera_CloudInvViewProj * vec4(ndc, 1.0, 1.0);
        vec3 ray = normalize(farW.xyz / max(abs(farW.w), 1e-5) - camera_Position);

        if (ray.y <= 0.002) {
          gl_FragColor = vec4(0.0);
          return;
        }

        float halfTexel = material_CompositeParams.x * 0.5;
        vec2 uv = clamp(cloudHemiOctEncode(ray), vec2(halfTexel), vec2(1.0 - halfTexel));
        gl_FragColor = textureLod(material_CloudCache, uv, 0.0);
      }
    }
  }
}
