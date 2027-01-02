#ifndef TERRAIN_PROJECT_FOLIAGE_LIGHTING_INCLUDED
#define TERRAIN_PROJECT_FOLIAGE_LIGHTING_INCLUDED

// Shared simplified lighting for non-terrain scene surfaces: Vegetation, Grass, Surface (rocks/cliffs/bark),
// and PanoramaVista. Eliminates engine PBR/BSDF/PointLight/SpotLight/Sheen/Clearcoat/SSR overhead completely.
// - Dry weather (SCENE_SURFACE_CLIMATE_DRY) and foliage: 100% pure diffuse (Lambert sun/moon + 9-band SH).
// - Rainy weather on Surface (#define TERRAIN_PROJECT_WET_SPECULAR && !SCENE_SURFACE_CLIMATE_DRY):
//   compiles in a lightweight directional GGX + env specular path for wet rock/bark reflections, with all
//   specular samplers/uniforms strictly macro-gated so dry variants emit zero specular declarations.
#include "ShaderLibrary/Common/OilPaintBrush.glsl"
#include "shared/Shadow.glsl"

#ifndef LIGHT_INCLUDED
#define LIGHT_INCLUDED

ivec4 renderer_Layer;

bool isRendererCulledByLight(ivec2 rendererLayer, ivec2 lightCullingMask) {
  return !((rendererLayer.x & lightCullingMask.x) != 0 || (rendererLayer.y & lightCullingMask.y) != 0);
}

#ifdef SCENE_DIRECT_LIGHT_COUNT
  struct DirectLight {
    vec3 color;
    vec3 direction;
  };

  ivec2 scene_DirectLightCullingMask[SCENE_DIRECT_LIGHT_COUNT];
  vec3 scene_DirectLightColor[SCENE_DIRECT_LIGHT_COUNT];
  vec3 scene_DirectLightDirection[SCENE_DIRECT_LIGHT_COUNT];

  DirectLight getDirectLight(int index) {
    DirectLight light;
    light.color = scene_DirectLightColor[index];
    light.direction = scene_DirectLightDirection[index];
    return light;
  }
#endif

struct EnvMapLight {
  vec3 diffuse;
  float mipMapLevel;
  float diffuseIntensity;
  float specularIntensity;
  float mipMapLevel2;
  float specularTextureBlend;
};

EnvMapLight scene_EnvMapLight;

#ifdef SCENE_USE_SH
  #ifdef SCENE_USE_REALTIME_SH
    #include "ShaderLibrary/Lighting/RealtimeSphericalHarmonics.glsl"
  #else
    vec3 scene_EnvSH[9];
  #endif
#endif

#if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY) && defined(SCENE_USE_SPECULAR_ENV)
  samplerCube scene_EnvSpecularSampler;
  #ifdef SCENE_USE_SPECULAR_ENV_BLEND
    samplerCube scene_EnvSpecularSampler2;
  #endif
#endif

#endif // LIGHT_INCLUDED

struct SurfaceData {
  vec3 albedoColor;
  vec3 emissiveColor;
  float metallic;
  float roughness;
  float ambientOcclusion;
  float opacity;
  float IOR;

  vec3 position;
  vec4 positionCS;
  vec3 normal;

  #ifdef NEED_TANGENT_SPACE
    vec3 tangent;
    vec3 bitangent;
  #endif

  vec3 viewDir;
  float dotNV;

  float specularIntensity;
  vec3 specularColor;
};

struct TerrainProjectLightingResult {
  vec3 directDiffuse;
  vec3 environmentDiffuse;
  #if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    vec3 directSpecular;
    vec3 environmentSpecular;
  #endif
  #ifdef MATERIAL_ENABLE_TRANSLUCENCY
    vec3 backEnvironmentIrradiance;
  #endif
  float shadowAttenuation;
};

#ifndef TERRAIN_PROJECT_PREPARE_ALBEDO
  #define TERRAIN_PROJECT_PREPARE_ALBEDO(viewDirection, albedoColor, shadowAttenuation) albedoColor
#endif

#ifndef TERRAIN_PROJECT_OIL_PALETTE_SCALE
  #define TERRAIN_PROJECT_OIL_PALETTE_SCALE(varyings) 1.0
#endif

// Simplified 9-band Spherical Harmonics diffuse irradiance (pre-scaled on CPU).
mediump vec3 getLightProbeIrradiance(vec3 sh[9], mediump vec3 normal) {
  mediump vec3 result = sh[0] +
    sh[1] * normal.y +
    sh[2] * normal.z +
    sh[3] * normal.x +
    sh[4] * (normal.y * normal.x) +
    sh[5] * (normal.y * normal.z) +
    sh[6] * (3.0 * normal.z * normal.z - 1.0) +
    sh[7] * (normal.z * normal.x) +
    sh[8] * (normal.x * normal.x - normal.y * normal.y);
  return max(result, vec3(0.0));
}

mediump vec3 getGlobalDiffuseIrradiance(mediump vec3 normalWS) {
  #ifdef SCENE_USE_SH
    #ifdef SCENE_USE_REALTIME_SH
      return getRealtimeLightProbeIrradiance(normalWS);
    #else
      return getLightProbeIrradiance(scene_EnvSH, normalWS);
    #endif
  #else
    return scene_EnvMapLight.diffuse * PI;
  #endif
}

#ifdef MATERIAL_ENABLE_TRANSLUCENCY
// Single-pass dual 9-band SH evaluation for both +normalWS (front diffuse) and -normalWS
// (back translucency): L0+L2 terms are even functions of normal, L1 terms are odd.
void getGlobalDiffuseIrradianceDual(mediump vec3 normalWS, out mediump vec3 frontIrradiance, out mediump vec3 backIrradiance) {
  #ifdef SCENE_USE_SH
    #ifdef SCENE_USE_REALTIME_SH
      mediump vec3 evenTerms = scene_RealtimeEnvSH[0].xyz +
        scene_RealtimeEnvSH[4].xyz * (normalWS.y * normalWS.x) +
        scene_RealtimeEnvSH[5].xyz * (normalWS.y * normalWS.z) +
        scene_RealtimeEnvSH[6].xyz * (3.0 * normalWS.z * normalWS.z - 1.0) +
        scene_RealtimeEnvSH[7].xyz * (normalWS.z * normalWS.x) +
        scene_RealtimeEnvSH[8].xyz * (normalWS.x * normalWS.x - normalWS.y * normalWS.y);
      mediump vec3 oddTerms =
        scene_RealtimeEnvSH[1].xyz * normalWS.y +
        scene_RealtimeEnvSH[2].xyz * normalWS.z +
        scene_RealtimeEnvSH[3].xyz * normalWS.x;
    #else
      mediump vec3 evenTerms = scene_EnvSH[0] +
        scene_EnvSH[4] * (normalWS.y * normalWS.x) +
        scene_EnvSH[5] * (normalWS.y * normalWS.z) +
        scene_EnvSH[6] * (3.0 * normalWS.z * normalWS.z - 1.0) +
        scene_EnvSH[7] * (normalWS.z * normalWS.x) +
        scene_EnvSH[8] * (normalWS.x * normalWS.x - normalWS.y * normalWS.y);
      mediump vec3 oddTerms =
        scene_EnvSH[1] * normalWS.y +
        scene_EnvSH[2] * normalWS.z +
        scene_EnvSH[3] * normalWS.x;
    #endif
    frontIrradiance = max(evenTerms + oddTerms, vec3(0.0));
    backIrradiance = max(evenTerms - oddTerms, vec3(0.0));
  #else
    mediump vec3 fallbackIrradiance = scene_EnvMapLight.diffuse * PI;
    frontIrradiance = fallbackIrradiance;
    backIrradiance = fallbackIrradiance;
  #endif
}
#endif

#if (defined(RENDERER_PROCEDURAL_TREE_GPU_LEAF_FRAME) || defined(RENDERER_PROCEDURAL_PLANT_CANOPY_OCCLUSION)) && defined(MATERIAL_PROCEDURAL_TREE_CANOPY_OCCLUSION)
  #define TERRAIN_PROJECT_HAS_CANOPY_VISIBILITY
  float terrainProjectCanopyDirectVisibility(vec3 positionWS, float ambientOcclusion, float shadowAttenuation) {
    float canopyVisibility = clamp(ambientOcclusion, 0.0, 1.0);
    #ifdef NEED_CALCULATE_SHADOWS
      float weight = getShadowFade(positionWS);
      #if SCENE_SHADOW_CASCADED_COUNT > 1
        // Coarse tree casters lose leaf-scale detail. Introduce the bake over the outer
        // 15% of the nearest split sphere, and retain deeper shadows from other casters.
        vec4 nearSplit = scene_ShadowSplitSpheres[0];
        vec3 fromCenter = positionWS - nearSplit.xyz;
        float remainingRadiusSq = nearSplit.w - dot(fromCenter, fromCenter);
        float shellWidthSq = max(nearSplit.w * (1.0 - 0.85 * 0.85), 0.00001);
        weight = max(weight, 1.0 - smoothstep(0.0, shellWidthSq, remainingRadiusSq));
        return min(shadowAttenuation, mix(1.0, canopyVisibility, weight));
      #else
        return shadowAttenuation * mix(1.0, canopyVisibility, weight);
      #endif
    #else
      return canopyVisibility;
    #endif
  }
#endif

#if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
  vec3 terrainProjectWetEnvBRDFApprox(vec3 f0, float roughness, float dotNV) {
    const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
    const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
    vec4 r = roughness * c0 + c1;
    float a004 = min(r.x * r.x, exp2(-9.28 * dotNV)) * r.x + r.y;
    vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
  }

  vec3 terrainProjectWetDirectSpecular(
    vec3 normalWS,
    vec3 viewDir,
    vec3 lightDir,
    float dotNL,
    float dotNV,
    float roughness,
    vec3 f0
  ) {
    vec3 halfDir = normalize(lightDir + viewDir);
    float dotNH = saturate(dot(normalWS, halfDir));
    float dotLH = saturate(dot(lightDir, halfDir));
    float a = roughness * roughness;
    float a2 = a * a;
    float d = dotNH * dotNH * (a2 - 1.0) + 1.0;
    // Matches LightDirectPBR (irradiance = dotNL * lightColor * PI, specular = irradiance * D_GGX * V * F):
    // PI in irradiance cancels 1/PI in D_GGX.
    float D = a2 / max(d * d, 1e-5);
    float v = 0.5 / max(mix(2.0 * dotNL * dotNV, dotNL + dotNV, a), 1e-4);
    float fresnel = pow(1.0 - dotLH, 5.0);
    vec3 F = f0 + (vec3(1.0) - f0) * fresnel;
    return (D * v) * F;
  }

  vec3 terrainProjectWetEnvironmentSpecular(
    vec3 normalWS,
    vec3 viewDir,
    float dotNV,
    float roughness,
    float ambientOcclusion,
    vec3 f0
  ) {
    #ifdef SCENE_USE_SPECULAR_ENV
      vec3 reflectVec = reflect(-viewDir, normalWS);
      float mipLevel = roughness * scene_EnvMapLight.mipMapLevel;
      vec4 envMapColor = textureLod(scene_EnvSpecularSampler, reflectVec, mipLevel);
      #ifdef SCENE_USE_SPECULAR_ENV_BLEND
        float mipLevel2 = roughness * scene_EnvMapLight.mipMapLevel2;
        vec4 envMapColor2 = textureLod(scene_EnvSpecularSampler2, reflectVec, mipLevel2);
        envMapColor = mix(envMapColor, envMapColor2, scene_EnvMapLight.specularTextureBlend);
      #endif
      vec3 radiance = envMapColor.rgb * scene_EnvMapLight.specularIntensity;
      return ambientOcclusion * radiance * terrainProjectWetEnvBRDFApprox(f0, roughness, dotNV);
    #else
      return vec3(0.0);
    #endif
  }
#endif

vec3 evaluateTerrainProjectFoliageDirectDiffuse(
  vec3 albedo,
  vec3 normalWS,
  float directShadowAttenuation
) {
  vec3 directDiffuse = vec3(0.0);
  #ifdef SCENE_DIRECT_LIGHT_COUNT
    for (int i = 0; i < SCENE_DIRECT_LIGHT_COUNT; i++) {
      if (!isRendererCulledByLight(renderer_Layer.xy, scene_DirectLightCullingMask[i])) {
        DirectLight directionalLight = getDirectLight(i);
        float atten = i == 0 ? directShadowAttenuation : 1.0;
        float dotNL = saturate(dot(normalWS, -directionalLight.direction));
        directDiffuse += (dotNL * atten) * directionalLight.color * albedo;
      }
    }
  #endif
  return directDiffuse;
}

vec3 evaluateTerrainProjectFoliageEnvironmentDiffuse(
  vec3 albedo,
  vec3 normalWS,
  float ambientOcclusion
) {
  vec3 irradiance = getGlobalDiffuseIrradiance(normalWS) * scene_EnvMapLight.diffuseIntensity;
  return ambientOcclusion * irradiance * (albedo * RECIPROCAL_PI);
}

TerrainProjectLightingResult evaluateTerrainProjectLightingWithShadow(
  Varyings varyings,
  SurfaceData surfaceData,
  float shadowAttenuation
) {
  TerrainProjectLightingResult result;
  result.directDiffuse = vec3(0.0);
  result.environmentDiffuse = vec3(0.0);
  #if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    result.directSpecular = vec3(0.0);
    result.environmentSpecular = vec3(0.0);
  #endif
  #ifdef MATERIAL_ENABLE_TRANSLUCENCY
    result.backEnvironmentIrradiance = vec3(0.0);
  #endif
  result.shadowAttenuation = shadowAttenuation;

  surfaceData.albedoColor = TERRAIN_PROJECT_PREPARE_ALBEDO(
    surfaceData.viewDir,
    surfaceData.albedoColor,
    result.shadowAttenuation
  );
  #ifdef SCENE_OIL_PAINT_STYLE
    #if defined(TERRAIN_PROJECT_SURFACE_EVALUATION_INCLUDED) || defined(TERRAIN_PROJECT_SURFACE_SHADER)
      float oilBrushScale = 0.32;
      float oilPaletteStrength = 0.0;
    #elif defined(MATERIAL_VEGETATION_CLIMATE_FLOWER)
      float oilBrushScale = 0.42;
      float oilPaletteStrength = 0.0;
    #else
      float oilBrushScale = 0.42;
      float oilPaletteStrength = 0.80 * TERRAIN_PROJECT_OIL_PALETTE_SCALE(varyings);
    #endif
    applyOilPaintBrushSurface(
      surfaceData.position,
      surfaceData.normal,
      oilBrushScale,
      oilPaletteStrength,
      surfaceData.albedoColor,
      surfaceData.normal,
      surfaceData.roughness
    );
  #endif

  float directShadowAttenuation = result.shadowAttenuation;
  #ifdef TERRAIN_PROJECT_HAS_CANOPY_VISIBILITY
    float canopyDirectVisibility = terrainProjectCanopyDirectVisibility(
      varyings.positionWS,
      surfaceData.ambientOcclusion,
      directShadowAttenuation
    );
    #ifdef NEED_CALCULATE_SHADOWS
      directShadowAttenuation = canopyDirectVisibility;
    #endif
  #endif

  #if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    float roughness = max(surfaceData.roughness, 0.045);
    vec3 f0 = mix(vec3(0.04), surfaceData.albedoColor, surfaceData.metallic);
    vec3 diffuseAlbedo = surfaceData.albedoColor * (1.0 - surfaceData.metallic);
    #ifdef SCENE_DIRECT_LIGHT_COUNT
      for (int i = 0; i < SCENE_DIRECT_LIGHT_COUNT; i++) {
        if (!isRendererCulledByLight(renderer_Layer.xy, scene_DirectLightCullingMask[i])) {
          DirectLight directionalLight = getDirectLight(i);
          float atten = i == 0 ? directShadowAttenuation : 1.0;
          vec3 lightDir = -directionalLight.direction;
          float dotNL = saturate(dot(surfaceData.normal, lightDir));
          vec3 radiance = (dotNL * atten) * directionalLight.color;
          result.directDiffuse += radiance * diffuseAlbedo;
          if (dotNL > 0.0) {
            result.directSpecular += radiance * terrainProjectWetDirectSpecular(
              surfaceData.normal,
              surfaceData.viewDir,
              lightDir,
              dotNL,
              surfaceData.dotNV,
              roughness,
              f0
            );
          }
        }
      }
    #endif
    result.environmentDiffuse = evaluateTerrainProjectFoliageEnvironmentDiffuse(
      diffuseAlbedo,
      surfaceData.normal,
      surfaceData.ambientOcclusion
    );
    result.environmentSpecular = terrainProjectWetEnvironmentSpecular(
      surfaceData.normal,
      surfaceData.viewDir,
      surfaceData.dotNV,
      roughness,
      surfaceData.ambientOcclusion,
      f0
    );
  #else
    result.directDiffuse = evaluateTerrainProjectFoliageDirectDiffuse(
      surfaceData.albedoColor,
      surfaceData.normal,
      directShadowAttenuation
    );
    #if defined(TERRAIN_PROJECT_HAS_CANOPY_VISIBILITY) && !defined(NEED_CALCULATE_SHADOWS)
      result.directDiffuse *= canopyDirectVisibility;
    #endif

    #ifdef MATERIAL_ENABLE_TRANSLUCENCY
      vec3 frontIrradiance;
      vec3 backIrradiance;
      getGlobalDiffuseIrradianceDual(surfaceData.normal, frontIrradiance, backIrradiance);
      float envScale = scene_EnvMapLight.diffuseIntensity * RECIPROCAL_PI;
      result.environmentDiffuse = surfaceData.ambientOcclusion * (frontIrradiance * envScale) * surfaceData.albedoColor;
      result.backEnvironmentIrradiance = backIrradiance * envScale;
    #else
      result.environmentDiffuse = evaluateTerrainProjectFoliageEnvironmentDiffuse(
        surfaceData.albedoColor,
        surfaceData.normal,
        surfaceData.ambientOcclusion
      );
    #endif
  #endif
  return result;
}

#ifndef TERRAIN_PROJECT_GROUND_SHADOW_PCF
TerrainProjectLightingResult evaluateTerrainProjectLighting(Varyings varyings, SurfaceData surfaceData) {
  return evaluateTerrainProjectLightingWithShadow(varyings, surfaceData, sampleTerrainProjectShadow(varyings));
}
#endif

TerrainProjectLightingResult terrainProjectCreateLightingResult() {
  TerrainProjectLightingResult result;
  result.directDiffuse = vec3(0.0);
  result.environmentDiffuse = vec3(0.0);
  #if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    result.directSpecular = vec3(0.0);
    result.environmentSpecular = vec3(0.0);
  #endif
  #ifdef MATERIAL_ENABLE_TRANSLUCENCY
    result.backEnvironmentIrradiance = vec3(0.0);
  #endif
  result.shadowAttenuation = 1.0;
  return result;
}

vec3 terrainProjectFinalLighting(TerrainProjectLightingResult result) {
  #if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    return result.directDiffuse + result.directSpecular + result.environmentDiffuse + result.environmentSpecular;
  #else
    return result.directDiffuse + result.environmentDiffuse;
  #endif
}

void terrainProjectAccumulateLighting(
  inout TerrainProjectLightingResult total,
  TerrainProjectLightingResult contribution,
  float weight
) {
  total.directDiffuse += contribution.directDiffuse * weight;
  total.environmentDiffuse += contribution.environmentDiffuse * weight;
  #if defined(TERRAIN_PROJECT_WET_SPECULAR) && !defined(SCENE_SURFACE_CLIMATE_DRY)
    total.directSpecular += contribution.directSpecular * weight;
    total.environmentSpecular += contribution.environmentSpecular * weight;
  #endif
  total.shadowAttenuation = contribution.shadowAttenuation;
}

#endif
