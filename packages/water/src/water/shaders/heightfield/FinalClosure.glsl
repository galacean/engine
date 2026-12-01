        mediump vec4 resolvedWaterClosure;
        {
        mediump float resolvedFoamWeight = clamp(contactFoamMask, 0.0, 1.0);
#if defined(MATERIAL_WATER_REFRACTION) && {{REFRACTION_FEATURE_ENABLED}} == 1
        mediump float displacedValidity = clamp(refractionSampleValidity, 0.0, 1.0);
        mediump vec3 resolvedRefractionSceneColor = mix(centeredOpaqueColor, displacedOpaqueColor, displacedValidity);
#else
        mediump float displacedValidity = 0.0;
        mediump vec3 resolvedRefractionSceneColor = centeredOpaqueColor;
#endif
        mediump vec3 resolvedReflectionRadiance = waterSurfaceResolveReflectionRadianceV2(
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
#ifdef MATERIAL_WATER_DISABLE_DEPTH_RESPONSE
        closureInput.depthFactor = 0.0;
#else
        closureInput.depthFactor = appearanceDepthTintFactor;
#endif
        closureInput.diffuseLighting = waterDiffuseLighting;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0
        closureInput.absorptionCoefficient = material_AbsorptionCoefficient;
        closureInput.scatteringColor = material_ScatteringColor;
        closureInput.scatteringCoefficient = material_ScatteringCoefficient;
#endif
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 0
        closureInput.opticalDepth = opticalDepth;
#else
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        closureInput.opticalDepth = opticalDepth;
#endif
#endif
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
#if {{LIT_SCENE_COLOR_CLOSURE}} == 1
        closureInput.foamColor = vec3(0.0);
#else
        closureInput.foamColor = appearanceBoundaryColor / max(contactFoamMask, 0.0001);
#endif
        closureInput.foamWeight = resolvedFoamWeight;
#if {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 0
        closureInput.baseAlpha = material_Alpha;
        closureInput.clarity = clarity;
        {{VALUE_007_CREATEWATERSURFACEAPPEARANCEV2ALPHAINPUTASSIGNMENTS_}}
#else
        closureInput.coastalAlpha = appearanceCoastalAlpha;
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        closureInput.baseAlpha = material_Alpha;
        closureInput.clarity = clarity;
        closureInput.coastalAlphaWeight = 0.0;
#endif
#endif
        closureInput.coverage = coverage;
        #if {{USE_OPAQUE_TEXTURE}}
#if {{IS_PRECOMPOSED_REPLACE}} == 1
#ifndef MATERIAL_WATER_ALPHA_BLEND
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        bool skipCenteredOpaque = false;
#else
        bool skipCenteredOpaque = closureInput.coastalAlpha >= 0.9999 && closureInput.coverage >= 0.9999;
#endif
        if (!centeredOpaqueSampled && !skipCenteredOpaque) {
          centeredOpaqueColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
          centeredOpaqueSampled = true;
        }
#endif
#else
#ifdef MATERIAL_WATER_PRECOMPOSED_REPLACE
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        bool skipCenteredOpaque = false;
#else
        bool skipCenteredOpaque = closureInput.coastalAlpha >= 0.9999 && closureInput.coverage >= 0.9999;
#endif
        if (!centeredOpaqueSampled && !skipCenteredOpaque) {
          centeredOpaqueColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
          centeredOpaqueSampled = true;
        }
#endif
#endif
        #endif
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
#if {{IS_PRECOMPOSED_REPLACE}} == 1
#ifndef MATERIAL_WATER_ALPHA_BLEND
        closureInput.compositionSceneColor = centeredOpaqueColor;
#endif
#else
#ifdef MATERIAL_WATER_PRECOMPOSED_REPLACE
        closureInput.compositionSceneColor = centeredOpaqueColor;
#endif
#endif
#endif
        #ifdef MATERIAL_WATER_CONNECTIONS
        // Both sides approach clear, flat water before their authored optical response resumes.
        mediump float connectionWeight = connectionFacts.x;
        closureInput.depthFactor *= connectionWeight;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 0
        closureInput.opticalDepth *= connectionWeight;
#else
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        closureInput.opticalDepth *= connectionWeight;
#endif
#endif
        closureInput.directSpecularRadiance *= connectionWeight;
        closureInput.perceptualRoughness = mix(0.1, closureInput.perceptualRoughness, connectionWeight);
#endif
        {{VALUE_009_CREATEWATERSURFACEV2EVALUATIONSTATEMENT_RESOLVEDWATE}}
        }
