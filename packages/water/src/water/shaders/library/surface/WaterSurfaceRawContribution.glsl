#ifndef WATER_SURFACE_RAW_CONTRIBUTION_INCLUDED
#define WATER_SURFACE_RAW_CONTRIBUTION_INCLUDED

void waterSurfaceSampleRawEnvironmentReflectionV2(
  vec3 directionWS,
  vec3 positionWS,
  float perceptualRoughness,
  out vec3 radiance,
  out float validity
) {
  radiance = vec3(0.0);
  validity = 0.0;
  #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
    radiance = sampleWaterDistantEnvironmentReflection(
      directionWS,
      positionWS,
      perceptualRoughness
    );
    validity = 1.0;
  #endif
  #ifdef MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION
    if (material_LocalEnvironmentReflectionAvailable > 0.5) {
      float localWeight = waterLocalEnvironmentWeight(positionWS);
      if (localWeight > 0.0) {
        vec3 localRadiance = sampleWaterLocalEnvironmentReflection(
          directionWS,
          positionWS,
          perceptualRoughness
        );
        #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
          radiance = mix(radiance, localRadiance, localWeight);
        #else
          radiance = localRadiance;
          validity = localWeight;
        #endif
      }
    }
  #endif
}

vec3 waterSurfaceResolveAnalyticReflectionFallbackV2(
  float normalY,
  float perceptualRoughness,
  float environmentIntensity
) {
  return mix(
    vec3(0.075, 0.16, 0.21),
    vec3(0.32, 0.48, 0.57),
    mix(
      clamp(normalY * 0.5 + 0.5, 0.0, 1.0),
      0.5,
      clamp(perceptualRoughness, 0.0, 1.0)
    )
  ) * max(environmentIntensity, 0.0);
}

#if {{INCLUDE_RAW_CONTRIBUTION_HELPERS}} == 1
#if {{SURFACE_FOAM_FACTS}} == 1
float waterSurfaceResolveRawFoamWeightV2(
  float proceduralSignal,
  float localSignal,
  float contactSignal,
  float foamIntensity
) {
  float foamSignal = clamp(
    max(
      max(proceduralSignal, 0.0) * max(foamIntensity, 0.0),
      max(localSignal, 0.0)
    ),
    0.0,
    1.0
  );
  return max(
    smoothstep(0.02, 0.78, foamSignal),
    clamp(contactSignal, 0.0, 1.0)
  );
}
#endif

vec3 waterSurfaceResolveReflectionRadianceV2(
  vec3 analyticSample,
  vec3 environmentSample,
  float environmentValidity
#if {{SUPPORTS_SSR}} == 1
  ,
  vec3 ssrPremultipliedSample,
  float ssrValidity,
  float reflectionSource,
  float ssrCompositeIntensity
#endif
) {
  vec3 environment = mix(
    analyticSample,
    environmentSample,
    clamp(environmentValidity, 0.0, 1.0)
  );
  #if {{SUPPORTS_SSR}} == 1
    #ifdef CAMERA_ENABLE_SSR
      if (reflectionSource > 2.5) {
        float ssrScale = clamp(ssrCompositeIntensity, 0.0, 1.0);
        float ssrBlend = clamp(ssrValidity * ssrScale, 0.0, 1.0);
        return environment * (1.0 - ssrBlend) + ssrPremultipliedSample * ssrScale;
      }
    #endif
    return reflectionSource > 0.5 ? environment : analyticSample;
  #else
    return environment;
  #endif
}
#endif

#endif
