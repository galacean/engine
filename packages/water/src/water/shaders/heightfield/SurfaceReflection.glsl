        mediump vec3 rawAnalyticReflectionSample = vec3(0.0);
        mediump vec3 rawEnvironmentReflectionSample = vec3(0.0);
        mediump float rawEnvironmentReflectionValidity = 0.0;
        mediump vec3 rawSsrReflectionPremultipliedSample = vec3(0.0);
        mediump float rawSsrReflectionValidity = 0.0;
        {
          bool sampleEnvironmentReflection = true;
          #ifdef CAMERA_ENABLE_SSR
          if (material_ReflectionSource > 2.5) {
            mediump vec4 ssrRaw = sampleScreenSpaceReflectionRawWithDepth(
              input.clipPosition,
              surfaceNormalWS,
              rainRippleSurfaceRoughness,
              input.surfaceEyeDepth,
              ssrDepthSlope
            );
            mediump float connectionSsrValidity = clamp(connectionFacts.y, 0.0, 1.0);
            rawSsrReflectionValidity = connectionSsrValidity * ssrRaw.a;
            rawSsrReflectionPremultipliedSample = ssrRaw.rgb * connectionSsrValidity;
            mediump float ssrCompositeScale = clamp(material_WaterScreenSpaceReflectionCompositeIntensity, 0.0, 1.0);
            sampleEnvironmentReflection = rawSsrReflectionValidity * ssrCompositeScale < 0.9999;
          }
          #endif
          if (sampleEnvironmentReflection) {
            mediump vec3 probeDirection = safeNormalize3(
              reflect(-viewDirection, surfaceNormalWS),
              baseNormalWS
            );
            rawAnalyticReflectionSample = waterSurfaceResolveAnalyticReflectionFallbackV2(
              surfaceNormalWS.y,
              effectiveSurfaceRoughness,
              scene_EnvMapLight.specularIntensity
            );
            vec3 envSample = vec3(0.0);
            float envValidity = 0.0;
            waterSurfaceSampleRawEnvironmentReflectionV2(
              probeDirection,
              input.worldPosition,
              effectiveSurfaceRoughness,
              envSample,
              envValidity
            );
            rawEnvironmentReflectionSample = envSample;
            rawEnvironmentReflectionValidity = envValidity;
          }
        }
        mediump float reflectionIntensity = max(material_ReflectionIntensity, 0.0);
