#ifndef TERRAIN_PROJECT_TERRAIN_EVALUATION_INCLUDED
#define TERRAIN_PROJECT_TERRAIN_EVALUATION_INCLUDED

#if !defined(SCENE_SURFACE_CLIMATE_DRY) || defined(TERRAIN_PROJECT_WATER_LAYER)
  #if !defined(MATERIAL_TERRAIN_FAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    #define TERRAIN_PROJECT_SURFACE_RAIN_NORMALS
  #endif
  #include "shared/SurfaceClimate.glsl"
#endif
#include "shared/TerrainSurfaceData.glsl"
#include "shared/TerrainGroundBlend.glsl"

vec4 material_BaseColor;
float material_Metallic;
float material_Smoothness;
#include "shared/GrassGroundFusion.glsl"

const float TERRAIN_PROJECT_MIN_ADDITIVE_GROUP_WEIGHT = 0.005;

#ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
  float material_TerrainFarLod;
  // Share the geometry morph so the last near ring reaches the far appearance at its outer edge.
  float terrainProjectFarDetailVisibility(Varyings varyings) {
    float transitionLod = material_TerrainFarLod - 1.0;
    if (renderer_Lod < transitionLod - 0.5) return 1.0;
    if (renderer_Lod < transitionLod + 0.5) return 1.0 - varyings.clipmapMorph;
    return 0.0;
  }
#endif

#ifndef SCENE_SURFACE_CLIMATE_DRY
// Fold distant wet sheen into the substrate's existing BRDF. The roughness floor
// keeps the highlight broad enough for coarse geometry without ripple normals.
void terrainProjectApplyFarWetSheen(inout SurfaceData surfaceData, vec3 geometryNormal, float visibility) {
  float coverage = terrainProjectSurfaceWetness(1.0)
    * clamp(scene_TerrainRippleParams.z * scene_TerrainWaterCoverageParams.x, 0.0, 1.0)
    * smoothstep(0.2, 0.75, geometryNormal.y)
    * visibility;
  float roughness = clamp(scene_TerrainWaterSurfaceParams.x, 0.24, 1.0);
  surfaceData.roughness = mix(surfaceData.roughness, min(surfaceData.roughness, roughness), coverage);
  surfaceData.specularIntensity *= mix(1.0, max(scene_TerrainWaterCoverageParams.z, 0.0), coverage);
}
#endif

void terrainProjectApplyTerrainClimate(
  inout SurfaceData surfaceData,
  Varyings varyings,
  vec3 geometryNormal,
  float snowResponse
  #ifdef TERRAIN_PROJECT_WATER_LAYER
    , out TerrainProjectWaterFilm waterFilm
  #endif
) {
  #ifdef SCENE_SURFACE_CLIMATE_DRY
    #ifdef TERRAIN_PROJECT_WATER_LAYER
      waterFilm.normal = surfaceData.normal;
      waterFilm.roughness = 0.1;
      waterFilm.coverage = 0.0;
      waterFilm.dotNV = surfaceData.dotNV;
      waterFilm.ambientOcclusion = surfaceData.ambientOcclusion;
    #endif
    return;
  #else
  if (dot(scene_SurfaceClimate, scene_SurfaceClimate) <= 0.0 && scene_TerrainWaterCoverageParams.y <= 0.0) {
    #ifdef TERRAIN_PROJECT_WATER_LAYER
      waterFilm.normal = surfaceData.normal;
      waterFilm.roughness = 0.1;
      waterFilm.coverage = 0.0;
      waterFilm.dotNV = surfaceData.dotNV;
      waterFilm.ambientOcclusion = surfaceData.ambientOcclusion;
    #endif
    return;
  }
  terrainProjectApplySurfaceMoisture(surfaceData, geometryNormal, vec2(1.0));
  float snow = terrainProjectTopSnowMask(surfaceData.position, geometryNormal, snowResponse);
  #ifdef TERRAIN_PROJECT_WATER_LAYER
    waterFilm = terrainProjectEvaluateSurfaceWaterFilm(surfaceData, geometryNormal, 1.0, snow);
    #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
      float detailVisibility = terrainProjectFarDetailVisibility(varyings);
      waterFilm.coverage *= detailVisibility;
      terrainProjectApplyFarWetSheen(surfaceData, geometryNormal, 1.0 - detailVisibility);
    #endif
  #else
    terrainProjectApplyFarWetSheen(surfaceData, geometryNormal, 1.0);
  #endif
  // Apply snow last so covered terrain retains the snow BRDF instead of wet sheen.
  terrainProjectApplyTopSnowLayer(surfaceData, geometryNormal, snow, 0.82, 0.28);
  surfaceData.dotNV = clamp(dot(surfaceData.normal, surfaceData.viewDir), 0.0, 1.0);
  #endif
}

#ifdef MATERIAL_TERRAIN_LAYERS
  #include "shared/TerrainLayerEvaluation.glsl"
  #ifndef MATERIAL_TERRAIN_FAR
    #include "shared/SurfaceRelief.glsl"
  #endif
  #if defined(MATERIAL_TERRAIN_MICRO_NORMAL) && !defined(MATERIAL_TERRAIN_FAR)
    sampler2D material_TerrainMicroNormal;
    vec3 material_TerrainSandMicroParams; // strength, repeats per metre, fade distance in metres
  #endif
  struct TerrainProjectSandMicroDetail {
    vec2 slope;
    float visibility;
  };
  TerrainProjectSandMicroDetail terrainProjectSandMicroDetail(Varyings varyings) {
    TerrainProjectSandMicroDetail detail;
    detail.slope = vec2(0.0);
    detail.visibility = 0.0;
    #if defined(MATERIAL_TERRAIN_MICRO_NORMAL) && !defined(MATERIAL_TERRAIN_FAR)
      vec3 positionWS = varyings.positionWS;
      float lodWeight = 1.0;
      #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
        lodWeight = terrainProjectFarDetailVisibility(varyings);
      #endif
      float distanceLimit = material_TerrainSandMicroParams.z;
      detail.visibility = lodWeight * (1.0 - smoothstep(distanceLimit / 3.0, distanceLimit, distance(positionWS, camera_Position)));
      vec2 uv = positionWS.xz * material_TerrainSandMicroParams.y;
      vec2 dx = dFdx(uv), dy = dFdy(uv);
      if (detail.visibility <= 0.001) return detail;
      vec2 texels = vec2(textureSize(material_TerrainMicroNormal, 0));
      float footprint = max(length(dx * texels), length(dy * texels));
      float weight = detail.visibility * (1.0 - smoothstep(1.25, 6.0, footprint)) * material_TerrainSandMicroParams.x;
      if (weight > 0.0) {
        vec3 normalTS = textureGrad(material_TerrainMicroNormal, uv, dx, dy).rgb * 2.0 - 1.0;
        detail.slope = normalTS.xy / max(normalTS.z, 0.1) * weight;
      }
    #endif
    return detail;
  }
  SurfaceData evaluateTerrainLayerSurface(
    Varyings varyings,
    vec3 geometryNormal,
    TerrainProjectLayerBlend layerBlend,
    vec2 sandMicroSlope
    #ifdef TERRAIN_PROJECT_WATER_LAYER
      , out TerrainProjectWaterFilm waterFilm
    #endif
  ) {
    vec3 terrainAlbedo = terrainProjectGroundColorGrad(
      layerBlend,
      varyings.positionWS,
      dFdx(varyings.positionWS.xz),
      dFdy(varyings.positionWS.xz)
    );
    float grassCoverage = clamp(layerBlend.grassWeight, 0.0, 1.0);
    vec3 tangentNormal = layerBlend.tangentNormal;
    #ifndef MATERIAL_TERRAIN_FAR
      float detailVisibility = 1.0;
      #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
        detailVisibility = terrainProjectFarDetailVisibility(varyings);
      #endif
      #ifdef MATERIAL_TERRAIN_SAND_RIPPLE
        float fadeEnd = material_TerrainSandRippleParams.z;
        float rippleWeight = detailVisibility *
          (1.0 - smoothstep(fadeEnd * (35.0 / 115.0), fadeEnd, distance(varyings.positionWS, camera_Position)));
        tangentNormal = mix(vec3(0.0, 0.0, 1.0), tangentNormal, rippleWeight);
      #endif
      #ifdef MATERIAL_TERRAIN_MICRO_NORMAL
        tangentNormal.xy += sandMicroSlope * tangentNormal.z;
      #endif
    #endif
    vec3 shadingNormal = terrainProjectLayerNormalToWorld(tangentNormal, geometryNormal);
    #if defined(MATERIAL_TERRAIN_GRASS_SHADING) && !defined(MATERIAL_TERRAIN_FAR)
      float surfaceReliefWeight = terrainProjectSurfaceReliefWeight(varyings.positionWS);
      #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
        surfaceReliefWeight *= terrainProjectFarDetailVisibility(varyings);
      #endif
      if (surfaceReliefWeight > 0.0) {
        vec3 reliefNormal = terrainProjectSurfaceReliefNormal(varyings.positionWS, geometryNormal, grassCoverage);
        shadingNormal = normalize(mix(shadingNormal, reliefNormal, surfaceReliefWeight));
      }
    #endif
    SurfaceData surfaceData = terrainProjectBuildSurfaceData(
      varyings,
      terrainAlbedo,
      shadingNormal,
      layerBlend.metallic,
      layerBlend.smoothness,
      layerBlend.ambientOcclusion
    );
    terrainProjectApplyTerrainClimate(surfaceData, varyings, geometryNormal, layerBlend.snowResponse
      #ifdef TERRAIN_PROJECT_WATER_LAYER
        , waterFilm
      #endif
    );
    return surfaceData;
  }

  #ifdef TERRAIN_PROJECT_WATER_LAYER
    // Water-film SSR only consumes substrate normal, viewDir, AO, and snow mask; skip diffuse albedo/grass-color/moisture.
    SurfaceData evaluateTerrainLayerWaterFilm(
      Varyings varyings,
      vec3 geometryNormal,
      TerrainProjectLayerBlend layerBlend,
      vec2 sandMicroSlope,
      out TerrainProjectWaterFilm waterFilm
    ) {
      float grassCoverage = clamp(layerBlend.grassWeight, 0.0, 1.0);
      vec3 tangentNormal = layerBlend.tangentNormal;
      #ifndef MATERIAL_TERRAIN_FAR
        float detailVisibility = 1.0;
        #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
          detailVisibility = terrainProjectFarDetailVisibility(varyings);
        #endif
        #ifdef MATERIAL_TERRAIN_SAND_RIPPLE
          float fadeEnd = material_TerrainSandRippleParams.z;
          float rippleWeight = detailVisibility *
            (1.0 - smoothstep(fadeEnd * (35.0 / 115.0), fadeEnd, distance(varyings.positionWS, camera_Position)));
          tangentNormal = mix(vec3(0.0, 0.0, 1.0), tangentNormal, rippleWeight);
        #endif
        #ifdef MATERIAL_TERRAIN_MICRO_NORMAL
          tangentNormal.xy += sandMicroSlope * tangentNormal.z;
        #endif
      #endif
      vec3 shadingNormal = terrainProjectLayerNormalToWorld(tangentNormal, geometryNormal);
      #if defined(MATERIAL_TERRAIN_GRASS_SHADING) && !defined(MATERIAL_TERRAIN_FAR)
        float surfaceReliefWeight = terrainProjectSurfaceReliefWeight(varyings.positionWS);
        #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
          surfaceReliefWeight *= terrainProjectFarDetailVisibility(varyings);
        #endif
        if (surfaceReliefWeight > 0.0) {
          vec3 reliefNormal = terrainProjectSurfaceReliefNormal(varyings.positionWS, geometryNormal, grassCoverage);
          shadingNormal = normalize(mix(shadingNormal, reliefNormal, surfaceReliefWeight));
        }
      #endif
      SurfaceData surfaceData = terrainProjectBuildSurfaceData(
        varyings,
        vec3(0.0),
        shadingNormal,
        0.0,
        0.0,
        layerBlend.ambientOcclusion
      );
      float snow = terrainProjectTopSnowMask(surfaceData.position, geometryNormal, layerBlend.snowResponse);
      waterFilm = terrainProjectEvaluateSurfaceWaterFilm(surfaceData, geometryNormal, 1.0, snow);
      #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
        waterFilm.coverage *= terrainProjectFarDetailVisibility(varyings);
      #endif
      return surfaceData;
    }
  #endif
#endif

SurfaceData evaluateTerrainFallbackSurface(
  Varyings varyings,
  vec3 geometryNormal
  #ifdef TERRAIN_PROJECT_WATER_LAYER
    , out TerrainProjectWaterFilm waterFilm
  #endif
) {
  SurfaceData surfaceData = terrainProjectBuildSurfaceData(
    varyings,
    material_BaseColor.rgb,
    geometryNormal,
    material_Metallic,
    material_Smoothness,
    1.0
  );
  terrainProjectApplyTerrainClimate(surfaceData, varyings, geometryNormal, 1.0
    #ifdef TERRAIN_PROJECT_WATER_LAYER
      , waterFilm
    #endif
  );
  return surfaceData;
}

#ifdef TERRAIN_PROJECT_WATER_LAYER
  SurfaceData evaluateTerrainFallbackWaterFilm(
    Varyings varyings,
    vec3 geometryNormal,
    out TerrainProjectWaterFilm waterFilm
  ) {
    SurfaceData surfaceData = terrainProjectBuildSurfaceData(
      varyings,
      vec3(0.0),
      geometryNormal,
      0.0,
      0.0,
      1.0
    );
    float snow = terrainProjectTopSnowMask(surfaceData.position, geometryNormal, 1.0);
    waterFilm = terrainProjectEvaluateSurfaceWaterFilm(surfaceData, geometryNormal, 1.0, snow);
    #ifdef MATERIAL_TERRAIN_DETAIL_TRANSITION
      waterFilm.coverage *= terrainProjectFarDetailVisibility(varyings);
    #endif
    return surfaceData;
  }
#endif

#endif
