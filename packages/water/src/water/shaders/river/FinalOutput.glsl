{
        vec3 safeSunlightColor = max(sunlightColor, vec3(0.0));
        float safeNormalDotLight = clamp(normalDotLight, 0.0, 1.0);
        vec3 waterDiffuseLighting = max(
          max(waterSurfaceAmbientDiffuseRadiance(input.macroNormalWS), vec3(0.0))
            + safeSunlightColor * safeNormalDotLight,
          vec3(0.0)
        );
        float specGate = clamp(material_AppearanceDirectSpecularEnabled, 0.0, 1.0);
        float resolvedDirectSpecular = 0.0;
        if (specGate > 0.0) {
          #if {{DIRECT_SPECULAR_MODE}} == 1
            resolvedDirectSpecular = waterSurfaceLitDirectSpecular(
              fresnelF0,
              effectiveSurfaceRoughness,
              safeNormalDotLight,
              normalDotHalf,
              lightDotHalf
            ) * specGate;
          #else
            resolvedDirectSpecular = waterSurfaceDirectSpecular(
              fresnelF0,
              effectiveSurfaceRoughness,
              normalDotView,
              safeNormalDotLight,
              normalDotHalf,
              lightDotHalf
            ) * specGate;
          #endif
        }
        vec3 directSpecularRadiance = safeSunlightColor * resolvedDirectSpecular;
{{VALUE_004_CREATEWATERSURFACEAPPEARANCEV2DEPTHRESPONSESTATEMENT}}
        float proceduralFoamSignal = max(
          max(shoreFoam, crestFoam * 0.68 + currentFoam * 0.32),
          max(max(localConfluenceFoam, localWakeFoam), obstacleEdgeFoam)
        );
        float resolvedFoamWeight = clamp(
          waterSurfaceResolveRawFoamWeightV2(
            proceduralFoamSignal,
            0.0,
            contactFoamMask,
            material_FoamIntensity
          ),
          0.0,
          1.0
        );
#if defined(MATERIAL_WATER_REFRACTION) && {{REFRACTION_FEATURE_ENABLED}} == 1
        float displacedValidity = clamp(refractionSampleWeight, 0.0, 1.0);
        vec3 resolvedRefractionSceneColor = mix(centeredSceneColor, displacedSceneColor, displacedValidity);
#else
        float displacedValidity = 0.0;
        vec3 resolvedRefractionSceneColor = centeredSceneColor;
#endif
        vec3 resolvedReflectionRadiance = waterSurfaceResolveReflectionRadianceV2(
          rawAnalyticReflectionSample,
          rawEnvironmentReflectionSample,
          rawEnvironmentReflectionValidity,
          rawSsrReflectionPremultipliedSample,
          rawSsrReflectionValidity,
          material_ReflectionSource,
          material_WaterScreenSpaceReflectionCompositeIntensity
        );
        WaterSurfaceFinalClosureV2Input closureInput;
        closureInput.primarySceneColor = resolvedRefractionSceneColor;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 2 && {{PRIMARY_COLOR_CLOSURE_MODEL}} != 4
        closureInput.surfaceColor = {{VALUE_007_SURFACECOLOR}};
#endif
        closureInput.depthColor = appearanceDepthTintColor;
        closureInput.depthFactor = appearanceDepthTintFactor;
        closureInput.diffuseLighting = waterDiffuseLighting;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0
        closureInput.absorptionCoefficient = material_AbsorptionCoefficient;
        closureInput.scatteringColor = material_ScatteringColor;
        closureInput.scatteringCoefficient = material_ScatteringCoefficient;
#endif
        closureInput.opticalDepth = opticalDepth;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == 1
        closureInput.refractionColor = resolvedRefractionSceneColor;
        closureInput.refractionWeight = clamp(
          displacedValidity
            * clamp(refractionDepthWeight, 0.0, 1.0)
            * clamp(shoreDamping, 0.0, 1.0)
            * clamp(shoreDamping, 0.0, 1.0)
            * clamp(clarity, 0.0, 1.0)
            * (1.0 - resolvedFoamWeight * 0.94)
            * (1.0 - clamp(appearanceBoundaryRefractionSuppression, 0.0, 1.0)),
          0.0,
          1.0
        );
#endif
        closureInput.reflectionRadiance = resolvedReflectionRadiance;
        closureInput.fresnelF0 = fresnelF0;
        closureInput.perceptualRoughness = effectiveSurfaceRoughness;
        closureInput.normalDotView = normalDotView;
        closureInput.transmissionFresnelWeight = {{VALUE_010_LITSCENECOLORCLOSURE_1_0_0_0}};
        closureInput.reflectionIntensity = reflectionIntensity;
        closureInput.directSpecularRadiance = directSpecularRadiance;
        closureInput.boundaryColor = appearanceBoundaryColor;
        closureInput.foamColor = material_FoamColor.rgb;
        closureInput.foamWeight = resolvedFoamWeight;
        closureInput.baseAlpha = 1.0;
        closureInput.clarity = clarity;
        {{VALUE_011_CREATEWATERSURFACEAPPEARANCEV2ALPHAINPUTASSIGNMENTS_}}
        closureInput.coverage = shoreDamping;
#if {{IS_PRECOMPOSED_REPLACE}} == 1 && {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
        closureInput.compositionSceneColor = centeredSceneColor;
#endif
        #ifdef MATERIAL_WATER_CONNECTIONS
        // Both sides approach clear, flat water before their authored optical response resumes.
        float connectionWeight = connectionFacts.x;
        closureInput.depthFactor *= connectionWeight;
        closureInput.opticalDepth *= connectionWeight;
        closureInput.directSpecularRadiance *= connectionWeight;
        closureInput.perceptualRoughness = mix(0.1, closureInput.perceptualRoughness, connectionWeight);
#endif
        {{VALUE_013_CREATEWATERSURFACEV2EVALUATIONSTATEMENT_RESOLVEDWATE}}

        {{VALUE_015_CREATEWATERSURFACEV2RESOLVEDOUTPUTSTATEMENT_RESOLVED}}
        }
