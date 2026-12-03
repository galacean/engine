#ifndef TREE_LAB_LIGHTING_INCLUDED
#define TREE_LAB_LIGHTING_INCLUDED
  #include "shared/FoliageLighting.glsl"
  #include "shared/TerrainSurfaceData.glsl"
  #include "vegetation/VegetationInput.glsl"
  #include "shared/SurfaceClimate.glsl"
  vec4 material_SnowResponse;
  vec4 material_BarkSurface; // Metallic, smoothness, specular intensity, IOR.
  vec4 material_LeafSurface;
  float terrainProjectVegetationLeafSnowMask(float sourcePositionY) {
    return clamp(scene_SurfaceClimate.z * material_SnowResponse.w *
      smoothstep(material_SnowResponse.y, material_SnowResponse.z, sourcePositionY), 0.0, 1.0);
  }
  #ifdef MATERIAL_ENABLE_TRANSLUCENCY
    #include "vegetation/VegetationTranslucency.glsl"
  #endif

  vec3 lightImpostor(Varyings v, vec3 albedo, vec3 normal, float visibility, float leaf, float sourceY) {
    vec4 physical = mix(material_BarkSurface, material_LeafSurface, leaf);
    SurfaceData surface = terrainProjectBuildSurfaceData(v, albedo, normal, physical.x, physical.y, visibility);
    surface.specularIntensity = physical.z;
    surface.IOR = physical.w;
    // A card cannot provide leaf-scale self shadows. Retain baked canopy
    // visibility at every distance and let other scene casters deepen it.
    float shadow = min(sampleTerrainProjectShadow(v), visibility);
    TerrainProjectLightingResult light = evaluateTerrainProjectLightingWithShadow(v, surface, shadow);
    #ifdef MATERIAL_PROCEDURAL_TREE_CANOPY_OCCLUSION
    vec3 tint = mix(vec3(1.0), material_ProceduralTreeCanopyOcclusionColor.rgb, (1.0 - visibility) * leaf);
    light.environmentDiffuse *= tint;
    #endif
    vec3 transmission = vec3(0.0);
    #ifdef MATERIAL_ENABLE_TRANSLUCENCY
      transmission = terrainProjectEvaluateVegetationTransmission(normal, surface.position, sourceY,
        surface.viewDir, albedo, shadow, visibility, light.backEnvironmentIrradiance) * leaf;
    #endif
    return terrainProjectFinalLighting(light) + transmission;
  }
#endif
