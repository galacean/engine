        float resolvedFoamWeight = clamp(contactFoamMask, 0.0, 1.0);
#if defined(MATERIAL_WATER_REFRACTION) && {{REFRACTION_FEATURE_ENABLED}} == 1
        float displacedValidity = clamp(refractionSampleValidity, 0.0, 1.0);
        vec3 resolvedRefractionSceneColor = mix(centeredOpaqueColor, displacedOpaqueColor, displacedValidity);
#else
        float displacedValidity = 0.0;
        vec3 resolvedRefractionSceneColor = centeredOpaqueColor;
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
        closureInput.surfaceColor = {{VALUE_003_SURFACECOLOR}};
#endif
        closureInput.depthColor = appearanceDepthTintColor;
        closureInput.depthFactor = appearanceDepthTintFactor
          * {{VALUE_004_WATER_SURFACE_APPEARANCE_V2_SHADER_PROPERTY_DEPTHRES}};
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
            * clamp(refractionShoreWeight, 0.0, 1.0)
            * clamp(coverage, 0.0, 1.0)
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
        closureInput.transmissionFresnelWeight = {{VALUE_006_LITSCENECOLORCLOSURE_1_0_0_0}};
        closureInput.reflectionIntensity = reflectionIntensity;
        closureInput.directSpecularRadiance = directSpecularRadiance;
        closureInput.boundaryColor = appearanceBoundaryColor;
        closureInput.foamColor = appearanceBoundaryColor / max(contactFoamMask, 0.0001);
        closureInput.foamWeight = resolvedFoamWeight;
        closureInput.baseAlpha = material_Alpha;
        closureInput.clarity = clarity;
        {{VALUE_007_CREATEWATERSURFACEAPPEARANCEV2ALPHAINPUTASSIGNMENTS_}}
        closureInput.coverage = coverage;
        #if {{USE_OPAQUE_TEXTURE}} && {{IS_PRECOMPOSED_REPLACE}} == 1
        if (
          !centeredOpaqueSampled &&
          !(closureInput.coastalAlphaWeight >= 0.9999 &&
            closureInput.coastalAlpha >= 0.9999 &&
            closureInput.coverage >= 0.9999)
        ) {
          centeredOpaqueColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
          centeredOpaqueSampled = true;
        }
        #endif
#if {{IS_PRECOMPOSED_REPLACE}} == 1 && {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
        closureInput.compositionSceneColor = centeredOpaqueColor;
#endif
        #ifdef MATERIAL_WATER_CONNECTIONS
        // Both sides approach clear, flat water before their authored optical response resumes.
        float connectionWeight = connectionFacts.x;
        closureInput.depthFactor *= connectionWeight;
        closureInput.opticalDepth *= connectionWeight;
        closureInput.directSpecularRadiance *= connectionWeight;
        closureInput.perceptualRoughness = mix(0.1, closureInput.perceptualRoughness, connectionWeight);
#endif
        {{VALUE_009_CREATEWATERSURFACEV2EVALUATIONSTATEMENT_RESOLVEDWATE}}
