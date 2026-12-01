#ifndef WATER_SURFACE_CLOSURE_INCLUDED
#define WATER_SURFACE_CLOSURE_INCLUDED

#if {{DIRECTIONAL_HIGHLIGHT_ENABLED}} == 1
vec3 waterSurfaceAmplifyMacroNormalSlopes(vec3 macroNormalWS, float strength) {
  vec3 amplified = vec3(
    macroNormalWS.x * max(strength, 0.0),
    macroNormalWS.y,
    macroNormalWS.z * max(strength, 0.0)
  );
  float lengthSquared = dot(amplified, amplified);
  return lengthSquared > 0.00000001
    ? amplified * inversesqrt(lengthSquared)
    : vec3(0.0, 1.0, 0.0);
}

// Vendor-neutral port of the bounded perturbed Blinn-Phong directional highlight.
vec3 waterSurfaceDirectionalHighlightV2(
  vec3 lightRadiance,
  vec3 lightDirectionWS,
  vec3 viewDirectionWS,
  vec3 geometryNormalWS,
  vec3 detailNormalWS,
  float distortion,
  float exponent,
  float strength,
  float sharp
) {
  float safeDistortion = clamp(distortion, 0.0, 2.0);
  vec3 perturbedNormal = normalize(mix(geometryNormalWS, detailNormalWS, safeDistortion));
  vec3 halfVector = normalize(lightDirectionWS + viewDirectionWS + perturbedNormal * safeDistortion);
  float specular = pow(
    clamp(dot(geometryNormalWS, halfVector), 0.0, 1.0),
    max(exponent, 1.0)
  );
  float sharpWeight = step(0.5, sharp);
  specular = mix(specular, step(0.2, specular), sharpWeight);
  float viewFactor = smoothstep(
    0.0,
    0.15,
    clamp(dot(geometryNormalWS, lightDirectionWS), 0.0, 1.0)
  );
  return max(lightRadiance, vec3(0.0))
    * specular
    * max(strength, 0.0)
    * mix(1.0, 0.5, sharpWeight)
  * viewFactor;
}
#endif

#if {{INCLUDE_FINAL_CLOSURE}} == 1
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
vec3 waterSurfaceOpticalTransmittance(vec3 absorptionCoefficient, float opticalDepth) {
  return exp(-max(absorptionCoefficient, vec3(0.0)) * max(opticalDepth, 0.0));
}

vec3 waterSurfaceOpticalScattering(
  vec3 scatteringColor,
  float scatteringCoefficient,
  float opticalDepth
) {
  float weight = 1.0 - exp(-max(scatteringCoefficient, 0.0) * max(opticalDepth, 0.0));
  return max(scatteringColor, vec3(0.0)) * weight;
}

vec3 waterSurfaceApplyOpticalVolume(
  vec3 surfaceColor,
  vec3 absorptionCoefficient,
  vec3 scatteringColor,
  float scatteringCoefficient,
  float opticalDepth
) {
  return surfaceColor * waterSurfaceOpticalTransmittance(absorptionCoefficient, opticalDepth)
    + waterSurfaceOpticalScattering(scatteringColor, scatteringCoefficient, opticalDepth);
}
#endif

#if {{COASTAL_ALPHA_FULL_OVERRIDE}} == 0
#if {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 1
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
mediump float waterSurfaceResolveAlphaV2(
  mediump float baseAlpha,
  mediump float clarity,
  highp float opticalDepth,
  mediump float fresnel,
  mediump float foamWeight,
  mediump float coastalAlpha,
  mediump float coastalAlphaWeight
) {
  mediump float absorptionAlpha = 1.0 - exp(-mix(0.48, 0.13, clamp(clarity, 0.0, 1.0)) * max(opticalDepth, 0.0));
  mediump float alpha = baseAlpha * mix(0.18, 0.94, absorptionAlpha);
  alpha += clamp(fresnel, 0.0, 1.0) * (1.0 - alpha) * 0.48;
  alpha += clamp(foamWeight, 0.0, 1.0) * 0.3;
  alpha = mix(alpha, coastalAlpha, clamp(coastalAlphaWeight, 0.0, 1.0));
  return clamp(alpha, 0.0, 1.0);
}
#endif
#else
mediump float waterSurfaceResolveAlphaV2(
  mediump float baseAlpha,
  mediump float clarity,
  highp float opticalDepth,
  mediump float fresnel,
  mediump float foamWeight,
  mediump float coastalAlpha,
  mediump float coastalAlphaWeight
) {
  mediump float absorptionAlpha = 1.0 - exp(-mix(0.48, 0.13, clamp(clarity, 0.0, 1.0)) * max(opticalDepth, 0.0));
  mediump float alpha = baseAlpha * mix(0.18, 0.94, absorptionAlpha);
  alpha += clamp(fresnel, 0.0, 1.0) * (1.0 - alpha) * 0.48;
  alpha += clamp(foamWeight, 0.0, 1.0) * 0.3;
  alpha = mix(alpha, coastalAlpha, clamp(coastalAlphaWeight, 0.0, 1.0));
  return clamp(alpha, 0.0, 1.0);
}
#endif
#endif

struct WaterSurfaceFinalClosureV2Input {
#if {{ADDITIONAL_TRANSMISSION_ENABLED}} == 1
  mediump vec3 additionalTransmissionRadiance;
#endif
  mediump vec3 primarySceneColor;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 2 && {{PRIMARY_COLOR_CLOSURE_MODEL}} != 4
  mediump vec3 surfaceColor;
#endif
  mediump vec3 depthColor;
  mediump float depthFactor;
  mediump vec3 diffuseLighting;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
  mediump float primaryColorClosureModel;
#endif
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
  mediump vec3 absorptionCoefficient;
  mediump vec3 scatteringColor;
  mediump float scatteringCoefficient;
#endif
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1 || ({{COASTAL_ALPHA_FULL_OVERRIDE}} == 0 && {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 0)
  highp float opticalDepth;
#elif {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 1
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
  highp float opticalDepth;
#endif
#endif
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == 1 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
  mediump vec3 refractionColor;
  mediump float refractionWeight;
#endif
  mediump vec3 reflectionRadiance;
  mediump float fresnelF0;
  mediump float perceptualRoughness;
  mediump float normalDotView;
  mediump float transmissionFresnelWeight;
  mediump float reflectionIntensity;
  mediump vec3 directSpecularRadiance;
  mediump vec3 boundaryColor;
  mediump vec3 foamColor;
  mediump float foamWeight;
#if {{COASTAL_ALPHA_FULL_OVERRIDE}} == 0 && {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 0
  mediump float baseAlpha;
  mediump float clarity;
  mediump float coastalAlphaWeight;
#elif {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 1
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
  mediump float baseAlpha;
  mediump float clarity;
  mediump float coastalAlphaWeight;
#endif
#endif
  mediump float coastalAlpha;
  mediump float coverage;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
#if {{HAS_PRECOMPOSED_REPLACE}} == 1
#ifndef MATERIAL_WATER_ALPHA_BLEND
  mediump vec3 compositionSceneColor;
#endif
#elif {{HAS_PRECOMPOSED_REPLACE}} == 0
#ifdef MATERIAL_WATER_PRECOMPOSED_REPLACE
  mediump vec3 compositionSceneColor;
#endif
#else
  mediump vec3 compositionSceneColor;
#endif
#endif
#if {{HAS_PRECOMPOSED_REPLACE}} == -1
  mediump float precomposedReplace;
#endif
};

mediump vec4 waterSurfaceEvaluateFinalClosureV2(
  WaterSurfaceFinalClosureV2Input closure,
  mediump float foamColorWeight,
  mediump float depthOpacity
) {
  mediump float safeDepthFactor = clamp(closure.depthFactor, 0.0, 1.0);
  mediump vec3 safeDiffuseLighting = max(closure.diffuseLighting, vec3(0.0));
  #if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 2
    mediump vec3 color = mix(
      clamp(closure.primarySceneColor, vec3(0.0), vec3(1.0)),
      closure.depthColor * safeDiffuseLighting,
      safeDepthFactor
    );
  #elif {{PRIMARY_COLOR_CLOSURE_MODEL}} == 3
    vec3 color = mix(
      closure.surfaceColor,
      closure.depthColor,
      safeDepthFactor
    ) * safeDiffuseLighting;
  #elif {{PRIMARY_COLOR_CLOSURE_MODEL}} == 4
    vec3 color = mix(
      closure.primarySceneColor,
      closure.depthColor,
      safeDepthFactor
    ) * safeDiffuseLighting;
  #elif {{PRIMARY_COLOR_CLOSURE_MODEL}} == 1
    vec3 baseColor = mix(
      closure.surfaceColor,
      closure.depthColor * safeDiffuseLighting,
      safeDepthFactor
    );
    float refractionMix = clamp(closure.refractionWeight, 0.0, 1.0);
    vec3 color = refractionMix > 0.0 ? mix(baseColor, closure.refractionColor, refractionMix) : baseColor;
  #elif {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0
    vec3 baseColor = waterSurfaceApplyOpticalVolume(
      closure.surfaceColor,
      closure.absorptionCoefficient,
      closure.scatteringColor,
      closure.scatteringCoefficient,
      closure.opticalDepth
    );
    float refractionMix = clamp(closure.refractionWeight, 0.0, 1.0);
    vec3 color = baseColor;
    if (refractionMix > 0.0) {
      vec3 resolvedRefractionColor = waterSurfaceApplyOpticalVolume(
        closure.refractionColor,
        closure.absorptionCoefficient,
        closure.scatteringColor,
        closure.scatteringCoefficient,
        closure.opticalDepth
      );
      color = mix(baseColor, resolvedRefractionColor, refractionMix);
    }
  #else
    vec3 primaryColor;
    if (closure.primaryColorClosureModel > 3.5) {
      primaryColor = mix(closure.primarySceneColor, closure.depthColor, safeDepthFactor) * safeDiffuseLighting;
    } else {
      vec3 stylized = mix(closure.surfaceColor, closure.depthColor * safeDiffuseLighting, safeDepthFactor);
      vec3 litScene = mix(clamp(closure.primarySceneColor, vec3(0.0), vec3(1.0)), closure.depthColor * safeDiffuseLighting, safeDepthFactor);
      #if {{SCENE_COLOR_COMPOSITE_DEPTH_RAMP_ENABLED}} == 1
        vec3 sceneCompositeWater = mix(closure.surfaceColor, closure.depthColor, safeDepthFactor) * safeDiffuseLighting;
        primaryColor = closure.primaryColorClosureModel > 2.5
          ? sceneCompositeWater
          : (closure.primaryColorClosureModel > 1.5
            ? litScene
            : (closure.primaryColorClosureModel > 0.5 ? stylized : closure.surfaceColor));
      #else
        primaryColor = closure.primaryColorClosureModel > 1.5
          ? litScene
          : (closure.primaryColorClosureModel > 0.5 ? stylized : closure.surfaceColor);
      #endif
    }
    vec3 baseColor = primaryColor;
    float refractionMix = 0.0;
    vec3 resolvedRefractionColor = closure.refractionColor;
    if (closure.primaryColorClosureModel < 0.5) {
      baseColor = waterSurfaceApplyOpticalVolume(
        primaryColor,
        closure.absorptionCoefficient,
        closure.scatteringColor,
        closure.scatteringCoefficient,
        closure.opticalDepth
      );
      refractionMix = clamp(closure.refractionWeight, 0.0, 1.0);
      if (refractionMix > 0.0) {
        resolvedRefractionColor = waterSurfaceApplyOpticalVolume(
          closure.refractionColor,
          closure.absorptionCoefficient,
          closure.scatteringColor,
          closure.scatteringCoefficient,
          closure.opticalDepth
        );
      }
    } else if (closure.primaryColorClosureModel < 1.5) {
      refractionMix = clamp(closure.refractionWeight, 0.0, 1.0);
    }
    vec3 color = refractionMix > 0.0
      ? mix(baseColor, resolvedRefractionColor, refractionMix)
      : baseColor;
  #endif

  mediump vec3 boundaryContribution = closure.boundaryColor * safeDiffuseLighting;
  #if {{PRIMARY_COLOR_CLOSURE_MODEL}} >= 2
    color += boundaryContribution;
  #elif {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
    mediump float litSceneColorClosure = step(1.5, closure.primaryColorClosureModel);
    color += boundaryContribution * litSceneColorClosure;
  #endif

  #if {{ADDITIONAL_TRANSMISSION_ENABLED}} == 1
    color += closure.additionalTransmissionRadiance;
  #endif

  mediump vec3 reflectionBrdfWeight = waterSurfaceEnvironmentSpecularWeight(
    closure.fresnelF0,
    closure.perceptualRoughness,
    closure.normalDotView
  );
  #if {{ROUGH_TRANSMISSION_ENABLED}} == 1
    mediump float transmissionFresnel = clamp(reflectionBrdfWeight.x, 0.0, 1.0);
  #else
    mediump float fresnel = waterSurfaceSchlick(closure.fresnelF0, 1.0, closure.normalDotView);
  #endif
  color *= mix(
    1.0,
    1.0 - {{TRANSMISSION_FRESNEL}},
    clamp(closure.transmissionFresnelWeight, 0.0, 1.0)
  );
  color += closure.reflectionRadiance
    * reflectionBrdfWeight
    * max(closure.reflectionIntensity, 0.0);
  color += closure.directSpecularRadiance;

  #if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == 1
    color += boundaryContribution;
  #elif {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
    color += boundaryContribution * (1.0 - litSceneColorClosure);
  #endif

  mediump vec3 litFoamColor = closure.foamColor * safeDiffuseLighting;
  color = mix(color, litFoamColor, clamp(foamColorWeight, 0.0, 1.0));

  mediump float safeCoverage = clamp(closure.coverage, 0.0, 1.0);
  #if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 3
    mediump float sceneCompositeWeight = clamp(
      closure.depthFactor * clamp(depthOpacity, 0.0, 1.0) + foamColorWeight,
      0.0,
      1.0
    ) * safeCoverage;
    color = mix(closure.primarySceneColor, color, sceneCompositeWeight);
  #elif {{SCENE_COLOR_COMPOSITE_DEPTH_RAMP_ENABLED}} == 1 && {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
    mediump float sceneColorCompositeClosure = step(2.5, closure.primaryColorClosureModel) * (1.0 - step(3.5, closure.primaryColorClosureModel));
    mediump float sceneCompositeWeight = clamp(
      closure.depthFactor * clamp(depthOpacity, 0.0, 1.0) + foamColorWeight,
      0.0,
      1.0
    ) * safeCoverage;
    color = mix(
      color,
      mix(closure.primarySceneColor, color, sceneCompositeWeight),
      sceneColorCompositeClosure
    );
  #endif

  #if {{COASTAL_ALPHA_FULL_OVERRIDE}} == 1
    mediump float alpha = clamp(closure.coastalAlpha, 0.0, 1.0) * safeCoverage;
  #elif {{USE_MACRO_COASTAL_ALPHA_OVERRIDE}} == 1
    #ifndef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
      mediump float alpha = clamp(closure.coastalAlpha, 0.0, 1.0) * safeCoverage;
    #else
      #if {{ROUGH_TRANSMISSION_ENABLED}} == 1
        mediump float fresnel = waterSurfaceSchlick(closure.fresnelF0, 1.0, closure.normalDotView);
      #endif
      mediump float alpha = waterSurfaceResolveAlphaV2(
        closure.baseAlpha,
        closure.clarity,
        closure.opticalDepth,
        fresnel,
        closure.foamWeight,
        closure.coastalAlpha,
        closure.coastalAlphaWeight
      ) * safeCoverage;
    #endif
  #else
    #if {{ROUGH_TRANSMISSION_ENABLED}} == 1
      mediump float fresnel = waterSurfaceSchlick(closure.fresnelF0, 1.0, closure.normalDotView);
    #endif
    mediump float alpha = waterSurfaceResolveAlphaV2(
      closure.baseAlpha,
      closure.clarity,
      closure.opticalDepth,
      fresnel,
      closure.foamWeight,
      closure.coastalAlpha,
      closure.coastalAlphaWeight
    ) * safeCoverage;
  #endif

  #if {{HAS_PRECOMPOSED_REPLACE}} == 1
    #ifndef MATERIAL_WATER_ALPHA_BLEND
      #if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
        color = mix(closure.compositionSceneColor, color, alpha);
      #endif
      return vec4(color, 1.0);
    #else
      return vec4(color, clamp(alpha, 0.0, 1.0));
    #endif
  #elif {{HAS_PRECOMPOSED_REPLACE}} == 0
    #ifdef MATERIAL_WATER_PRECOMPOSED_REPLACE
      #if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
        color = mix(closure.compositionSceneColor, color, alpha);
      #endif
      return vec4(color, 1.0);
    #else
      return vec4(color, clamp(alpha, 0.0, 1.0));
    #endif
  #else
    mediump float replace = step(0.5, closure.precomposedReplace);
    #if {{PRIMARY_COLOR_CLOSURE_MODEL}} != 3
      #if {{SCENE_COLOR_COMPOSITE_DEPTH_RAMP_ENABLED}} == 1 && {{PRIMARY_COLOR_CLOSURE_MODEL}} == -1
        color = mix(color, mix(closure.compositionSceneColor, color, alpha), replace * (1.0 - sceneColorCompositeClosure));
      #else
        color = mix(color, mix(closure.compositionSceneColor, color, alpha), replace);
      #endif
    #endif
    return vec4(color, mix(clamp(alpha, 0.0, 1.0), 1.0, replace));
  #endif
}

// Existing backends retain their opaque depth colors unless they supply depth opacity.
mediump vec4 waterSurfaceEvaluateFinalClosureV2(WaterSurfaceFinalClosureV2Input closure, mediump float foamColorWeight) {
  return waterSurfaceEvaluateFinalClosureV2(closure, foamColorWeight, 1.0);
}

mediump vec4 waterSurfaceEvaluateFinalClosureV2(WaterSurfaceFinalClosureV2Input closure) {
  return waterSurfaceEvaluateFinalClosureV2(closure, closure.foamWeight);
}
#endif

// Shared editor picking output; normal rendering retains the resolved optical closure.
#ifdef RENDERER_WORLD_PICK
float renderer_WorldPickBase;
#endif
vec4 waterSurfaceOutputWithPick(vec4 color) {
#ifdef RENDERER_WORLD_PICK
  if (color.a <= 0.001) discard;
  float id = floor(renderer_WorldPickBase + 0.5);
  #ifdef RENDERER_WORLD_PICK_DEPTH
    id = floor(gl_FragCoord.z * 16777215.0 + 0.5);
  #endif
  return vec4(mod(id, 256.0), mod(floor(id / 256.0), 256.0), floor(id / 65536.0), 255.0) / 255.0;
#else
  return color;
#endif
}

#endif
