#if {{PRIMARY_COLOR_CLOSURE_IS_LIT_SCENE}}
        float refractionEffectiveDepthTint = appearanceDepthTintFactor * material_AppearanceV2DepthResponseEnabled;
#ifdef MATERIAL_WATER_CONNECTIONS
        refractionEffectiveDepthTint *= connectionFacts.x;
#endif
#if {{IS_PRECOMPOSED_REPLACE}}
        bool skipOpaqueColorForFullTint = refractionEffectiveDepthTint >= 0.9999
          && material_AppearanceV2BoundaryAlphaEnabled >= 0.9999
          && appearanceCoastalAlpha >= 0.9999
          && coverage >= 0.9999;
#else
        bool skipOpaqueColorForFullTint = refractionEffectiveDepthTint >= 0.9999;
#endif
#else
        bool skipOpaqueColorForFullTint = false;
#endif
#if defined(MATERIAL_WATER_REFRACTION) && {{REFRACTION_FEATURE_ENABLED}} == 1
#if {{REFRACTION_NORMAL_SOURCE}} == 2
        vec2 refractionNormalDelta = appearanceLayerNormal0.xy;
#elif {{REFRACTION_NORMAL_SOURCE}} == 1
        vec2 refractionNormalDelta = appearanceNormalTS.xy;
#else
        vec3 baseNormalVS = normalize(mat3(camera_ViewMat) * baseNormalWS);
        vec3 surfaceNormalVS = normalize(mat3(camera_ViewMat) * surfaceNormalWS);
        vec2 refractionNormalDelta = surfaceNormalVS.xy - baseNormalVS.xy;
#endif
        refractionDepthWeight = smoothstep(
          {{REFRACTION_DEPTH_START}},
          {{REFRACTION_DEPTH_END}},
          opticalDepth
        );
#if {{REFRACTION_VALIDATION_MODE}} == 1
        refractionShoreWeight = 1.0;
#else
        float fragmentShoreDamping = smoothstep(
          0.0,
          max(material_ShoreDampingWidth, 0.0001),
          signedDistance
        );
        refractionShoreWeight = smoothstep(0.12, 0.72, fragmentShoreDamping);
#endif
        // Smoothly taper refraction UV displacement at far distance, extreme grazing angles, and deep high-tint water
        // so pixels beyond the visible refraction zone skip the shifted depth fetch and secondary opaque fetch.
#ifdef CAMERA_ORTHOGRAPHIC
        float refractionDistanceFade = 1.0;
#else
        float refractionDistanceFade = 1.0 - smoothstep(32.0, 64.0, cameraDistance);
#endif
        float refractionGrazingFade = smoothstep(0.05, 0.20, normalDotView);
#if {{PRIMARY_COLOR_CLOSURE_IS_LIT_SCENE}}
        float refractionDepthTintFade = 1.0 - smoothstep(0.75, 0.92, refractionEffectiveDepthTint);
#else
        float refractionDepthTintFade = 1.0;
#endif
        float refractionLodWeight = refractionDistanceFade * refractionGrazingFade * refractionDepthTintFade;
        vec2 displacedScreenUv = screenUv
          + refractionNormalDelta
            * {{REFRACTION_UV_SCALE_PROPERTY}}
            * refractionLodWeight;
        float refractionScreenInterior = step(0.002, displacedScreenUv.x)
          * step(displacedScreenUv.x, 0.998)
          * step(0.002, displacedScreenUv.y)
          * step(displacedScreenUv.y, 0.998);
        vec2 refractedScreenUv = clamp(displacedScreenUv, vec2(0.002), vec2(0.998));
#if {{REFRACTION_VALIDATION_MODE}} > 0
        vec2 refractionDepthDeltaUv = refractedScreenUv - screenUv;
        float refractedSceneDepthBufferSample = (refractionScreenInterior > 0.5 && dot(refractionDepthDeltaUv, refractionDepthDeltaUv) > 1e-10)
          ? texture2D(
              camera_DepthTexture,
              refractedScreenUv
            ).r
          : sceneDepthBufferSample;
        float refractedSceneEyeDepthSample = remapDepthBufferEyeDepth(
          refractedSceneDepthBufferSample
        );
        bool refractedSceneDepthFinite = refractedSceneEyeDepthSample >= 0.0
          && refractedSceneEyeDepthSample <= 1000000.0;
        float refractedSceneDepthAvailable = refractedSceneDepthFinite
          && refractedSceneDepthBufferSample < 1.0
            ? 1.0
            : 0.0;
        float refractedSceneEyeDepth = refractedSceneDepthAvailable > 0.5
          ? refractedSceneEyeDepthSample
          : input.surfaceEyeDepth;
        float refractedOpticalDepth = max(refractedSceneEyeDepth - input.surfaceEyeDepth, 0.0);
#endif
#if {{REFRACTION_VALIDATION_MODE}} == 0
        refractionDepthContinuity = 1.0;
        refractionSampleValidity = refractionScreenInterior
          * coverage
          * refractionShoreWeight
          * step(0.001, authoredDepth);
#elif {{REFRACTION_VALIDATION_MODE}} == 1
        refractionDepthContinuity = 1.0;
        // Source-faithful shifted-depth validation: the displaced sample is
        // accepted only while its geometry remains behind the water surface.
        float refractedGeometryBehindSurface = step(
          0.000001,
          refractedSceneEyeDepth - input.surfaceEyeDepth
        ) * refractedSceneDepthAvailable;
#if {{USE_LOCAL_BATHYMETRY}}
        float localRefractedGeometryBehindSurface = coverage * step(0.000001, authoredDepth);
#else
        float localRefractedGeometryBehindSurface = 0.0;
#endif
        refractionSampleValidity = refractionScreenInterior * max(
          refractedGeometryBehindSurface,
          (1.0 - refractedSceneDepthAvailable) * localRefractedGeometryBehindSurface
        );
#else
        float refractionDepthTolerance = max(
          {{REFRACTION_DEPTH_TOLERANCE_MINIMUM}},
          opticalDepth * {{REFRACTION_DEPTH_TOLERANCE_SCALE}}
        );
        float sampledRefractionDepthContinuity = 1.0 - smoothstep(
          refractionDepthTolerance,
          refractionDepthTolerance * 3.0 + 0.2,
          abs(refractedSceneEyeDepth - sceneEyeDepth)
        );
        refractionDepthContinuity = mix(
          1.0,
          sampledRefractionDepthContinuity,
          refractedSceneDepthAvailable
        );
        float refractedGeometryBehindSurface = smoothstep(0.03, 0.22, refractedOpticalDepth)
          * refractedSceneDepthAvailable;
#if {{USE_LOCAL_BATHYMETRY}}
        float localRefractedGeometryBehindSurface = step(0.000001, authoredDepth);
#else
        float localRefractedGeometryBehindSurface = 0.0;
#endif
        float resolvedRefractedGeometryBehindSurface = max(
          refractedGeometryBehindSurface,
          (1.0 - refractedSceneDepthAvailable) * localRefractedGeometryBehindSurface
        );
        refractionSampleValidity = waterSurfaceAppearanceV2RefractionValidity(
          refractionScreenInterior,
          coverage,
          refractionShoreWeight,
          centeredDepthBehind,
          resolvedRefractedGeometryBehindSurface,
          refractionDepthContinuity
        );
#endif
        refractionUvDelta = refractedScreenUv - screenUv;
        float refractionUvDeltaSq = dot(refractionUvDelta, refractionUvDelta);
        if (skipOpaqueColorForFullTint) {
          centeredOpaqueSampled = true;
        } else if (refractionSampleValidity > 0.9999) {
          displacedOpaqueColor = texture2D(camera_OpaqueTexture, refractedScreenUv).rgb;
          centeredOpaqueColor = displacedOpaqueColor;
          // Reuse displacedOpaqueColor as centeredOpaqueColor when the offset is sub-texel (~<= 1px at 1080p)
          // to avoid a second camera_OpaqueTexture fetch along shallow shorelines.
          if (refractionUvDeltaSq <= 1e-6) {
            centeredOpaqueSampled = true;
          }
        } else {
          centeredOpaqueColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
          centeredOpaqueSampled = true;
          displacedOpaqueColor = refractionSampleValidity > 0.001 && refractionUvDeltaSq > 1e-10
            ? texture2D(camera_OpaqueTexture, refractedScreenUv).rgb
            : centeredOpaqueColor;
        }
#else
        if (skipOpaqueColorForFullTint) {
          centeredOpaqueSampled = true;
        } else {
          centeredOpaqueColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
          centeredOpaqueSampled = true;
          displacedOpaqueColor = centeredOpaqueColor;
        }
#endif
