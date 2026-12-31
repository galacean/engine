
Shader "AIWorld/Ocean" {
int material_WaterProfile;
float material_Water_look_reflectionSampling_screenSpaceCompositeIntensity;
float material_Water_look_reflectionSampling_environmentFallbackIntensity;
float material_Water_look_reflectionSampling_distortionStrength;
float material_Water_look_reflectionSampling_maximumDistortionPixels;
float material_Water_look_reflectionSampling_edgeFadeTexels;
float material_Water_look_reflectionSampling_minimumClipW;
float material_Water_look_reflectionSampling_roughnessFootprintTexels;
float material_Water_look_reflectionSampling_highFilterSampleCount;
float material_Water_look_environmentResponse_surfaceNormalVarianceToRoughness;
float material_Water_look_oceanResponse_timeScale;
float material_Water_look_oceanResponse_microDetailResponse_0_speedMetresPerSecond;
float material_Water_look_oceanResponse_microDetailResponse_0_strengthRatio;
float material_Water_look_oceanResponse_microDetailResponse_0_speedRatio;
float material_Water_look_oceanResponse_microDetailResponse_1_speedMetresPerSecond;
float material_Water_look_oceanResponse_microDetailResponse_1_strengthRatio;
float material_Water_look_oceanResponse_microDetailResponse_1_speedRatio;
int material_Water_look_foam_enabled;
float material_Water_look_foam_intensity;
vec4 material_Water_look_foam_color;
int material_Water_appearance_appearance_primaryColorClosure;
float material_Water_appearance_appearance_directionalHighlight_strength;
float material_Water_appearance_appearance_directionalHighlight_exponent;
float material_Water_appearance_appearance_directionalHighlight_distortion;
int material_Water_appearance_appearance_directionalHighlight_sharp;
float material_Water_appearance_appearance_depthResponse_terms_0_coefficientPerMeter;
float material_Water_appearance_appearance_depthResponse_terms_1_coefficientPerMeter;
float material_Water_appearance_appearance_boundaryEffects_0_rangeMeters;
int material_Water_appearance_appearance_boundaryEffects_0_invert;
float material_Water_appearance_appearance_boundaryEffects_0_outputs_refractionSuppression;
int material_Water_appearance_appearance_refraction_enabled;
int material_Water_appearance_appearance_refraction_normalSource;
int material_Water_appearance_appearance_refraction_validation;
int material_Water_appearance_appearance_composition;
int material_Water_appearance_featureFlags_externalNormal;
int material_Water_appearance_featureFlags_depthTint;
int material_Water_appearance_featureFlags_coastalAlpha;
int material_Water_appearance_featureFlags_contactFoam;
int material_Water_appearance_featureFlags_directSpecular;
vec3 material_Water_optics_profile_absorptionCoefficient;
vec3 material_Water_optics_profile_scatteringColor;
float material_Water_optics_profile_scatteringCoefficient;
float material_Water_optics_profile_maximumViewDistance;
float material_Water_optics_profile_indexOfRefraction;
float material_Water_optics_profile_maximumSurfaceOpticalDistance;
float material_Water_optics_profile_refractionStrength;
float material_Water_optics_profile_roughness;
float material_Water_optics_profile_reflectionIntensity;
int material_Water_optics_refractionEnabled;
int material_Water_optics_caustics;
int material_Water_reflectionPolicy_policy_preferred;
int material_WaterReflectionFallback0;
int material_WaterReflectionFallback1;
int material_Water_renderState_depthWriteEnabled;
int material_Water_renderState_queue;
float material_Water_renderState_priorityOffset;
int material_Water_renderState_cullMode;
int material_Water_renderState_blendMode;
sampler2D material_Ocean_smoothWaves;
sampler2D material_Ocean_roughWaves;
sampler2D material_Ocean_caustics;
sampler2D material_Ocean_foam;
sampler2D material_Ocean_intersectionNoise;
Editor { Properties {
Header("water.materialGroups.surface") {
[Hide] material_Water_look_oceanResponse_timeScale("water.materialFields.timeScale", Range(0.1, 4, 0.01)) = 1;
material_AppearanceV2MacroNormalStrength("water.materialFields.macroNormalStrength", Range(0, 2, 0.001)) = 0.16;
[Color] material_AppearanceV2DepthShallowColor("water.materialFields.shallowColor", Vector4) = (0, 1, 0.98136926, 0.3764706);
[Color] material_AppearanceV2DepthDeepColor("water.materialFields.deepColor", Vector4) = (0, 0.16451614, 0.34, 0.98039216);
material_Water_optics_profile_roughness("water.materialFields.roughness", Range(0, 1, 0.01)) = 0;
material_Water_optics_caustics("water.materialFields.causticsEnabled", Boolean) = true;
}
Collapsible("water.materialGroups.textures") {
material_Ocean_smoothWaves("water.materialFields.smoothWaves", Texture2D);
material_Ocean_roughWaves("water.materialFields.roughWaves", Texture2D);
}
Collapsible("water.materialGroups.foam") {
material_Water_look_foam_enabled("water.materialFields.foamEnabled", Boolean) = true;
[ShowIf(material_Water_look_foam_enabled, true)] material_Water_look_foam_intensity("water.materialFields.foamIntensity", Range(0, 1, 0.01)) = 0.373;
[ShowIf(material_Water_look_foam_enabled, true)] [RGB] material_Water_look_foam_color("water.materialFields.foamColor", Color) = (1, 1, 1, 1);
[ShowIf(material_Water_look_foam_enabled, true)] material_Ocean_foam("water.materialFields.foamTexture", Texture2D);
}
Collapsible("water.materialGroups.caustics") {
material_Ocean_caustics("water.materialFields.causticsTexture", Texture2D);
}
Collapsible("water.materialGroups.shoreline") {
material_Water_appearance_appearance_boundaryEffects_0_rangeMeters("water.materialFields.shorelineRange", Range(0.01, 20, 0.01)) = 3.04;
material_Ocean_intersectionNoise("water.materialFields.intersectionNoise", Texture2D);
}
Collapsible("water.materialGroups.lighting") {
material_Water_appearance_appearance_refraction_enabled("water.materialFields.surfaceRefraction", Boolean) = true;
[ShowIf(material_Water_appearance_appearance_refraction_enabled, true)] material_AppearanceV2RefractionUvScale("water.materialFields.refractionUvScale", Range(0, 8, 0.01)) = 0.172;
material_Water_optics_profile_reflectionIntensity("water.materialFields.reflectionIntensity", Range(0, 4, 0.01)) = 1;
}
Collapsible("water.materialGroups.advanced") {
[Hide] material_WaterProfile("water.materialFields.profile", Enum(water.materialOptions.lake:0, water.materialOptions.river:1, water.materialOptions.ocean:2)) = 2;
[Hide] material_Water_look_reflectionSampling_screenSpaceCompositeIntensity("water.materialFields.ssrStrength", Range(0, 1, 0.01)) = 1;
[Hide] material_Water_look_reflectionSampling_environmentFallbackIntensity("water.materialFields.environmentStrength", Range(0, 4, 0.01)) = 1;
[Hide] material_Water_look_reflectionSampling_distortionStrength("water.materialFields.reflectionDistortion", Range(0, 0.25, 0.001)) = 0.025;
[Hide] material_Water_look_reflectionSampling_maximumDistortionPixels("water.materialFields.maximumDistortion", Range(0, 64, 1)) = 64;
[Hide] material_Water_look_reflectionSampling_edgeFadeTexels("water.materialFields.edgeFade", Range(1, 64, 0.1)) = 8;
[Hide] material_Water_look_reflectionSampling_minimumClipW("water.materialFields.minimumClipW", Range(0.000001, 1, 0.000001)) = 0.001;
[Hide] material_Water_look_reflectionSampling_roughnessFootprintTexels("water.materialFields.roughnessFootprint", Range(0.5, 8, 0.1)) = 3;
[Hide] material_Water_look_reflectionSampling_highFilterSampleCount("water.materialFields.filterSamples", Enum(1:1, 5:5)) = 1;
[Hide] material_Water_look_environmentResponse_surfaceNormalVarianceToRoughness("water.materialFields.normalRoughness", Float) = 0;
[Hide] material_Water_look_oceanResponse_microDetailResponse_0_speedMetresPerSecond("water.materialFields.detailSpeed0", Float) = 0;
[Hide] material_Water_look_oceanResponse_microDetailResponse_0_strengthRatio("water.materialFields.detailStrength0", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_0_speedRatio("water.materialFields.detailSpeedRatio0", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_1_speedMetresPerSecond("water.materialFields.detailSpeed1", Float) = 100;
[Hide] material_Water_look_oceanResponse_microDetailResponse_1_strengthRatio("water.materialFields.detailStrength1", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_1_speedRatio("water.materialFields.detailSpeedRatio1", Float) = 1;
[Hide] material_Water_appearance_appearance_primaryColorClosure("water.materialFields.colorComposition", Enum(water.materialOptions.refracted-albedo-depth-ramp:1, water.materialOptions.stylized-depth-ramp:2, water.materialOptions.lit-scene-color-depth-ramp:3, water.materialOptions.scene-color-composite-depth-ramp:4)) = 4;
[Hide] material_Water_appearance_appearance_directionalHighlight_strength("water.materialFields.highlightStrength", Range(0, 64, 0.1)) = 5;
[Hide] material_Water_appearance_appearance_directionalHighlight_exponent("water.materialFields.highlightExponent", Range(1, 8196, 1)) = 616.9759999999997;
[Hide] material_Water_appearance_appearance_directionalHighlight_distortion("water.materialFields.highlightDistortion", Range(0, 2, 0.01)) = 0.702;
[Hide] material_Water_appearance_appearance_directionalHighlight_sharp("water.materialFields.sharpHighlight", Boolean) = false;
material_Water_appearance_appearance_depthResponse_terms_0_coefficientPerMeter("water.materialFields.depthResponse0", Range(0.001, 2, 0.001)) = 0.17;
material_Water_appearance_appearance_depthResponse_terms_1_coefficientPerMeter("water.materialFields.depthResponse1", Range(0.001, 20, 0.001)) = 4;
[Hide] material_Water_appearance_appearance_boundaryEffects_0_invert("water.materialFields.invertShoreline", Boolean) = true;
[Hide] material_Water_appearance_appearance_boundaryEffects_0_outputs_refractionSuppression("water.materialFields.shorelineRefraction", Range(0, 1, 0.01)) = 1;
[Hide] material_Water_appearance_appearance_refraction_normalSource("water.materialFields.refractionNormal", Enum(water.materialOptions.view-space-delta:0, water.materialOptions.tangent-space:1)) = 0;
[Hide] material_Water_appearance_appearance_refraction_validation("water.materialFields.refractionValidation", Enum(water.materialOptions.full-scene-depth:0, water.materialOptions.shifted-scene-depth:1, water.materialOptions.local-only-safe:2)) = 0;
[Hide] material_Water_appearance_appearance_composition("water.materialFields.composition", Enum(water.materialOptions.alpha-blend:0, water.materialOptions.precomposed-replace:1)) = 1;
[Hide] material_Water_appearance_featureFlags_externalNormal("water.materialFields.externalNormal", Boolean) = true;
[Hide] material_Water_appearance_featureFlags_depthTint("water.materialFields.depthTint", Boolean) = true;
[Hide] material_Water_appearance_featureFlags_coastalAlpha("water.materialFields.coastalAlpha", Boolean) = true;
[Hide] material_Water_appearance_featureFlags_contactFoam("water.materialFields.contactFoam", Boolean) = false;
[Hide] material_Water_appearance_featureFlags_directSpecular("water.materialFields.directSpecular", Boolean) = true;
[Hide] [RGB] material_Water_optics_profile_absorptionCoefficient("water.materialFields.absorption", Vector3) = (0, 0, 0);
[Hide] [Color] material_Water_optics_profile_scatteringColor("water.materialFields.scatteringColor", Vector3) = (0, 0, 0);
[Hide] material_Water_optics_profile_scatteringCoefficient("water.materialFields.scattering", Float) = 0;
[Hide] material_Water_optics_profile_maximumViewDistance("water.materialFields.viewDistance", Float) = 500;
[Hide] material_Water_optics_profile_indexOfRefraction("water.materialFields.indexOfRefraction", Range(1, 4, 0.001)) = 1.333;
[Hide] material_Water_optics_profile_maximumSurfaceOpticalDistance("water.materialFields.opticalDistance", Float) = 500;
[Hide] material_Water_optics_profile_refractionStrength("water.materialFields.refractionStrength", Range(0, 8, 0.01)) = 0.172;
[Hide] material_Water_optics_refractionEnabled("water.materialFields.opticalRefraction", Boolean) = true;
[Hide] material_Water_reflectionPolicy_policy_preferred("water.materialFields.reflectionPolicy", Enum(water.materialOptions.environment:0, water.materialOptions.ssr:1, water.materialOptions.analytic:2)) = 0;
[Hide] material_WaterReflectionFallback0("water.materialFields.reflectionFallback0", Enum(water.materialOptions.none:-1, water.materialOptions.environment:0, water.materialOptions.ssr:1, water.materialOptions.analytic:2)) = 2;
[Hide] material_WaterReflectionFallback1("water.materialFields.reflectionFallback1", Enum(water.materialOptions.none:-1, water.materialOptions.environment:0, water.materialOptions.ssr:1, water.materialOptions.analytic:2)) = -1;
[Hide] material_Water_renderState_depthWriteEnabled("water.materialFields.depthWrite", Boolean) = false;
[Hide] material_Water_renderState_queue("water.materialFields.renderQueue", Enum(water.materialOptions.opaque:0, water.materialOptions.alpha-test:1, water.materialOptions.transparent:2)) = 2;
[Hide] material_Water_renderState_priorityOffset("water.materialFields.priorityOffset", Float) = 0;
[Hide] material_Water_renderState_cullMode("water.materialFields.cullMode", Enum(water.materialOptions.off:0, water.materialOptions.front:1, water.materialOptions.back:2)) = 2;
[Hide] material_Water_renderState_blendMode("water.materialFields.blendMode", Enum(water.materialOptions.opaque:0, water.materialOptions.alpha:1, water.materialOptions.premultiplied-alpha:2, water.materialOptions.additive:3)) = 1;
}

} }

  SubShader "Default" {
    Pass "Forward" {
      VertexShader = vert;
      FragmentShader = frag;
      Bool material_DepthWriteEnabled;
      BlendState oceanBlend {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      DepthState oceanDepth { WriteEnabled = material_DepthWriteEnabled; CompareFunction = CompareFunction.LessEqual; }
      RasterState oceanRaster { CullMode = CullMode.Back; }
      BlendState = oceanBlend;
      DepthState = oceanDepth;
      RasterState = oceanRaster;
      RenderQueueType = Transparent;


      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"

#if defined(MATERIAL_OCEAN_CAMERA_FEATURES) || defined(CAMERA_ORTHOGRAPHIC)
      mat4 camera_ViewInvMat;
#endif
      vec4 scene_ElapsedTime;
      vec4 scene_SunlightColor;
      vec3 scene_SunlightDirection;
#ifdef MATERIAL_OCEAN_CAMERA_FEATURES
      highp sampler2D camera_DepthTexture;
      sampler2D camera_OpaqueTexture;
#endif
#ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      samplerCube material_ReflectionCubeTexture;
#endif
#ifndef WATER_ENVIRONMENT_REFLECTION_UNIFORMS_INCLUDED
#define WATER_ENVIRONMENT_REFLECTION_UNIFORMS_INCLUDED

      #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      vec4 material_EnvironmentReflectionParameters;
      float material_EnvironmentFallbackIntensity;
      float material_EnvironmentReflectionMaximumMip;
      #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
      vec4 material_EnvironmentReflectionProbePosition;
      vec4 material_EnvironmentReflectionBoxMinimum;
      vec4 material_EnvironmentReflectionBoxMaximum;
      #endif
      #ifdef MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION
      samplerCube material_SecondaryReflectionCubeTexture;
      vec4 material_SecondaryEnvironmentReflectionParameters;
      float material_SecondaryEnvironmentReflectionMaximumMip;
      #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
      vec4 material_SecondaryEnvironmentReflectionProbePosition;
      vec4 material_SecondaryEnvironmentReflectionBoxMinimum;
      vec4 material_SecondaryEnvironmentReflectionBoxMaximum;
      #endif
      float material_EnvironmentReflectionBlend;
      #endif
      #endif
      #ifdef MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION
      samplerCube material_LocalReflectionCubeTexture;
      vec4 material_LocalEnvironmentReflectionParameters;
      float material_LocalEnvironmentReflectionMaximumMip;
      vec4 material_LocalEnvironmentReflectionProbePosition;
      vec4 material_LocalEnvironmentReflectionBoxMinimum;
      vec4 material_LocalEnvironmentReflectionBoxMaximum;
      #endif

#endif

float material_IndexOfRefraction;
float material_ReflectionIntensity;
float material_Roughness;
#ifdef MATERIAL_OCEAN_FOAM
float material_OceanFoamIntensity;
#endif
#ifdef MATERIAL_WATER_REFRACTION
float material_RefractionStrength;
#endif

#ifndef WATER_SURFACE_APPEARANCE_V2_UNIFORMS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_UNIFORMS_INCLUDED
#ifdef MATERIAL_WATER_REFRACTION
      float material_AppearanceV2RefractionUvScale;
#endif
      float material_AppearanceV2MacroNormalStrength;
      float material_AppearanceV2DirectionalHighlightStrength;
      float material_AppearanceV2DirectionalHighlightExponent;
      float material_AppearanceV2DirectionalHighlightDistortion;
      float material_AppearanceV2DirectionalHighlightSharp;


      float material_AppearanceV2DepthMaximumOpacity;
      float material_AppearanceV2DepthCoefficient0;
      float material_AppearanceV2DepthCoefficient1;
      vec4 material_AppearanceV2DepthShallowColor;
      vec4 material_AppearanceV2DepthDeepColor;

      float material_AppearanceV2Boundary0Range;
      float material_AppearanceV2Boundary0RefractionSuppression;




#endif

#ifndef WATER_SURFACE_APPEARANCE_V2_FUNCTIONS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_FUNCTIONS_INCLUDED
#ifndef WATER_SURFACE_DEPTH_RESPONSE_INCLUDED
#define WATER_SURFACE_DEPTH_RESPONSE_INCLUDED



// Surface-normal depth uses the normalized physical macro normal; scrolling
// detail normals never affect the appearance depth field.

float waterSurfaceDerivedSceneRayDepth(
  float verticalDepth,
  vec3 macroNormalWS,
  vec3 viewDirectionWS
) {
  float projectionDenominator = abs(dot(normalize(viewDirectionWS), normalize(macroNormalWS)));
  return min(
    max(verticalDepth, 0.0) / max(projectionDenominator, 0.001),
    1000000.0
  );
}

// max(1-exp(-a), 1-exp(-b)) == 1-exp(-max(a,b)); one exp for one or two terms.
float waterSurfaceCompositeExponentialDensity(float firstScaledDepth, float secondScaledDepth) {
  return clamp(1.0 - exp(-max(max(firstScaledDepth, 0.0), max(secondScaledDepth, 0.0))), 0.0, 1.0);
}

#endif

#ifndef WATER_SURFACE_NORMAL_FUNCTIONS_INCLUDED
#define WATER_SURFACE_NORMAL_FUNCTIONS_INCLUDED







#endif

#endif

#ifndef WATER_SURFACE_AMBIENT_LIGHTING_UNIFORMS_INCLUDED
#define WATER_SURFACE_AMBIENT_LIGHTING_UNIFORMS_INCLUDED

      struct WaterSurfaceEnvironmentLight {
        vec3 diffuse;
        float mipMapLevel;
        float diffuseIntensity;
        float specularIntensity;
      };
      WaterSurfaceEnvironmentLight scene_EnvMapLight;
      #ifdef SCENE_USE_SH
        #ifdef SCENE_USE_REALTIME_SH
          #include "ShaderLibrary/Lighting/RealtimeSphericalHarmonics.glsl"
        #else
        vec3 scene_EnvSH[9];
        #endif
      #endif

#endif

#ifdef MATERIAL_OCEAN_SMOOTH_WAVES_TEXTURE
      sampler2D material_SmoothWavesTexture;
#endif
#ifdef MATERIAL_OCEAN_ROUGH_WAVES_TEXTURE
      sampler2D material_RoughWavesTexture;
#endif
#ifdef MATERIAL_OCEAN_CAUSTICS_TEXTURE
      sampler2D material_CausticsTexture;
#endif
#if defined(MATERIAL_OCEAN_FOAM) && defined(MATERIAL_OCEAN_FOAM_TEXTURE)
      sampler2D material_FoamTexture;
#endif
#ifdef MATERIAL_OCEAN_INTERSECTION_NOISE_TEXTURE
      sampler2D material_IntersectionNoiseTexture;
#endif
      sampler2D material_NearshoreTexture;
      vec4 material_NearshoreWorldToUv;
      vec4 material_NearshoreDecode;
      vec4 material_NearshoreOutsidePolicy;
      vec2 material_NearshoreCellSize;
      float material_WaterLevel;
      float material_SurfaceTimeOverride;
      float material_OceanBandlimitViewportHeight;
      vec2 material_OceanFarTransition;
      vec4 material_OceanWaveParameters;
      vec3 material_OceanWaveFadeAndTimeScale;
      vec4 material_OceanNormalParameters;
      vec4 material_OceanNormalMapping;
      float material_OceanNormalFadeEndDistance;
      vec4 material_OceanDeepColor;
      vec4 material_OceanHorizonColor;
      vec2 material_OceanFarReflectionFilter;
      float material_OceanReflectionNormalBlend;
#if defined(MATERIAL_OCEAN_FOAM) && defined(MATERIAL_OCEAN_FOAM_TEXTURE)
      vec4 material_OceanSurfaceFoamParameters;
      vec4 material_OceanSurfaceFoamMapping;
#endif
#ifdef MATERIAL_OCEAN_FOAM
      vec4 material_OceanSurfaceFoamColor;
      vec4 material_OceanIntersectionColor;
#endif
#ifdef MATERIAL_OCEAN_INTERSECTION_NOISE_TEXTURE
      vec4 material_OceanIntersectionParameters;
      vec4 material_OceanIntersectionMotion;
      float material_OceanIntersectionRippleStrength;
#endif
#ifdef MATERIAL_OCEAN_CAUSTICS_TEXTURE
      vec4 material_OceanCausticsParameters;
      vec4 material_OceanCausticsMotion;
#endif
      vec4 material_OceanTranslucencyParameters;
      float material_OceanTranslucencyCurvatureMask;
#ifndef WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#define WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
#include "ShaderLibrary/Common/Fog.glsl"
#endif

vec4 waterOceanApplySceneFog(vec4 color, vec3 positionVS) {
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
  return fog(color, positionVS);
#else
  return color;
#endif
}
#endif

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Lighting/VolumetricCloudShadow.glsl"

      struct Attributes { vec4 POSITION; vec2 TEXCOORD_0; };
      struct Varyings {
        vec3 worldPosition;
        vec3 macroNormalWS;
        vec3 tangentWS;
        vec3 positionVS;
        vec4 clipPosition;
        float waveOffsetY;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        float cloudShadow;
#endif
      };

#ifndef WATER_ENVIRONMENT_REFLECTION_INCLUDED
#define WATER_ENVIRONMENT_REFLECTION_INCLUDED

      #ifdef ENGINE_NO_SRGB
      vec3 waterEnvironmentSrgbToLinear(vec3 color) {
        vec3 low = color / 12.92;
        vec3 high = pow(max((color + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
        return mix(low, high, step(vec3(0.04045), color));
      }
      #endif

      #if (defined(MATERIAL_WATER_ENVIRONMENT_REFLECTION) && defined(MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION)) || defined(MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION)
      vec3 waterEnvironmentReflectionDirection(
        vec3 directionWS,
        vec3 positionWS,
        vec4 probePosition,
        vec3 boxMinimum,
        vec3 boxMaximum
      ) {
        if (probePosition.w < 0.5) {
          return directionWS;
        }
        vec3 directionSign = mix(
          vec3(-1.0),
          vec3(1.0),
          step(vec3(0.0), directionWS)
        );
        vec3 safeDirection = directionSign * max(abs(directionWS), vec3(0.000001));
        vec3 intersectingPlane = mix(
          boxMinimum,
          boxMaximum,
          step(vec3(0.0), directionWS)
        );
        vec3 intersectionDistances = (intersectingPlane - positionWS) / safeDirection;
        float nearestIntersection = min(
          intersectionDistances.x,
          min(intersectionDistances.y, intersectionDistances.z)
        );
        vec3 projectedDirection = positionWS
          + directionWS * max(nearestIntersection, 0.0)
          - probePosition.xyz;
        float projectedValid = step(0.00000001, dot(projectedDirection, projectedDirection));
        return mix(directionWS, projectedDirection, projectedValid);
      }
      #endif

      #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      vec3 sampleWaterDistantEnvironmentReflection(vec3 directionWS, vec3 positionWS, float roughness) {
        #ifdef MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION
          vec3 originalDirectionWS = directionWS;
        #endif
        #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
          directionWS = waterEnvironmentReflectionDirection(
            directionWS,
            positionWS,
            material_EnvironmentReflectionProbePosition,
            material_EnvironmentReflectionBoxMinimum.xyz,
            material_EnvironmentReflectionBoxMaximum.xyz
          );
        #endif
        vec2 rotation = material_EnvironmentReflectionParameters.xy;
        vec3 sampleDirection = vec3(
          rotation.x * directionWS.x + rotation.y * directionWS.z,
          directionWS.y,
          -rotation.y * directionWS.x + rotation.x * directionWS.z
        );
        float mipLevel = clamp(roughness, 0.0, 1.0)
          * max(material_EnvironmentReflectionMaximumMip, 0.0);
        #ifdef HAS_TEX_LOD
          vec3 reflectedRadiance = textureCubeLodEXT(
            material_ReflectionCubeTexture,
            sampleDirection,
            mipLevel
          ).rgb;
        #else
          vec3 reflectedRadiance = textureCube(
            material_ReflectionCubeTexture,
            sampleDirection,
            mipLevel
          ).rgb;
        #endif
        #ifdef ENGINE_NO_SRGB
          reflectedRadiance = mix(
            reflectedRadiance,
            waterEnvironmentSrgbToLinear(reflectedRadiance),
            step(0.5, material_EnvironmentReflectionParameters.w)
          );
        #endif
        reflectedRadiance *= max(material_EnvironmentReflectionParameters.z, 0.0);

        #ifdef MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION
          float secondaryWeight = clamp(material_EnvironmentReflectionBlend, 0.0, 1.0);
          if (secondaryWeight > 0.0) {
            #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
              vec3 secondaryDirection = waterEnvironmentReflectionDirection(
                originalDirectionWS,
                positionWS,
                material_SecondaryEnvironmentReflectionProbePosition,
                material_SecondaryEnvironmentReflectionBoxMinimum.xyz,
                material_SecondaryEnvironmentReflectionBoxMaximum.xyz
              );
            #else
              vec3 secondaryDirection = originalDirectionWS;
            #endif
            vec2 secondaryRotation = material_SecondaryEnvironmentReflectionParameters.xy;
            secondaryDirection = vec3(
              secondaryRotation.x * secondaryDirection.x + secondaryRotation.y * secondaryDirection.z,
              secondaryDirection.y,
              -secondaryRotation.y * secondaryDirection.x + secondaryRotation.x * secondaryDirection.z
            );
            float secondaryMipLevel = clamp(roughness, 0.0, 1.0)
              * max(material_SecondaryEnvironmentReflectionMaximumMip, 0.0);
            #ifdef HAS_TEX_LOD
              vec3 secondaryRadiance = textureCubeLodEXT(
                material_SecondaryReflectionCubeTexture,
                secondaryDirection,
                secondaryMipLevel
              ).rgb;
            #else
              vec3 secondaryRadiance = textureCube(
                material_SecondaryReflectionCubeTexture,
                secondaryDirection,
                secondaryMipLevel
              ).rgb;
            #endif
            #ifdef ENGINE_NO_SRGB
              secondaryRadiance = mix(
                secondaryRadiance,
                waterEnvironmentSrgbToLinear(secondaryRadiance),
                step(0.5, material_SecondaryEnvironmentReflectionParameters.w)
              );
            #endif
            secondaryRadiance *= max(material_SecondaryEnvironmentReflectionParameters.z, 0.0);
            reflectedRadiance = mix(reflectedRadiance, secondaryRadiance, secondaryWeight);
          }
        #endif
        return reflectedRadiance * max(material_EnvironmentFallbackIntensity, 0.0);
      }
      #endif

      #ifdef MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION
      float waterLocalEnvironmentWeight(vec3 positionWS) {
        if (material_LocalEnvironmentReflectionProbePosition.w < 0.5) {
          return 0.0;
        }
        vec3 distanceToBoundary = min(
          positionWS - material_LocalEnvironmentReflectionBoxMinimum.xyz,
          material_LocalEnvironmentReflectionBoxMaximum.xyz - positionWS
        );
        float nearestBoundary = min(distanceToBoundary.x, min(distanceToBoundary.y, distanceToBoundary.z));
        vec3 boxSize = max(
          material_LocalEnvironmentReflectionBoxMaximum.xyz
            - material_LocalEnvironmentReflectionBoxMinimum.xyz,
          vec3(0.001)
        );
        float fadeWidth = max(min(boxSize.x, min(boxSize.y, boxSize.z)) * 0.1, 0.001);
        return smoothstep(0.0, fadeWidth, nearestBoundary);
      }

      vec3 sampleWaterLocalEnvironmentReflection(vec3 directionWS, vec3 positionWS, float roughness) {
        directionWS = waterEnvironmentReflectionDirection(
          directionWS,
          positionWS,
          material_LocalEnvironmentReflectionProbePosition,
          material_LocalEnvironmentReflectionBoxMinimum.xyz,
          material_LocalEnvironmentReflectionBoxMaximum.xyz
        );
        vec2 rotation = material_LocalEnvironmentReflectionParameters.xy;
        vec3 sampleDirection = vec3(
          rotation.x * directionWS.x + rotation.y * directionWS.z,
          directionWS.y,
          -rotation.y * directionWS.x + rotation.x * directionWS.z
        );
        float mipLevel = clamp(roughness, 0.0, 1.0)
          * max(material_LocalEnvironmentReflectionMaximumMip, 0.0);
        #ifdef HAS_TEX_LOD
          vec3 reflectedRadiance = textureCubeLodEXT(
            material_LocalReflectionCubeTexture,
            sampleDirection,
            mipLevel
          ).rgb;
        #else
          vec3 reflectedRadiance = textureCube(
            material_LocalReflectionCubeTexture,
            sampleDirection,
            mipLevel
          ).rgb;
        #endif
        #ifdef ENGINE_NO_SRGB
          reflectedRadiance = mix(
            reflectedRadiance,
            waterEnvironmentSrgbToLinear(reflectedRadiance),
            step(0.5, material_LocalEnvironmentReflectionParameters.w)
          );
        #endif
        return reflectedRadiance * max(material_LocalEnvironmentReflectionParameters.z, 0.0);
      }
      #endif

#endif

#ifndef WATER_SURFACE_AMBIENT_LIGHTING_INCLUDED
#define WATER_SURFACE_AMBIENT_LIGHTING_INCLUDED

      const float WATER_SURFACE_AMBIENT_PI = 3.141592653589793;

      vec3 waterSurfaceAmbientDiffuseRadiance(vec3 normalWS) {
        vec3 ambientIrradiance = scene_EnvMapLight.diffuse * WATER_SURFACE_AMBIENT_PI;
        #ifdef SCENE_USE_SH
          #ifdef SCENE_USE_REALTIME_SH
          ambientIrradiance = getRealtimeLightProbeIrradiance(normalWS);
          #else
          ambientIrradiance = max(
            scene_EnvSH[0]
              + scene_EnvSH[1] * normalWS.y
              + scene_EnvSH[2] * normalWS.z
              + scene_EnvSH[3] * normalWS.x
              + scene_EnvSH[4] * (normalWS.y * normalWS.x)
              + scene_EnvSH[5] * (normalWS.y * normalWS.z)
              + scene_EnvSH[6] * (3.0 * normalWS.z * normalWS.z - 1.0)
              + scene_EnvSH[7] * (normalWS.z * normalWS.x)
              + scene_EnvSH[8] * (normalWS.x * normalWS.x - normalWS.y * normalWS.y),
            vec3(0.0)
          );
          #endif
        #endif
        return ambientIrradiance
          * max(scene_EnvMapLight.diffuseIntensity, 0.0)
          / WATER_SURFACE_AMBIENT_PI;
      }

#endif

#ifndef WATER_SPATIAL_FIELD_DECODE_INCLUDED
#define WATER_SPATIAL_FIELD_DECODE_INCLUDED

float waterSpatialFieldDecodeDepth(
  float encodedDepth,
  float maximumDepth
) {
  return encodedDepth * maximumDepth;
}

float waterSpatialFieldDecodeSignedDistance(
  float encodedDistance,
  float decodeScale,
  float decodeBias,
  float signedDistanceRange
) {
  return (encodedDistance * decodeScale + decodeBias)
    * signedDistanceRange;
}

#endif

#ifndef WATER_SURFACE_BRDF_INCLUDED
#define WATER_SURFACE_BRDF_INCLUDED

const float WATER_SURFACE_BRDF_MIN_PERCEPTUAL_ROUGHNESS =
  0.045;
const float WATER_SURFACE_BRDF_EPSILON = 0.000001;
const float WATER_SURFACE_BRDF_RECIPROCAL_PI =
  0.3183098861837907;
const float WATER_SURFACE_BRDF_PI = 3.141592653589793;




// Same split-sum DFG fit used by the engine PBR environment BRDF. Every
// reflected-radiance source (distant IBL, Local Probe, or SSR) passes
// through this once after confidence/validity composition.
vec2 waterSurfaceEnvironmentDfg(float perceptualRoughness, float dotNV) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = clamp(perceptualRoughness, 0.0, 1.0) * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * clamp(dotNV, 0.0, 1.0))) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}

vec3 waterSurfaceEnvironmentSpecularWeight(
  float f0,
  float perceptualRoughness,
  float dotNV
) {
  vec2 dfg = waterSurfaceEnvironmentDfg(perceptualRoughness, dotNV);
  return vec3(f0 * dfg.x + dfg.y);
}


// Mobile Lit environment term: perceptual roughness controls both the
// prefiltered probe mip and the F0-to-grazing interpolation (Pow4).

#endif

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
    mediump float localWeight = waterLocalEnvironmentWeight(positionWS);
    if (localWeight > 0.0) {
      mediump vec3 localRadiance = sampleWaterLocalEnvironmentReflection(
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

vec3 waterSurfaceResolveReflectionRadianceV2(
  vec3 analyticSample,
  vec3 environmentSample,
  float environmentValidity
) {
  vec3 environment = mix(
    analyticSample,
    environmentSample,
    clamp(environmentValidity, 0.0, 1.0)
  );
    return environment;
}

#endif

#ifndef WATER_SURFACE_BOUNDED_TRANSLUCENCY_INCLUDED
#define WATER_SURFACE_BOUNDED_TRANSLUCENCY_INCLUDED
// Optional artistic transmission lobe. Geometry supplies the normal and mask;
// lighting response is shared and enters FinalClosure before Fresnel and foam.
vec3 waterSurfaceBoundedTranslucency(
  vec3 tint, vec3 lightRadiance, vec3 lightDirection, vec3 viewDirection,
  vec3 normal, float backStrength, float incidentStrength, float exponent,
  float curvatureWeight, float visibility
) {
  float back = pow(max(dot(-viewDirection, lightDirection), 0.0), max(exponent, 1.0)) * max(backStrength, 0.0);
  float incident = max(dot(lightDirection, normal), 0.0) * max(incidentStrength, 0.0);
  float curvature = clamp(mix(1.0, dot(normal, -lightDirection), curvatureWeight), 0.0, 1.0);
  return max(tint, vec3(0.0)) * max(lightRadiance, vec3(0.0)) * (back + incident) * curvature * clamp(visibility, 0.0, 1.0);
}
#endif

#ifndef WATER_SURFACE_CLOSURE_INCLUDED
#define WATER_SURFACE_CLOSURE_INCLUDED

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



struct WaterSurfaceFinalClosureV2Input {
  mediump vec3 additionalTransmissionRadiance;
  mediump vec3 primarySceneColor;
  mediump vec3 surfaceColor;
  mediump vec3 depthColor;
  mediump float depthFactor;
  mediump vec3 diffuseLighting;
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
  mediump float coastalAlpha;
  mediump float coverage;
};

mediump vec4 waterSurfaceEvaluateFinalClosureV2(
  WaterSurfaceFinalClosureV2Input closure,
  mediump float foamColorWeight,
  mediump float depthOpacity
) {
  mediump float safeDepthFactor = clamp(closure.depthFactor, 0.0, 1.0);
  mediump vec3 safeDiffuseLighting = max(closure.diffuseLighting, vec3(0.0));
    vec3 color = mix(
      closure.surfaceColor,
      closure.depthColor,
      safeDepthFactor
    ) * safeDiffuseLighting;

  mediump vec3 boundaryContribution = closure.boundaryColor * safeDiffuseLighting;
    color += boundaryContribution;

    color += closure.additionalTransmissionRadiance;

  mediump vec3 reflectionBrdfWeight = waterSurfaceEnvironmentSpecularWeight(
    closure.fresnelF0,
    closure.perceptualRoughness,
    closure.normalDotView
  );
    mediump float transmissionFresnel = clamp(reflectionBrdfWeight.x, 0.0, 1.0);
  color *= mix(
    1.0,
    1.0 - transmissionFresnel,
    clamp(closure.transmissionFresnelWeight, 0.0, 1.0)
  );
  color += closure.reflectionRadiance
    * reflectionBrdfWeight
    * max(closure.reflectionIntensity, 0.0);
  color += closure.directSpecularRadiance;


  mediump vec3 litFoamColor = closure.foamColor * safeDiffuseLighting;
  color = mix(color, litFoamColor, clamp(foamColorWeight, 0.0, 1.0));

  mediump float safeCoverage = clamp(closure.coverage, 0.0, 1.0);
    mediump float sceneCompositeWeight = clamp(
      closure.depthFactor * clamp(depthOpacity, 0.0, 1.0) + foamColorWeight,
      0.0,
      1.0
    ) * safeCoverage;
    color = mix(closure.primarySceneColor, color, sceneCompositeWeight);

    mediump float alpha = clamp(closure.coastalAlpha, 0.0, 1.0) * safeCoverage;

    #ifndef MATERIAL_WATER_ALPHA_BLEND
      return vec4(color, 1.0);
    #else
      return vec4(color, clamp(alpha, 0.0, 1.0));
    #endif
}

// Existing backends retain their opaque depth colors unless they supply depth opacity.
mediump vec4 waterSurfaceEvaluateFinalClosureV2(WaterSurfaceFinalClosureV2Input closure, mediump float foamColorWeight) {
  return waterSurfaceEvaluateFinalClosureV2(closure, foamColorWeight, 1.0);
}

mediump vec4 waterSurfaceEvaluateFinalClosureV2(WaterSurfaceFinalClosureV2Input closure) {
  return waterSurfaceEvaluateFinalClosureV2(closure, closure.foamWeight);
}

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

#ifndef WATER_OCEAN_FAR_FIELD_INCLUDED
#define WATER_OCEAN_FAR_FIELD_INCLUDED

      vec3 oceanFarFieldSafeNormalize(
        vec3 value,
        vec3 fallbackValue
      ) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.00000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }

      #ifdef ENGINE_NO_SRGB
      vec3 oceanFarFieldSrgbToLinear(vec3 color) {
        vec3 low = color / 12.92;
        vec3 high = pow(max((color + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
        return mix(low, high, step(vec3(0.04045), color));
      }
      #endif

      // Reflecting a normal slope doubles its angular excursion. Preserve the
      // unresolved reflection cone with one prefiltered environment lookup.
      vec3 oceanFarReflectionDirection(vec3 viewDirection) {
        vec3 direction = reflect(-viewDirection, vec3(0.0, 1.0, 0.0));
        direction.y = sqrt(direction.y * direction.y + 4.0 * material_OceanFarReflectionFilter.y);
        return normalize(direction);
      }

      float oceanFarReflectionNormalDotView(vec3 viewDirection) {
        // For a symmetric Gaussian slope, E[max(slope, 0)] = sigma / sqrt(2*pi).
        // This bounded moment avoids treating the whole wave distribution as
        // a single positive RMS slope, which removes too much grazing reflection.
        float normalDotView = clamp(viewDirection.y, 0.0, 1.0);
        float positiveSlopeMeanSquared = material_OceanFarReflectionFilter.y * 0.159154943;
        return clamp(sqrt(normalDotView * normalDotView + positiveSlopeMeanSquared), 0.0, 1.0);
      }

      vec3 sampleOceanFarFieldReflection(vec3 analyticFallback, vec3 directionWS) {
        #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
          vec2 rotation = material_EnvironmentReflectionParameters.xy;
          vec3 sampleDirection = vec3(
            rotation.x * directionWS.x + rotation.y * directionWS.z,
            directionWS.y,
            -rotation.y * directionWS.x + rotation.x * directionWS.z
          );
          float mipLevel = clamp(material_OceanFarReflectionFilter.x, 0.0, 1.0)
            * max(material_EnvironmentReflectionMaximumMip, 0.0);
          #ifdef HAS_TEX_LOD
            vec3 reflectedRadiance = textureCubeLodEXT(
              material_ReflectionCubeTexture,
              sampleDirection,
              mipLevel
            ).rgb;
          #else
            vec3 reflectedRadiance = textureCube(
              material_ReflectionCubeTexture,
              sampleDirection,
              mipLevel
            ).rgb;
          #endif
          #ifdef ENGINE_NO_SRGB
            reflectedRadiance = mix(
              reflectedRadiance,
              oceanFarFieldSrgbToLinear(reflectedRadiance),
              step(0.5, material_EnvironmentReflectionParameters.w)
            );
          #endif
          return reflectedRadiance
            * max(material_EnvironmentReflectionParameters.z, 0.0)
            * max(material_EnvironmentFallbackIntensity, 0.0);
        #else
          return analyticFallback;
        #endif
      }

      // Scene-texture-free far closure: fully opaque deep-water limit with flat geometric normal
      // and rough environment sampling, mathematically equivalent to the shared V2 SceneColorCompositeDepthRamp closure.
      vec3 oceanFarFieldRadiance(vec3 worldPosition) {
        const vec3 surfaceNormal = vec3(0.0, 1.0, 0.0);
        vec3 viewDirection = oceanFarFieldSafeNormalize(
          camera_Position - worldPosition,
          surfaceNormal
        );
        float horizonBase = 1.0 - clamp(dot(viewDirection, surfaceNormal), 0.0, 1.0);
        float horizonPow2 = horizonBase * horizonBase;
        float horizonPow4 = horizonPow2 * horizonPow2;
        float horizonFactor = horizonPow4 * horizonPow4 * material_OceanHorizonColor.a;
        vec3 baseColor = mix(
          material_OceanDeepColor.rgb,
          material_OceanHorizonColor.rgb,
          horizonFactor
        );

        vec3 lightVector = -scene_SunlightDirection;
        float sunlightAvailable = step(0.00000001, dot(lightVector, lightVector));
        vec3 lightDirection = oceanFarFieldSafeNormalize(lightVector, surfaceNormal);
        vec3 sunlightColor = max(scene_SunlightColor.rgb, vec3(0.0)) * sunlightAvailable;
        vec3 diffuseLighting = waterSurfaceAmbientDiffuseRadiance(surfaceNormal)
          + sunlightColor * max(dot(surfaceNormal, lightDirection), 0.0);

        vec3 analyticReflection = waterSurfaceResolveAnalyticReflectionFallbackV2(
          1.0,
          material_OceanFarReflectionFilter.x,
          1.0
        );
        vec3 reflectionRadiance = sampleOceanFarFieldReflection(
          analyticReflection,
          oceanFarReflectionDirection(viewDirection)
        );
        float iorRatio = (material_IndexOfRefraction - 1.0) / (material_IndexOfRefraction + 1.0);
        float fresnelF0 = iorRatio * iorRatio;
        vec3 reflectionBrdfWeight = waterSurfaceEnvironmentSpecularWeight(
          fresnelF0,
          material_Roughness,
          oceanFarReflectionNormalDotView(viewDirection)
        );
        float transmissionFresnel = clamp(reflectionBrdfWeight.x, 0.0, 1.0);
        return baseColor * max(diffuseLighting, vec3(0.0)) * (1.0 - transmissionFresnel)
          + reflectionRadiance * reflectionBrdfWeight * max(material_ReflectionIntensity, 0.0);
      }

#endif



      vec3 safeNormalize3(vec3 value, vec3 fallbackValue) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.00000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }

#ifndef WATER_OCEAN_REFRACTION_0_INCLUDED
#define WATER_OCEAN_REFRACTION_0_INCLUDED

      #ifdef MATERIAL_OCEAN_CAMERA_FEATURES
      vec3 reconstructOpaquePositionWS(vec2 uv, float eyeDepth) {
        vec2 ndc = uv * 2.0 - 1.0;
        vec3 positionVS;
        #ifdef CAMERA_ORTHOGRAPHIC
          positionVS = vec3(
            ndc.x / camera_ProjMat[0][0],
            ndc.y / camera_ProjMat[1][1],
            -eyeDepth
          );
        #else
          positionVS = vec3(
            ndc.x * eyeDepth / camera_ProjMat[0][0],
            ndc.y * eyeDepth / camera_ProjMat[1][1],
            -eyeDepth
          );
        #endif
        return (camera_ViewInvMat * vec4(positionVS, 1.0)).xyz;
      }
      #endif

#endif

#ifndef WATER_OCEAN_SURFACE_DETAIL_0_INCLUDED
#define WATER_OCEAN_SURFACE_DETAIL_0_INCLUDED

      vec3 decodeNormalMap(vec3 encoded) {
        return safeNormalize3(encoded * 2.0 - 1.0, vec3(0.0, 0.0, 1.0));
      }

      vec3 blendNormalRnm(vec3 first, vec3 second) {
        return safeNormalize3(
          vec3(first.xy + second.xy, first.z * second.z - dot(first.xy, second.xy)),
          vec3(0.0, 0.0, 1.0)
        );
      }

#endif

#ifndef WATER_OCEAN_REFRACTION_1_INCLUDED
#define WATER_OCEAN_REFRACTION_1_INCLUDED

      #if defined(MATERIAL_OCEAN_CAMERA_FEATURES) && defined(MATERIAL_WATER_REFRACTION)
      float smoothstep01(float value) {
        float bounded = clamp(value, 0.0, 1.0);
        return bounded * bounded * (3.0 - 2.0 * bounded);
      }

      float screenEdgeMask(vec2 screenUv, float refractionLength) {
        float reciprocalLength = 1.0 / max(refractionLength, 0.000001);
        vec2 remapped = clamp(
          vec2(reciprocalLength) - abs(screenUv * 2.0 - 1.0) * reciprocalLength,
          vec2(0.0),
          vec2(1.0)
        );
        return smoothstep01(remapped.x) * smoothstep01(remapped.y);
      }

      vec2 physicalRefractionOffset(
        vec2 screenUv,
        vec3 cameraForwardWS,
        vec3 tangentWorldNormal,
        float strength
      ) {
        // An identical medium has no displacement, including the artistic edge fallback.
        if (material_IndexOfRefraction == 1.0) return vec2(0.0);
        vec3 physicalRefractionRayWS = refract(
          -cameraForwardWS,
          tangentWorldNormal,
          1.0 / material_IndexOfRefraction
        );
        vec3 physicalRefractionRayVS = mat3(camera_ViewMat) * physicalRefractionRayWS;
        float edgeMask = screenEdgeMask(screenUv, length(physicalRefractionRayVS.xy));
        vec2 normalFallback = tangentWorldNormal.xz * 0.5;
        return mix(normalFallback, physicalRefractionRayVS.xy, edgeMask) * strength;
      }

      float screenInterior(vec2 uv) {
        return step(0.001, uv.x) * step(uv.x, 0.999)
          * step(0.001, uv.y) * step(uv.y, 0.999);
      }
      #endif

#endif

#ifndef WATER_OCEAN_SURFACE_DETAIL_1_INCLUDED
#define WATER_OCEAN_SURFACE_DETAIL_1_INCLUDED

      vec4 packedUv(vec2 sourceUv, vec2 tiling, vec2 timeValue, float speed, float subTiling, float subSpeed) {
        vec2 baseSpeed = vec2(speed) * tiling;
        vec2 uv1 = sourceUv * tiling + timeValue * baseSpeed;
        vec2 tiling2 = tiling * subTiling;
        vec2 uv2 = sourceUv * tiling2 + timeValue * (speed * subSpeed * tiling2);
        return vec4(uv1, uv2);
      }

#endif

#ifndef WATER_CONNECTION_FUNCTIONS
#define WATER_CONNECTION_FUNCTIONS
#ifdef MATERIAL_WATER_CONNECTIONS
float material_WaterConnectionCount;
vec4 material_WaterConnectionFrames[4];
vec4 material_WaterConnectionRanges[4];
vec4 material_WaterConnectionBounds[4];
vec4 material_WaterConnectionShoreFields[4];
sampler2D material_WaterConnectionShoreAtlas;
#endif

// motion, SSR contribution, reserved (-1), coverage.
vec4 waterConnectionFacts(vec2 p) {
  vec4 result = vec4(1.0, 1.0, -1.0, 1.0);
#ifdef MATERIAL_WATER_CONNECTIONS
  for (int i = 0; i < 4; i++) {
    if (float(i) >= material_WaterConnectionCount) break;
    vec4 frame = material_WaterConnectionFrames[i];
    vec4 range = material_WaterConnectionRanges[i];
    vec2 delta = p - frame.xy;
    float along = dot(delta, frame.zw);
    float across = abs(dot(delta, vec2(frame.w, -frame.z)));
    vec4 bounds = material_WaterConnectionBounds[i];
    if (across <= range.x && p.x >= bounds.x && p.y >= bounds.y && p.x <= bounds.z && p.y <= bounds.w &&
      (along * range.z < 0.0 || (along == 0.0 && range.z < 0.0))) result.w = 0.0;
    if (abs(along) <= range.y && across <= range.x) {
      float weight = smoothstep(0.0, range.y, abs(along));
      result.x = min(result.x, weight);
      result.y = min(result.y, mix(1.0, weight, range.w));

    }
  }
#endif
  return result;
}
float waterConnectionShore(vec2 p, float original) {
  float result = original;
#ifdef MATERIAL_WATER_CONNECTIONS
  for (int i = 0; i < 4; i++) {
    if (float(i) >= material_WaterConnectionCount) break;
    vec4 field = material_WaterConnectionShoreFields[i];
    vec2 grid = (p - field.xy) * field.z;
    float edge = min(min(grid.x, grid.y), min(64.0 - grid.x, 64.0 - grid.y));
    if (edge <= 0.0) continue;
    vec2 uv = vec2((grid.x + 0.5) / 65.0, (grid.y + 0.5 + float(i) * 65.0) / 260.0);
    vec2 encoded = texture2D(material_WaterConnectionShoreAtlas, uv).rg;
    float shore = (dot(encoded, vec2(256.0, 1.0)) / 257.0 * 2.0 - 1.0) * 64.0;
    result = mix(result, shore, smoothstep(0.0, 4.0, edge));
  }
#endif
  return result;
}
#endif
#ifndef WATER_OCEAN_GEOMETRY_INCLUDED
#define WATER_OCEAN_GEOMETRY_INCLUDED

      float oceanMaximum4(vec4 value) {
        return max(max(value.x, value.y), max(value.z, value.w));
      }

      vec4 oceanGeometryWaveWavelength(vec4 frequency) {
        const float twoPi = 6.283185307179586;
        return vec4(twoPi) / max(frequency, vec4(0.0001));
      }

      float oceanGeometryEffectiveSamplingCellSize(float meshCellSize, float distanceToCamera) {
        float continuousCellSize = 2.0 + 2.0 * smoothstep(32.0, 48.0, distanceToCamera) + 4.0 * smoothstep(64.0, 80.0, distanceToCamera) + 8.0 * smoothstep(96.0, 112.0, distanceToCamera);
        return max(meshCellSize, continuousCellSize);
      }

      vec4 oceanGeometryWaveGridWeight(vec4 wavelength, float samplingCellSize) {
        vec4 samplesPerWavelength = wavelength / max(samplingCellSize, 0.0001);
        return smoothstep(
          vec4(2.0),
          vec4(4.0),
          samplesPerWavelength
        );
      }

      vec4 oceanGeometryWaveViewWeight(
        vec4 wavelength,
        vec4 directionAB,
        vec4 directionCD,
        float viewDistance,
        vec3 viewDirection,
        float projectedPixelsPerMetre,
        float grazingWeight
      ) {
        vec4 waveViewAlignment = abs(vec4(
          dot(directionAB.xy, viewDirection.xz),
          dot(directionAB.zw, viewDirection.xz),
          dot(directionCD.xy, viewDirection.xz),
          dot(directionCD.zw, viewDirection.xz)
        ));
        vec4 projectedDirectionScale = sqrt(max(
          vec4(1.0) - waveViewAlignment * waveViewAlignment,
          vec4(0.0)
        ));
        vec4 projectedPixelsPerWavelength = wavelength
          * projectedPixelsPerMetre
          * projectedDirectionScale;
        vec4 projectedPixelWeight = smoothstep(
          vec4(2.0),
          vec4(6.0),
          projectedPixelsPerWavelength
        );
        vec4 viewDistanceWavelengths = vec4(viewDistance) / wavelength;
        vec4 distanceWeight = vec4(1.0) - smoothstep(
          vec4(12.0),
          vec4(48.0),
          viewDistanceWavelengths
        );
        return projectedPixelWeight * distanceWeight * grazingWeight;
      }

      void applyWaveGroup(
        vec2 restXZ,
        vec4 amplitude,
        vec4 frequency,
        vec4 phase,
        vec4 steepness,
        vec4 directionAB,
        vec4 directionCD,
        vec4 waveBandlimitWeight,
        inout vec3 offset,
        inout vec3 normalSum
      ) {
        vec4 weightedAmplitude = amplitude * waveBandlimitWeight;
        float maximumAmplitude = max(
          max(abs(weightedAmplitude.x), abs(weightedAmplitude.y)),
          max(abs(weightedAmplitude.z), abs(weightedAmplitude.w))
        );
        if (maximumAmplitude > 0.0001) {
          vec4 angles = frequency * vec4(
            dot(directionAB.xy, restXZ),
            dot(directionAB.zw, restXZ),
            dot(directionCD.xy, restXZ),
            dot(directionCD.zw, restXZ)
          ) + phase;
          vec4 cosine = cos(angles);
          vec4 sine = sin(angles);
          vec4 horizontalAB = steepness.xxyy * directionAB * weightedAmplitude.xxyy;
          vec4 horizontalCD = steepness.zzww * directionCD * weightedAmplitude.zzww;
          offset += vec3(
            dot(cosine, vec4(horizontalAB.xz, horizontalCD.xz)),
            dot(sine, weightedAmplitude),
            dot(cosine, vec4(horizontalAB.yw, horizontalCD.yw))
          );

          vec4 normalAB = frequency.xxyy * weightedAmplitude.xxyy * directionAB;
          vec4 normalCD = frequency.zzww * weightedAmplitude.zzww * directionCD;
          vec3 groupNormal = vec3(0.0, 2.0, 0.0);
          groupNormal.x -= dot(cosine, vec4(normalAB.xz, normalCD.xz));
          groupNormal.z -= dot(cosine, vec4(normalAB.yw, normalCD.yw));
          // Keep the geometry normal independent of artistic shading strength.
          normalSum += normalize(groupNormal);
        }
      }

#endif


      Varyings vert(Attributes attributes) {
        Varyings output;
        vec4 worldPosition4 = renderer_ModelMat * attributes.POSITION;
        vec2 restXZ = worldPosition4.xz;
        vec3 restWorldPosition = vec3(restXZ.x, material_WaterLevel, restXZ.y);
        vec3 cameraVector = camera_Position - restWorldPosition;
        float viewDistance = max(length(cameraVector), 0.001);
        float distanceToCamera = distance(camera_Position.xz, restXZ);
        float fadeFactor = clamp(
          (material_OceanWaveFadeAndTimeScale.y - distanceToCamera)
            / max(material_OceanWaveFadeAndTimeScale.y - material_OceanWaveFadeAndTimeScale.x, 0.0001),
          0.0,
          1.0
        );
        fadeFactor *= 1.0 - smoothstep(
          material_OceanFarTransition.x,
          material_OceanFarTransition.y,
          viewDistance
        );
        float elapsedTime = material_SurfaceTimeOverride >= 0.0
          ? material_SurfaceTimeOverride
          : scene_ElapsedTime.x;
        vec2 sourceTime = vec2(-elapsedTime) * material_OceanWaveFadeAndTimeScale.z;
        vec4 phase = vec4(
          1.2 * sourceTime.x,
          1.375 * sourceTime.y,
          1.1 * sourceTime.x,
          1.0 * sourceTime.y
        ) * material_OceanWaveParameters.z;
        vec4 amplitude = vec4(0.3, 0.35, 0.25, 0.25);
        vec4 frequency = vec4(3.9000000000000004, 4.050000000000001, 3.75, 3.75)
          * max(1.0 - material_OceanWaveParameters.y, 0.001);
        vec4 steepness = vec4(36.0) * material_OceanWaveParameters.w;
        vec4 directionAB = vec4(-0.3, -0.85, -0.85, -0.25);
        vec4 directionCD = vec4(-0.1, -0.9, 0.5, 0.5);
        vec3 offset = vec3(0.0);
        vec3 normalSum = vec3(0.0);
        vec4 waveBandlimitWeight = vec4(0.0);
        vec4 waveWavelength = oceanGeometryWaveWavelength(frequency);
        float samplingCellSize = oceanGeometryEffectiveSamplingCellSize(attributes.TEXCOORD_0.x, distanceToCamera);
        vec4 waveGridWeight = oceanGeometryWaveGridWeight(waveWavelength, samplingCellSize);

        // Preserve Ocean's inclusive i <= WaveCount loop and cumulative fade/frequency mutation.
        if (fadeFactor > 0.0001 && oceanMaximum4(waveGridWeight) > 0.0) {
          vec3 viewDirection = cameraVector / viewDistance;
          float grazingWeight = smoothstep(
            0.035,
            0.14,
            abs(viewDirection.y)
          );
          if (grazingWeight > 0.0001) {
            float projectedPixelsPerMetre = 0.5
              * max(material_OceanBandlimitViewportHeight, 1.0)
              * abs(camera_ProjMat[1][1]);
            #ifndef CAMERA_ORTHOGRAPHIC
              projectedPixelsPerMetre /= viewDistance;
            #endif
#ifndef WATER_OCEAN_WAVE_SPECTRUM_INCLUDED
#define WATER_OCEAN_WAVE_SPECTRUM_INCLUDED

          // Three inclusive spectrum groups, each evaluating four wave lanes.
          // Frequencies increase monotonically across groups, so once a group's
          // waveGridWeight reaches zero all higher-frequency groups are zero too.
          amplitude *= fadeFactor;
          waveBandlimitWeight = waveGridWeight * oceanGeometryWaveViewWeight(
            waveWavelength,
            directionAB,
            directionCD,
            viewDistance,
            viewDirection,
            projectedPixelsPerMetre,
            grazingWeight
          );
          applyWaveGroup(
            restXZ,
            amplitude,
            frequency,
            phase,
            steepness,
            directionAB,
            directionCD,
            waveBandlimitWeight,
            offset,
            normalSum
          );

          frequency *= 1.5;
          waveWavelength = oceanGeometryWaveWavelength(frequency);
          waveGridWeight = oceanGeometryWaveGridWeight(waveWavelength, samplingCellSize);
          amplitude *= fadeFactor;
          if (oceanMaximum4(waveGridWeight) > 0.0) {
            waveBandlimitWeight = waveGridWeight * oceanGeometryWaveViewWeight(
              waveWavelength,
              directionAB,
              directionCD,
              viewDistance,
              viewDirection,
              projectedPixelsPerMetre,
              grazingWeight
            );
            applyWaveGroup(
              restXZ,
              amplitude,
              frequency,
              phase,
              steepness,
              directionAB,
              directionCD,
              waveBandlimitWeight,
              offset,
              normalSum
            );

            frequency *= 2.0;
            waveWavelength = oceanGeometryWaveWavelength(frequency);
            waveGridWeight = oceanGeometryWaveGridWeight(waveWavelength, samplingCellSize);
            amplitude *= fadeFactor;
            if (oceanMaximum4(waveGridWeight) > 0.0) {
              waveBandlimitWeight = waveGridWeight * oceanGeometryWaveViewWeight(
                waveWavelength,
                directionAB,
                directionCD,
                viewDistance,
                viewDirection,
                projectedPixelsPerMetre,
                grazingWeight
              );
              applyWaveGroup(
                restXZ,
                amplitude,
                frequency,
                phase,
                steepness,
                directionAB,
                directionCD,
                waveBandlimitWeight,
                offset,
                normalSum
              );
            }
          }

#endif

          }
        }

        offset.y /= 2.0;
        offset.xz *= 0.01 * material_OceanWaveParameters.x;
        offset.y *= material_OceanWaveParameters.x;
        vec4 vertConnectionFacts = waterConnectionFacts(worldPosition4.xz);
        offset *= vertConnectionFacts.x;
        worldPosition4.xyz += offset;
        worldPosition4.y += material_WaterLevel;
        vec3 rawMacroNormal = safeNormalize3(normalSum, vec3(0.0, 1.0, 0.0));
        vec3 macroNormal = safeNormalize3(
          mix(vec3(0.0, 1.0, 0.0), rawMacroNormal, vertConnectionFacts.x),
          vec3(0.0, 1.0, 0.0)
        );
        vec3 tangent = safeNormalize3(vec3(1.0, -macroNormal.x / max(macroNormal.y, 0.05), 0.0), vec3(1.0, 0.0, 0.0));
        output.worldPosition = worldPosition4.xyz;
        output.macroNormalWS = macroNormal;
        output.tangentWS = tangent;
        output.positionVS = (camera_ViewMat * worldPosition4).xyz;
        output.clipPosition = camera_VPMat * worldPosition4;
        output.waveOffsetY = offset.y;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        output.cloudShadow = sampleVolumetricCloudShadow(worldPosition4.xyz);
#endif
        gl_Position = output.clipPosition;
        return output;
      }

#ifndef WATER_OCEAN_SURFACE_DETAIL_2_INCLUDED
#define WATER_OCEAN_SURFACE_DETAIL_2_INCLUDED

      vec3 sampleDetailNormal(vec2 worldXZ, float pixelDistance, float elapsedTime) {
        #if !defined(MATERIAL_OCEAN_SMOOTH_WAVES_TEXTURE) && !defined(MATERIAL_OCEAN_ROUGH_WAVES_TEXTURE)
          return vec3(0.0, 0.0, 1.0);
        #else
          vec2 timeValue = vec2(-elapsedTime) * material_OceanWaveFadeAndTimeScale.z;
          float fadeFactor = clamp(
            (material_OceanNormalFadeEndDistance - pixelDistance)
              / max(material_OceanNormalFadeEndDistance - material_OceanNormalMapping.w, 0.0001),
            0.0,
            1.0
          );
          vec3 nearNormal = vec3(0.0, 0.0, 1.0);
          if (fadeFactor > 0.001) {
            #ifdef MATERIAL_OCEAN_SMOOTH_WAVES_TEXTURE
              vec4 nearUv = packedUv(
                worldXZ,
                material_OceanNormalMapping.xy,
                timeValue,
                material_OceanNormalParameters.z,
                material_OceanNormalParameters.y,
                material_OceanNormalParameters.w
              );
              vec3 nearA = decodeNormalMap(texture2D(material_SmoothWavesTexture, nearUv.xy).rgb);
              vec3 nearB = decodeNormalMap(texture2D(material_SmoothWavesTexture, nearUv.zw).rgb);
              nearNormal = blendNormalRnm(nearA, nearB);
            #endif
            if (fadeFactor >= 0.999) {
              return nearNormal;
            }
          }
          vec3 farNormal = vec3(0.0, 0.0, 1.0);
          #ifdef MATERIAL_OCEAN_ROUGH_WAVES_TEXTURE
            vec4 farUv = packedUv(
              worldXZ,
              vec2(material_OceanNormalMapping.z),
              timeValue,
              material_OceanNormalParameters.z * 0.5,
              0.5,
              0.15
            );
            vec3 farA = decodeNormalMap(texture2D(material_RoughWavesTexture, farUv.xy).rgb);
            vec3 farB = decodeNormalMap(texture2D(material_RoughWavesTexture, farUv.zw).rgb);
            farNormal = blendNormalRnm(farA, farB);
          #endif
          if (fadeFactor <= 0.001) {
            return farNormal;
          }
          return safeNormalize3(mix(farNormal, nearNormal, fadeFactor), vec3(0.0, 0.0, 1.0));
        #endif
      }

#endif



      void frag(Varyings input) {
        vec4 connectionFacts = waterConnectionFacts(input.worldPosition.xz);
        if (connectionFacts.w < 0.5) discard;
        vec2 nearshoreUv = input.worldPosition.xz * material_NearshoreWorldToUv.xy
          + material_NearshoreWorldToUv.zw;
        vec4 outsideEdges = vec4(
          1.0 - step(0.0, nearshoreUv.x),
          step(1.000001, nearshoreUv.x),
          1.0 - step(0.0, nearshoreUv.y),
          step(1.000001, nearshoreUv.y)
        );
        float outsideAtlas = max(max(outsideEdges.x, outsideEdges.y), max(outsideEdges.z, outsideEdges.w));
        float outsideWet = mix(1.0, material_NearshoreOutsidePolicy.x, outsideEdges.x)
          * mix(1.0, material_NearshoreOutsidePolicy.y, outsideEdges.y)
          * mix(1.0, material_NearshoreOutsidePolicy.z, outsideEdges.z)
          * mix(1.0, material_NearshoreOutsidePolicy.w, outsideEdges.w);
        float verticalDepth = max(material_NearshoreDecode.x, 0.0001) * outsideWet;
        float shoreDistance = mix(-material_NearshoreDecode.y, material_NearshoreDecode.y, outsideWet);
        if (outsideAtlas < 0.5) {
          vec2 clampedNearshoreUv = clamp(nearshoreUv, vec2(0.0), vec2(1.0));
          #ifdef GRAPHICS_API_WEBGL2
            vec4 nearshoreSample = textureLod(material_NearshoreTexture, clampedNearshoreUv, 0.0);
          #else
            #ifdef HAS_TEX_LOD
              vec4 nearshoreSample = texture2DLodEXT(material_NearshoreTexture, clampedNearshoreUv, 0.0);
            #else
              vec4 nearshoreSample = texture2D(material_NearshoreTexture, clampedNearshoreUv);
            #endif
          #endif
          verticalDepth = waterSpatialFieldDecodeDepth(
            nearshoreSample.b,
            max(material_NearshoreDecode.x, 0.0001)
          );
          shoreDistance = waterSpatialFieldDecodeSignedDistance(
            nearshoreSample.a,
            2.0078740157480315,
            -1.0078740157480315,
            material_NearshoreDecode.y
          );
        }
        float shoreAntialias = max(
          max(material_NearshoreCellSize.x, material_NearshoreCellSize.y) * 0.42,
          max(fwidth(shoreDistance) * 1.25, material_NearshoreDecode.y * (2.0 / 255.0))
        );
        shoreDistance = waterConnectionShore(input.worldPosition.xz, shoreDistance);
        float atlasCoverage = smoothstep(-shoreAntialias, shoreAntialias, shoreDistance);
        float coverage = mix(atlasCoverage, outsideWet, outsideAtlas);
        if (coverage <= 0.001) discard;

#ifndef WATER_OCEAN_GEOMETRY_BRIDGE_INCLUDED
#define WATER_OCEAN_GEOMETRY_BRIDGE_INCLUDED

vec3 waterSurface_positionWS = input.worldPosition;
vec3 waterSurface_macroNormalWS = input.macroNormalWS;
vec3 waterSurface_tangentWS = input.tangentWS;
vec3 waterSurface_bitangentWS = normalize(cross(input.macroNormalWS, input.tangentWS));
vec2 waterSurface_meshUv = nearshoreUv;
vec2 waterSurface_flowWS = vec2(0.0);
float waterSurface_coverage = coverage;
float waterSurface_verticalDepth = verticalDepth;
float waterSurface_horizontalShoreDistance = shoreDistance;
float waterSurface_obstacleContact = 0.0;
float waterSurface_waveCrest = max(input.waveOffsetY, 0.0);

#endif

        float pixelDistance = distance(camera_Position, input.worldPosition);
        float farFieldWeight = smoothstep(
          material_OceanFarTransition.x,
          material_OceanFarTransition.y,
          pixelDistance
        );
        if (
          farFieldWeight >= 0.999
        ) {
          vec3 farFieldColor = oceanFarFieldRadiance(input.worldPosition);
#if SCENE_FOG_MODE != 0
        {
          farFieldColor = waterOceanApplySceneFog(
            vec4(farFieldColor, 1.0),
            input.positionVS
          ).rgb;
        }
#endif

          vec4 farWaterClosure = vec4(farFieldColor, coverage);
gl_FragColor = waterSurfaceOutputWithPick(farWaterClosure);
        } else {
          float elapsedTime = material_SurfaceTimeOverride >= 0.0
          ? material_SurfaceTimeOverride
          : scene_ElapsedTime.x;
        vec3 macroNormal = waterSurfaceAmplifyMacroNormalSlopes(waterSurface_macroNormalWS, material_AppearanceV2MacroNormalStrength);
        // Rebuild the detail frame around the shading normal after slope amplification.
        vec3 tangent = safeNormalize3(
          input.tangentWS - macroNormal * dot(input.tangentWS, macroNormal),
          vec3(1.0, 0.0, 0.0)
        );
        vec3 bitangent = safeNormalize3(cross(macroNormal, tangent), vec3(0.0, 0.0, 1.0));
        vec3 tangentNormal = sampleDetailNormal(input.worldPosition.xz, pixelDistance, elapsedTime);
        vec3 detailNormal = safeNormalize3(
          tangent * tangentNormal.x + bitangent * tangentNormal.y + macroNormal * tangentNormal.z,
          macroNormal
        );
        vec3 viewDirection = safeNormalize3(camera_Position - input.worldPosition, vec3(0.0, 1.0, 0.0));
        vec2 screenUv = input.clipPosition.xy / input.clipPosition.w * 0.5 + 0.5;
        float surfaceEyeDepth = -input.positionVS.z;
        float centeredDepthRaw = 1.0;
        float centeredEyeDepth = surfaceEyeDepth;
        float centeredDepthAvailable = 0.0;
        float centeredViewDepth = 0.0;
#ifdef MATERIAL_OCEAN_CAMERA_FEATURES
        centeredDepthRaw = texture2D(camera_DepthTexture, screenUv).r;
        centeredEyeDepth = remapDepthBufferEyeDepth(centeredDepthRaw);
        centeredDepthAvailable = step(surfaceEyeDepth + 0.0001, centeredEyeDepth)
          * step(centeredDepthRaw, 0.999999);
        centeredViewDepth = max(centeredEyeDepth - surfaceEyeDepth, 0.0) * centeredDepthAvailable;
#endif

        detailNormal = safeNormalize3(
          mix(vec3(0.0, 1.0, 0.0), detailNormal, connectionFacts.x),
          vec3(0.0, 1.0, 0.0)
        );
        float sceneRayEyeScale = surfaceEyeDepth / max(pixelDistance, 0.001);
        vec3 fieldViewDirection = viewDirection;
        #ifdef CAMERA_ORTHOGRAPHIC
          vec3 orthoCameraForwardWS = safeNormalize3(
            -camera_ViewInvMat[2].xyz,
            safeNormalize3(input.worldPosition - camera_Position, vec3(0.0, 0.0, -1.0))
          );
          sceneRayEyeScale = 1.0;
          fieldViewDirection = orthoCameraForwardWS;
        #endif

        // Deep open water (>= 6m conservative depth and optically opaque density >= 99.3%)
        // skips displaced depth, scene opaque read, and inverse-view reconstruction while
        // preserving grazing shallow-beach refraction, clear-water tuning, and submerged rocks/props.
        float effectiveDeepDepth = centeredDepthAvailable > 0.5
          ? min(centeredViewDepth, verticalDepth)
          : verticalDepth;
        float deepOpticalExponent = effectiveDeepDepth * max(
          max(material_AppearanceV2DepthCoefficient0, 0.0),
          max(material_AppearanceV2DepthCoefficient1, 0.0)
        );
        bool deepOpaqueWater = material_AppearanceV2DepthDeepColor.a >= 0.95
          && effectiveDeepDepth >= 6.0
          && deepOpticalExponent >= 5.0
          && coverage >= 0.999;
        float refractionValidity = 0.0;
        vec3 centeredSceneColor = vec3(0.0);
        vec3 refractedSceneColor = vec3(0.0);
        float viewDepth = effectiveDeepDepth;
        float sceneRayDepth = centeredDepthAvailable > 0.5
          ? effectiveDeepDepth / max(sceneRayEyeScale, 0.001)
          : waterSurfaceDerivedSceneRayDepth(effectiveDeepDepth, waterSurface_macroNormalWS, fieldViewDirection);
        vec3 opaquePosition = input.worldPosition - vec3(0.0, effectiveDeepDepth, 0.0);
        float surfaceNormalDepth = effectiveDeepDepth;
        float seabedDepthAvailable = 1.0;
#ifdef MATERIAL_OCEAN_CAMERA_FEATURES
        if (!deepOpaqueWater) {
          #ifdef MATERIAL_WATER_REFRACTION
            vec3 cameraForwardWS = safeNormalize3(
              -camera_ViewInvMat[2].xyz,
              safeNormalize3(input.worldPosition - camera_Position, vec3(0.0, 0.0, -1.0))
            );
            vec2 refractionOffset = physicalRefractionOffset(
              screenUv,
              cameraForwardWS,
              detailNormal,
              material_RefractionStrength * material_AppearanceV2RefractionUvScale
            ) / max(abs(input.clipPosition.w), 1.0);
            vec2 requestedDisplacedUv = screenUv + refractionOffset;
            float refractionScreenInterior = screenInterior(requestedDisplacedUv);
            float requestedDisplacedDepthRaw = (refractionScreenInterior > 0.5 && dot(refractionOffset, refractionOffset) > 1e-10)
              ? texture2D(camera_DepthTexture, requestedDisplacedUv).r
              : centeredDepthRaw;
            float requestedDisplacedEyeDepth = remapDepthBufferEyeDepth(requestedDisplacedDepthRaw);
            refractionValidity = refractionScreenInterior
              * step(surfaceEyeDepth + 0.0001, requestedDisplacedEyeDepth)
              * step(requestedDisplacedDepthRaw, 0.999999);
            refractionOffset *= refractionValidity;
            vec2 displacedUv = screenUv + refractionOffset;
            float displacedDepthRaw = mix(centeredDepthRaw, requestedDisplacedDepthRaw, refractionValidity);
            float displacedEyeDepth = remapDepthBufferEyeDepth(displacedDepthRaw);
            float displacedDepthAvailable = step(surfaceEyeDepth + 0.0001, displacedEyeDepth)
              * step(displacedDepthRaw, 0.999999);
            if (refractionValidity > 0.9999) {
              refractedSceneColor = texture2D(camera_OpaqueTexture, displacedUv).rgb;
              centeredSceneColor = refractedSceneColor;
            } else {
              centeredSceneColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
              refractedSceneColor = refractionValidity > 0.001
                ? texture2D(camera_OpaqueTexture, displacedUv).rgb
                : centeredSceneColor;
            }
          #else
            vec2 displacedUv = screenUv;
            float displacedEyeDepth = centeredEyeDepth;
            float displacedDepthAvailable = centeredDepthAvailable;
            centeredSceneColor = texture2D(camera_OpaqueTexture, screenUv).rgb;
            refractedSceneColor = centeredSceneColor;
          #endif
          seabedDepthAvailable = max(centeredDepthAvailable, displacedDepthAvailable);
          float fallbackViewDepth = mix(verticalDepth, centeredViewDepth, centeredDepthAvailable);
          viewDepth = mix(
            fallbackViewDepth,
            max(displacedEyeDepth - surfaceEyeDepth, 0.0),
            displacedDepthAvailable
          );
          float fallbackRayDistance = waterSurfaceDerivedSceneRayDepth(verticalDepth, waterSurface_macroNormalWS, fieldViewDirection);
          sceneRayDepth = mix(fallbackRayDistance, viewDepth / max(sceneRayEyeScale, 0.001), max(centeredDepthAvailable, displacedDepthAvailable));
          opaquePosition = displacedDepthAvailable > 0.5
            ? reconstructOpaquePositionWS(displacedUv, displacedEyeDepth)
            : (centeredDepthAvailable > 0.5
              ? reconstructOpaquePositionWS(screenUv, centeredEyeDepth)
              : input.worldPosition - vec3(0.0, verticalDepth, 0.0));
          float exactSurfaceNormalDepth = abs(dot(
            input.worldPosition - opaquePosition,
            normalize(waterSurface_macroNormalWS)
          ));
          float sampledSurfaceNormalDepth = mix(
            verticalDepth,
            exactSurfaceNormalDepth,
            max(centeredDepthAvailable, displacedDepthAvailable)
          );
          float grazingBase = 1.0 - clamp(dot(viewDirection, waterSurface_macroNormalWS), 0.0, 1.0);
          float g2 = grazingBase * grazingBase;
          float g4 = g2 * g2;
          float g8 = g4 * g4;
          float g16 = g8 * g8;
          float g32 = g16 * g16;
          float grazingCorrection = g32 * g32;
          surfaceNormalDepth = mix(sampledSurfaceNormalDepth, viewDepth, grazingCorrection);
        }
#endif

        float centeredDepthBehind = smoothstep(0.03, 0.22, centeredViewDepth);
#ifndef WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECTS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECTS_INCLUDED
        mediump float contactFoamMask = 0.0;
        mediump float appearanceCoastalAlpha = 1.0;
        mediump vec3 appearanceBoundaryColor = vec3(0.0);
        mediump vec3 appearanceBoundaryAlbedo = vec3(0.0);
        mediump float appearanceBoundaryAlbedoWeight = 0.0;
        mediump float appearanceBoundaryRoughness = 0.0;
        mediump float appearanceBoundaryRefractionSuppression = 0.0;
#ifndef WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECT_0_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECT_0_INCLUDED
        float appearanceBoundaryField0 = waterSurface_horizontalShoreDistance;
        float appearanceBoundaryRawNormalized0 = appearanceBoundaryField0
          / max(material_AppearanceV2Boundary0Range, 0.0001);
        mediump float appearanceBoundaryNormalized0 = clamp(
          appearanceBoundaryRawNormalized0,
          0.0,
          1.0
        );
        mediump float appearanceBoundaryMask0 = smoothstep(0.0, 1.0, appearanceBoundaryNormalized0);
        appearanceBoundaryMask0 = 1.0 - appearanceBoundaryMask0;


        appearanceBoundaryRefractionSuppression = max(
          appearanceBoundaryRefractionSuppression,
          appearanceBoundaryMask0
            * material_AppearanceV2Boundary0RefractionSuppression
            * 1.0
        );
#endif

        mediump float effectiveSurfaceRoughness = clamp(
          material_Roughness + appearanceBoundaryRoughness,
          0.045,
          1.0
        );
#endif

#ifndef WATER_SURFACE_APPEARANCE_V2_DEPTH_RESPONSE_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_DEPTH_RESPONSE_INCLUDED
        float appearanceDepthTerm0 = max(viewDepth, 0.0)
          * material_AppearanceV2DepthCoefficient0;
        float appearanceDepthTerm1 = max(surfaceNormalDepth, 0.0)
          * material_AppearanceV2DepthCoefficient1;
        float appearanceDepthTintFactor = waterSurfaceCompositeExponentialDensity(
          appearanceDepthTerm0,
          appearanceDepthTerm1
        );
        vec3 appearanceDepthShallowColor = material_AppearanceV2DepthShallowColor.rgb;
        vec3 appearanceDepthTintColor = material_AppearanceV2DepthDeepColor.rgb;
        appearanceDepthTintColor = appearanceDepthTintColor * (1.0 - appearanceBoundaryAlbedoWeight) + appearanceBoundaryAlbedo;
        appearanceDepthTintFactor = clamp(appearanceDepthTintFactor + appearanceBoundaryAlbedoWeight, 0.0, 1.0);
#endif

        float waterDensity = appearanceDepthTintFactor;
        vec4 baseColor = mix(material_AppearanceV2DepthShallowColor, material_AppearanceV2DepthDeepColor, waterDensity);
        float waterFog = waterDensity * baseColor.a;

        vec2 offsetVector = clamp(vec2(input.waveOffsetY) + detailNormal.xz, vec2(0.0), vec2(1.0));
        float intersection = 0.0;
#ifdef MATERIAL_OCEAN_INTERSECTION_NOISE_TEXTURE
        if (material_OceanIntersectionParameters.x > 0.0) {
          float verticalIntersectionGradient = deepOpaqueWater
            ? 0.0
            : (1.0 - clamp(exp(surfaceNormalDepth) / material_OceanIntersectionParameters.y, 0.0, 1.0));
          float shoreIntersectionGradient = appearanceBoundaryMask0;
          float intersectionGradient = max(verticalIntersectionGradient, shoreIntersectionGradient) * coverage;
          float intersectionDistance = clamp(
            intersectionGradient / material_OceanIntersectionParameters.z,
            0.0,
            1.0
          );
          if (intersectionDistance > 0.0) {
            vec2 intersectionTime = vec2(-elapsedTime) * material_OceanIntersectionMotion.x;
            vec2 intersectionUv = (
              input.worldPosition.xz + offsetVector * material_OceanIntersectionMotion.z
            ) * material_OceanIntersectionParameters.w + intersectionTime;
            float intersectionNoise = texture2D(material_IntersectionNoiseTexture, intersectionUv).r;
            float intersectionSine = sin(
              intersectionTime.y * 10.0 - intersectionGradient * material_OceanIntersectionMotion.w
            ) * material_OceanIntersectionRippleStrength;
            intersectionNoise = clamp(
              (intersectionNoise + intersectionSine) * intersectionDistance + intersectionDistance,
              0.0,
              1.0
            );
            intersection = step(material_OceanIntersectionMotion.y, intersectionNoise)
              * coverage * material_OceanIntersectionParameters.x;
          } else if (material_OceanIntersectionMotion.y <= 0.0) {
            intersection = coverage * material_OceanIntersectionParameters.x;
          }
        }
#endif

        // Non-River Ocean keeps water.slope at zero; vertex alpha is absent on this generated mesh.
        // Smoothly fade surface foam before the far-field transition and skip both texture fetches once faded.
        float surfaceFoam = 0.0;
#if defined(MATERIAL_OCEAN_FOAM) && defined(MATERIAL_OCEAN_FOAM_TEXTURE)
        float foamDistanceFade = 1.0 - smoothstep(64.0, material_OceanFarTransition.x, pixelDistance);
        if (material_OceanSurfaceFoamParameters.x > 0.0 && foamDistanceFade > 0.001) {
          float baseFoam = clamp(material_OceanSurfaceFoamParameters.y, 0.0, 1.0);
          float foamMask = clamp(1.0 - baseFoam, 0.0, 1.0);
          vec4 foamUv = packedUv(
            input.worldPosition.xz + offsetVector * material_OceanSurfaceFoamMapping.y,
            material_OceanSurfaceFoamMapping.zw,
            vec2(-elapsedTime),
            material_OceanSurfaceFoamParameters.w,
            material_OceanSurfaceFoamParameters.z,
            material_OceanSurfaceFoamMapping.x
          );
          float foamTexture = clamp(
            texture2D(material_FoamTexture, foamUv.xy).r
              + texture2D(material_FoamTexture, foamUv.zw).r,
            0.0,
            1.0
          );
          surfaceFoam = smoothstep(foamMask, foamMask + 1.0, foamTexture)
            * material_OceanSurfaceFoamColor.a * material_OceanSurfaceFoamParameters.x * foamDistanceFade;
        }
#endif
        float flattening = clamp(max(intersection, surfaceFoam), 0.0, 1.0);
        detailNormal = safeNormalize3(mix(detailNormal, macroNormal, flattening), macroNormal);

        float horizonBase = 1.0 - clamp(dot(viewDirection, vec3(0.0, 1.0, 0.0)), 0.0, 1.0);
        float horizonPow2 = horizonBase * horizonBase;
        float horizonPow4 = horizonPow2 * horizonPow2;
        float horizonFactor = horizonPow4 * horizonPow4 * material_OceanHorizonColor.a;
        vec3 lightDirectionVector = -scene_SunlightDirection;
        float sunlightAvailable = step(0.00000001, dot(lightDirectionVector, lightDirectionVector));
        vec3 lightDirection = safeNormalize3(lightDirectionVector, vec3(0.0, 1.0, 0.0));
        vec3 unshadowedSunlightColor = max(scene_SunlightColor.rgb, vec3(0.0)) * sunlightAvailable;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        float cloudShadowAttenuation = input.cloudShadow;
#else
        float cloudShadowAttenuation = 1.0;
#endif
        vec3 sunlightColor = unshadowedSunlightColor * cloudShadowAttenuation;
        vec3 diffuseNormal = safeNormalize3(
          mix(macroNormal, detailNormal, material_OceanNormalParameters.x),
          macroNormal
        );
        vec3 ambientDiffuse = waterSurfaceAmbientDiffuseRadiance(diffuseNormal);
        vec3 diffuseLighting = max(ambientDiffuse, vec3(0.0))
          + max(sunlightColor, vec3(0.0)) * clamp(dot(diffuseNormal, lightDirection), 0.0, 1.0);

        vec3 reflectionNormal = safeNormalize3(mix(macroNormal, detailNormal, material_OceanReflectionNormalBlend), macroNormal);
        vec3 reflectionDirection = reflect(-viewDirection, reflectionNormal);
        float reflectionNormalDotView = clamp(dot(reflectionNormal, viewDirection), 0.0, 1.0);
        float reflectionSamplingRoughness = material_Roughness;
        float analyticNormalY = reflectionNormal.y;
        if (farFieldWeight > 0.0) {
          // Converge lighting & reflection facts into one unified closure evaluation (no second cubemap/closure pass).
          reflectionDirection = safeNormalize3(mix(
            reflectionDirection, oceanFarReflectionDirection(viewDirection), farFieldWeight
          ), vec3(0.0, 1.0, 0.0));
          reflectionNormalDotView = mix(
            reflectionNormalDotView, oceanFarReflectionNormalDotView(viewDirection), farFieldWeight
          );
          reflectionSamplingRoughness = mix(material_Roughness, material_OceanFarReflectionFilter.x, farFieldWeight);
          analyticNormalY = mix(analyticNormalY, 1.0, farFieldWeight);
          vec3 farDiffuseLighting = waterSurfaceAmbientDiffuseRadiance(vec3(0.0, 1.0, 0.0))
            + unshadowedSunlightColor * max(lightDirection.y, 0.0);
          diffuseLighting = mix(diffuseLighting, farDiffuseLighting, farFieldWeight);
        }
        vec3 analyticReflection = waterSurfaceResolveAnalyticReflectionFallbackV2(analyticNormalY, reflectionSamplingRoughness, 1.0);
        vec3 environmentReflection;
        float environmentValidity;
        waterSurfaceSampleRawEnvironmentReflectionV2(reflectionDirection, waterSurface_positionWS, reflectionSamplingRoughness, environmentReflection, environmentValidity);
        float nearScale = 1.0 - farFieldWeight;
        vec3 sunReflection = waterSurfaceDirectionalHighlightV2(
          sunlightColor, lightDirection, viewDirection, macroNormal, detailNormal,
          material_AppearanceV2DirectionalHighlightDistortion, material_AppearanceV2DirectionalHighlightExponent,
          material_AppearanceV2DirectionalHighlightStrength, material_AppearanceV2DirectionalHighlightSharp
        ) * nearScale;
        float edgeFade = clamp(surfaceNormalDepth / 0.187, 0.0, 1.0);
        vec3 caustics = vec3(0.0);
#ifdef MATERIAL_OCEAN_CAUSTICS_TEXTURE
        float causticsDepthFade = (deepOpaqueWater || seabedDepthAvailable < 0.5)
          ? 0.0
          : (smoothstep(0.04, 0.28, surfaceNormalDepth) * (1.0 - smoothstep(4.0, 6.0, surfaceNormalDepth)));
        float causticsDistanceFade = 1.0 - smoothstep(56.0, 96.0, pixelDistance);
        float causticsTransmission = min(1.0 - waterFog, 0.06 / max(waterFog, 0.08));
        float causticsMask = clamp(
          causticsTransmission - intersection - surfaceFoam,
          0.0,
          1.0
        ) * coverage * causticsDepthFade * causticsDistanceFade * nearScale;
        float mainLightIntensity = dot(unshadowedSunlightColor, vec3(0.3, 0.59, 0.11));
        float causticsWeight = causticsMask * material_OceanCausticsParameters.y
          * mainLightIntensity * cloudShadowAttenuation * material_OceanCausticsParameters.x;
        if (causticsWeight > 0.005) {
          vec2 causticsTime = vec2(-elapsedTime) * material_OceanCausticsMotion.x;
          vec2 causticsBase = opaquePosition.xz
            + mix(macroNormal, detailNormal, material_OceanCausticsParameters.w).xz;
          vec3 causticsA = texture2D(
            material_CausticsTexture,
            causticsBase * material_OceanCausticsMotion.y + causticsTime
          ).rgb;
          vec3 causticsB = texture2D(
            material_CausticsTexture,
            causticsBase * material_OceanCausticsMotion.y * 0.8 - causticsTime
          ).rgb;
          caustics = min(causticsA, causticsB) * 2.0;
          caustics = mix(caustics.rrr, caustics, material_OceanCausticsParameters.z) * causticsWeight;
        }
#endif

        vec3 translucencyRadiance = waterSurfaceBoundedTranslucency(
          material_AppearanceV2DepthShallowColor.rgb, sunlightColor, lightDirection, viewDirection,
          safeNormalize3(macroNormal + detailNormal * 0.1, macroNormal),
          material_OceanTranslucencyParameters.y, material_OceanTranslucencyParameters.z,
          material_OceanTranslucencyParameters.w, material_OceanTranslucencyCurvatureMask,
          clamp(waterFog + edgeFade, 0.0, 1.0) * material_OceanTranslucencyParameters.x * nearScale
        );
#ifdef MATERIAL_WATER_REFRACTION
        vec3 resolvedRefractionSceneColor = mix(
          centeredSceneColor,
          refractedSceneColor,
          clamp(refractionValidity, 0.0, 1.0)
        );
#else
        vec3 resolvedRefractionSceneColor = centeredSceneColor;
#endif
        vec3 resolvedReflectionRadiance = waterSurfaceResolveReflectionRadianceV2(
          analyticReflection,
          environmentReflection,
          environmentValidity
        );
#ifdef MATERIAL_OCEAN_FOAM
        // Surface coverage already includes the authored amount, opacity and distance fade.
        // Only the raw shoreline signal still needs the intensity ramp.
        float resolvedFoamWeight = max(
          surfaceFoam,
          waterSurfaceResolveRawFoamWeightV2(intersection, 0.0, 0.0, material_OceanFoamIntensity)
        );
#else
        float resolvedFoamWeight = 0.0;
#endif
        vec3 farBaseColor = mix(material_OceanDeepColor.rgb, material_OceanHorizonColor.rgb, horizonFactor);
        float iorRatio = (material_IndexOfRefraction - 1.0) / (material_IndexOfRefraction + 1.0);
        WaterSurfaceFinalClosureV2Input closureInput;
        closureInput.additionalTransmissionRadiance = (caustics + translucencyRadiance) * connectionFacts.x;
        closureInput.primarySceneColor = resolvedRefractionSceneColor;
        closureInput.surfaceColor = mix(
          mix(material_AppearanceV2DepthShallowColor.rgb, material_OceanHorizonColor.rgb, horizonFactor),
          farBaseColor,
          farFieldWeight
        );
        closureInput.depthColor = mix(
          mix(appearanceDepthTintColor, material_OceanHorizonColor.rgb, horizonFactor),
          farBaseColor,
          farFieldWeight
        );
        float effectiveDepthFactor = mix(1.0, appearanceDepthTintFactor, seabedDepthAvailable);
        closureInput.depthFactor = mix(effectiveDepthFactor, 1.0, farFieldWeight);
        closureInput.diffuseLighting = diffuseLighting;
        closureInput.reflectionRadiance = resolvedReflectionRadiance;
        closureInput.fresnelF0 = iorRatio * iorRatio;
        closureInput.perceptualRoughness = mix(effectiveSurfaceRoughness, material_Roughness, farFieldWeight);
        closureInput.normalDotView = reflectionNormalDotView;
        closureInput.transmissionFresnelWeight = 1.0;
        closureInput.reflectionIntensity = material_ReflectionIntensity;
        closureInput.directSpecularRadiance = sunReflection;
        closureInput.boundaryColor = appearanceBoundaryColor * nearScale;
#ifdef MATERIAL_OCEAN_FOAM
        closureInput.foamColor = mix(material_OceanSurfaceFoamColor.rgb, material_OceanIntersectionColor.rgb, intersection);
#else
        closureInput.foamColor = vec3(1.0);
#endif
        closureInput.foamWeight = resolvedFoamWeight * nearScale;
        closureInput.coastalAlpha = mix(edgeFade * appearanceCoastalAlpha, 1.0, farFieldWeight);
        closureInput.coverage = mix(waterSurface_coverage, 1.0, farFieldWeight);
        #ifdef MATERIAL_WATER_CONNECTIONS
        // Both sides approach clear, flat water before their authored optical response resumes,
        // and converge cleanly to the shared far closure across the far-field transition band.
        float connectionWeight = mix(connectionFacts.x, 1.0, farFieldWeight);
        closureInput.depthFactor *= connectionWeight;
        closureInput.directSpecularRadiance *= connectionWeight;
        closureInput.perceptualRoughness = mix(0.1, closureInput.perceptualRoughness, connectionWeight);
#endif
        float deepOpacityRamp = (material_AppearanceV2DepthDeepColor.a >= 0.95 && deepOpticalExponent >= 4.0)
          ? smoothstep(4.5, 6.0, effectiveDeepDepth) * smoothstep(4.0, 5.0, deepOpticalExponent)
          : 0.0;
        float abyssalOpacityFloor = 1.0 - seabedDepthAvailable;
        float resolvedDepthOpacity = mix(baseColor.a, 1.0, max(max(deepOpacityRamp, farFieldWeight), abyssalOpacityFloor));
        vec4 resolvedWaterClosure = waterSurfaceEvaluateFinalClosureV2(
          closureInput,
          closureInput.foamWeight,
          resolvedDepthOpacity
        );
        vec3 finalColor = resolvedWaterClosure.rgb;
        float finalAlpha = mix(resolvedWaterClosure.a, coverage, farFieldWeight);

#if SCENE_FOG_MODE != 0
        {
          finalColor = waterOceanApplySceneFog(
            vec4(finalColor, 1.0),
            input.positionVS
          ).rgb;
        }
#endif

          resolvedWaterClosure = vec4(finalColor, finalAlpha);
gl_FragColor = waterSurfaceOutputWithPick(resolvedWaterClosure);
        }
      }

    }
  }
SubShader "WaterFar" {
    Pass "Forward" {
      Bool material_DepthWriteEnabled;
      BlendState farBlend {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      DepthState farDepth {
        Enabled = true;
        WriteEnabled = material_DepthWriteEnabled;
        CompareFunction = CompareFunction.LessEqual;
      }
      RasterState farRaster { CullMode = CullMode.Back; }
      BlendState = farBlend;
      DepthState = farDepth;
      RasterState = farRaster;
      RenderQueueType = Transparent;

      VertexShader = vert;
      FragmentShader = frag;
            #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"

      vec4 scene_SunlightColor;
      vec3 scene_SunlightDirection;
#ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      samplerCube material_ReflectionCubeTexture;
#endif
#ifndef WATER_ENVIRONMENT_REFLECTION_UNIFORMS_INCLUDED
#define WATER_ENVIRONMENT_REFLECTION_UNIFORMS_INCLUDED

      #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      vec4 material_EnvironmentReflectionParameters;
      float material_EnvironmentFallbackIntensity;
      float material_EnvironmentReflectionMaximumMip;
      #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
      vec4 material_EnvironmentReflectionProbePosition;
      vec4 material_EnvironmentReflectionBoxMinimum;
      vec4 material_EnvironmentReflectionBoxMaximum;
      #endif
      #ifdef MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION
      samplerCube material_SecondaryReflectionCubeTexture;
      vec4 material_SecondaryEnvironmentReflectionParameters;
      float material_SecondaryEnvironmentReflectionMaximumMip;
      #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
      vec4 material_SecondaryEnvironmentReflectionProbePosition;
      vec4 material_SecondaryEnvironmentReflectionBoxMinimum;
      vec4 material_SecondaryEnvironmentReflectionBoxMaximum;
      #endif
      float material_EnvironmentReflectionBlend;
      #endif
      #endif
      #ifdef MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION
      samplerCube material_LocalReflectionCubeTexture;
      vec4 material_LocalEnvironmentReflectionParameters;
      float material_LocalEnvironmentReflectionMaximumMip;
      vec4 material_LocalEnvironmentReflectionProbePosition;
      vec4 material_LocalEnvironmentReflectionBoxMinimum;
      vec4 material_LocalEnvironmentReflectionBoxMaximum;
      #endif

#endif

float material_IndexOfRefraction;
float material_ReflectionIntensity;
float material_Roughness;
#ifndef WATER_SURFACE_AMBIENT_LIGHTING_UNIFORMS_INCLUDED
#define WATER_SURFACE_AMBIENT_LIGHTING_UNIFORMS_INCLUDED

      struct WaterSurfaceEnvironmentLight {
        vec3 diffuse;
        float mipMapLevel;
        float diffuseIntensity;
        float specularIntensity;
      };
      WaterSurfaceEnvironmentLight scene_EnvMapLight;
      #ifdef SCENE_USE_SH
        #ifdef SCENE_USE_REALTIME_SH
          #include "ShaderLibrary/Lighting/RealtimeSphericalHarmonics.glsl"
        #else
        vec3 scene_EnvSH[9];
        #endif
      #endif

#endif

      sampler2D material_NearshoreTexture;
      vec4 material_NearshoreWorldToUv;
      vec4 material_NearshoreDecode;
      vec4 material_NearshoreOutsidePolicy;
      vec2 material_NearshoreCellSize;
      float material_WaterLevel;
      vec4 material_OceanFarProjection;
      vec4 material_OceanDeepColor;
      vec4 material_OceanHorizonColor;
      vec2 material_OceanFarReflectionFilter;
#ifndef WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#define WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
#include "ShaderLibrary/Common/Fog.glsl"
#endif

vec4 waterOceanApplySceneFog(vec4 color, vec3 positionVS) {
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
  return fog(color, positionVS);
#else
  return color;
#endif
}
#endif


      struct Attributes { vec4 POSITION; vec2 TEXCOORD_0; };
      struct Varyings {
        vec3 worldPosition;
        vec3 positionVS;
      };

#ifndef WATER_SURFACE_AMBIENT_LIGHTING_INCLUDED
#define WATER_SURFACE_AMBIENT_LIGHTING_INCLUDED

      const float WATER_SURFACE_AMBIENT_PI = 3.141592653589793;

      vec3 waterSurfaceAmbientDiffuseRadiance(vec3 normalWS) {
        vec3 ambientIrradiance = scene_EnvMapLight.diffuse * WATER_SURFACE_AMBIENT_PI;
        #ifdef SCENE_USE_SH
          #ifdef SCENE_USE_REALTIME_SH
          ambientIrradiance = getRealtimeLightProbeIrradiance(normalWS);
          #else
          ambientIrradiance = max(
            scene_EnvSH[0]
              + scene_EnvSH[1] * normalWS.y
              + scene_EnvSH[2] * normalWS.z
              + scene_EnvSH[3] * normalWS.x
              + scene_EnvSH[4] * (normalWS.y * normalWS.x)
              + scene_EnvSH[5] * (normalWS.y * normalWS.z)
              + scene_EnvSH[6] * (3.0 * normalWS.z * normalWS.z - 1.0)
              + scene_EnvSH[7] * (normalWS.z * normalWS.x)
              + scene_EnvSH[8] * (normalWS.x * normalWS.x - normalWS.y * normalWS.y),
            vec3(0.0)
          );
          #endif
        #endif
        return ambientIrradiance
          * max(scene_EnvMapLight.diffuseIntensity, 0.0)
          / WATER_SURFACE_AMBIENT_PI;
      }

#endif

#ifndef WATER_SPATIAL_FIELD_DECODE_INCLUDED
#define WATER_SPATIAL_FIELD_DECODE_INCLUDED


float waterSpatialFieldDecodeSignedDistance(
  float encodedDistance,
  float decodeScale,
  float decodeBias,
  float signedDistanceRange
) {
  return (encodedDistance * decodeScale + decodeBias)
    * signedDistanceRange;
}

#endif


#ifndef WATER_CONNECTION_FUNCTIONS
#define WATER_CONNECTION_FUNCTIONS
#ifdef MATERIAL_WATER_CONNECTIONS
float material_WaterConnectionCount;
vec4 material_WaterConnectionFrames[4];
vec4 material_WaterConnectionRanges[4];
vec4 material_WaterConnectionBounds[4];
vec4 material_WaterConnectionShoreFields[4];
sampler2D material_WaterConnectionShoreAtlas;
#endif

// motion, SSR contribution, reserved (-1), coverage.
vec4 waterConnectionFacts(vec2 p) {
  vec4 result = vec4(1.0, 1.0, -1.0, 1.0);
#ifdef MATERIAL_WATER_CONNECTIONS
  for (int i = 0; i < 4; i++) {
    if (float(i) >= material_WaterConnectionCount) break;
    vec4 frame = material_WaterConnectionFrames[i];
    vec4 range = material_WaterConnectionRanges[i];
    vec2 delta = p - frame.xy;
    float along = dot(delta, frame.zw);
    float across = abs(dot(delta, vec2(frame.w, -frame.z)));
    vec4 bounds = material_WaterConnectionBounds[i];
    if (across <= range.x && p.x >= bounds.x && p.y >= bounds.y && p.x <= bounds.z && p.y <= bounds.w &&
      (along * range.z < 0.0 || (along == 0.0 && range.z < 0.0))) result.w = 0.0;
    if (abs(along) <= range.y && across <= range.x) {
      float weight = smoothstep(0.0, range.y, abs(along));
      result.x = min(result.x, weight);
      result.y = min(result.y, mix(1.0, weight, range.w));

    }
  }
#endif
  return result;
}
float waterConnectionShore(vec2 p, float original) {
  float result = original;
#ifdef MATERIAL_WATER_CONNECTIONS
  for (int i = 0; i < 4; i++) {
    if (float(i) >= material_WaterConnectionCount) break;
    vec4 field = material_WaterConnectionShoreFields[i];
    vec2 grid = (p - field.xy) * field.z;
    float edge = min(min(grid.x, grid.y), min(64.0 - grid.x, 64.0 - grid.y));
    if (edge <= 0.0) continue;
    vec2 uv = vec2((grid.x + 0.5) / 65.0, (grid.y + 0.5 + float(i) * 65.0) / 260.0);
    vec2 encoded = texture2D(material_WaterConnectionShoreAtlas, uv).rg;
    float shore = (dot(encoded, vec2(256.0, 1.0)) / 257.0 * 2.0 - 1.0) * 64.0;
    result = mix(result, shore, smoothstep(0.0, 4.0, edge));
  }
#endif
  return result;
}
#endif
#ifndef WATER_SURFACE_BRDF_INCLUDED
#define WATER_SURFACE_BRDF_INCLUDED

const float WATER_SURFACE_BRDF_MIN_PERCEPTUAL_ROUGHNESS =
  0.045;
const float WATER_SURFACE_BRDF_EPSILON = 0.000001;
const float WATER_SURFACE_BRDF_RECIPROCAL_PI =
  0.3183098861837907;
const float WATER_SURFACE_BRDF_PI = 3.141592653589793;




// Same split-sum DFG fit used by the engine PBR environment BRDF. Every
// reflected-radiance source (distant IBL, Local Probe, or SSR) passes
// through this once after confidence/validity composition.
vec2 waterSurfaceEnvironmentDfg(float perceptualRoughness, float dotNV) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = clamp(perceptualRoughness, 0.0, 1.0) * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * clamp(dotNV, 0.0, 1.0))) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}

vec3 waterSurfaceEnvironmentSpecularWeight(
  float f0,
  float perceptualRoughness,
  float dotNV
) {
  vec2 dfg = waterSurfaceEnvironmentDfg(perceptualRoughness, dotNV);
  return vec3(f0 * dfg.x + dfg.y);
}


// Mobile Lit environment term: perceptual roughness controls both the
// prefiltered probe mip and the F0-to-grazing interpolation (Pow4).

#endif

#ifndef WATER_SURFACE_RAW_CONTRIBUTION_INCLUDED
#define WATER_SURFACE_RAW_CONTRIBUTION_INCLUDED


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


#endif

#ifndef WATER_SURFACE_CLOSURE_INCLUDED
#define WATER_SURFACE_CLOSURE_INCLUDED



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

#ifndef WATER_OCEAN_FAR_FIELD_INCLUDED
#define WATER_OCEAN_FAR_FIELD_INCLUDED

      vec3 oceanFarFieldSafeNormalize(
        vec3 value,
        vec3 fallbackValue
      ) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.00000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }

      #ifdef ENGINE_NO_SRGB
      vec3 oceanFarFieldSrgbToLinear(vec3 color) {
        vec3 low = color / 12.92;
        vec3 high = pow(max((color + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
        return mix(low, high, step(vec3(0.04045), color));
      }
      #endif

      // Reflecting a normal slope doubles its angular excursion. Preserve the
      // unresolved reflection cone with one prefiltered environment lookup.
      vec3 oceanFarReflectionDirection(vec3 viewDirection) {
        vec3 direction = reflect(-viewDirection, vec3(0.0, 1.0, 0.0));
        direction.y = sqrt(direction.y * direction.y + 4.0 * material_OceanFarReflectionFilter.y);
        return normalize(direction);
      }

      float oceanFarReflectionNormalDotView(vec3 viewDirection) {
        // For a symmetric Gaussian slope, E[max(slope, 0)] = sigma / sqrt(2*pi).
        // This bounded moment avoids treating the whole wave distribution as
        // a single positive RMS slope, which removes too much grazing reflection.
        float normalDotView = clamp(viewDirection.y, 0.0, 1.0);
        float positiveSlopeMeanSquared = material_OceanFarReflectionFilter.y * 0.159154943;
        return clamp(sqrt(normalDotView * normalDotView + positiveSlopeMeanSquared), 0.0, 1.0);
      }

      vec3 sampleOceanFarFieldReflection(vec3 analyticFallback, vec3 directionWS) {
        #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
          vec2 rotation = material_EnvironmentReflectionParameters.xy;
          vec3 sampleDirection = vec3(
            rotation.x * directionWS.x + rotation.y * directionWS.z,
            directionWS.y,
            -rotation.y * directionWS.x + rotation.x * directionWS.z
          );
          float mipLevel = clamp(material_OceanFarReflectionFilter.x, 0.0, 1.0)
            * max(material_EnvironmentReflectionMaximumMip, 0.0);
          #ifdef HAS_TEX_LOD
            vec3 reflectedRadiance = textureCubeLodEXT(
              material_ReflectionCubeTexture,
              sampleDirection,
              mipLevel
            ).rgb;
          #else
            vec3 reflectedRadiance = textureCube(
              material_ReflectionCubeTexture,
              sampleDirection,
              mipLevel
            ).rgb;
          #endif
          #ifdef ENGINE_NO_SRGB
            reflectedRadiance = mix(
              reflectedRadiance,
              oceanFarFieldSrgbToLinear(reflectedRadiance),
              step(0.5, material_EnvironmentReflectionParameters.w)
            );
          #endif
          return reflectedRadiance
            * max(material_EnvironmentReflectionParameters.z, 0.0)
            * max(material_EnvironmentFallbackIntensity, 0.0);
        #else
          return analyticFallback;
        #endif
      }

      // Scene-texture-free far closure: fully opaque deep-water limit with flat geometric normal
      // and rough environment sampling, mathematically equivalent to the shared V2 SceneColorCompositeDepthRamp closure.
      vec3 oceanFarFieldRadiance(vec3 worldPosition) {
        const vec3 surfaceNormal = vec3(0.0, 1.0, 0.0);
        vec3 viewDirection = oceanFarFieldSafeNormalize(
          camera_Position - worldPosition,
          surfaceNormal
        );
        float horizonBase = 1.0 - clamp(dot(viewDirection, surfaceNormal), 0.0, 1.0);
        float horizonPow2 = horizonBase * horizonBase;
        float horizonPow4 = horizonPow2 * horizonPow2;
        float horizonFactor = horizonPow4 * horizonPow4 * material_OceanHorizonColor.a;
        vec3 baseColor = mix(
          material_OceanDeepColor.rgb,
          material_OceanHorizonColor.rgb,
          horizonFactor
        );

        vec3 lightVector = -scene_SunlightDirection;
        float sunlightAvailable = step(0.00000001, dot(lightVector, lightVector));
        vec3 lightDirection = oceanFarFieldSafeNormalize(lightVector, surfaceNormal);
        vec3 sunlightColor = max(scene_SunlightColor.rgb, vec3(0.0)) * sunlightAvailable;
        vec3 diffuseLighting = waterSurfaceAmbientDiffuseRadiance(surfaceNormal)
          + sunlightColor * max(dot(surfaceNormal, lightDirection), 0.0);

        vec3 analyticReflection = waterSurfaceResolveAnalyticReflectionFallbackV2(
          1.0,
          material_OceanFarReflectionFilter.x,
          1.0
        );
        vec3 reflectionRadiance = sampleOceanFarFieldReflection(
          analyticReflection,
          oceanFarReflectionDirection(viewDirection)
        );
        float iorRatio = (material_IndexOfRefraction - 1.0) / (material_IndexOfRefraction + 1.0);
        float fresnelF0 = iorRatio * iorRatio;
        vec3 reflectionBrdfWeight = waterSurfaceEnvironmentSpecularWeight(
          fresnelF0,
          material_Roughness,
          oceanFarReflectionNormalDotView(viewDirection)
        );
        float transmissionFresnel = clamp(reflectionBrdfWeight.x, 0.0, 1.0);
        return baseColor * max(diffuseLighting, vec3(0.0)) * (1.0 - transmissionFresnel)
          + reflectionRadiance * reflectionBrdfWeight * max(material_ReflectionIntensity, 0.0);
      }

#endif


      Varyings vert(Attributes attributes) {
        Varyings output;
        vec4 localWorldPosition = renderer_ModelMat * attributes.POSITION;
        localWorldPosition.y += material_WaterLevel;
        float outerVertex = step(0.5, attributes.TEXCOORD_0.x);
        float viewportHeight = max(material_OceanFarProjection.x, 1.0);
        float projectionScaleY = max(abs(camera_ProjMat[1][1]), 0.0001);
        float cameraHeight = max(camera_Position.y - localWorldPosition.y, 0.0);
        float projectionDistance = cameraHeight * viewportHeight * projectionScaleY
          / 1.0;
        projectionDistance = clamp(
          projectionDistance,
          material_OceanFarProjection.y,
          10000000.0
        );
        vec2 outerDirection = normalize(attributes.POSITION.xz);
        vec2 projectedWorldXZ = camera_Position.xz + outerDirection * projectionDistance;
        vec4 projectedWorldPosition = vec4(projectedWorldXZ.x, localWorldPosition.y, projectedWorldXZ.y, 1.0);
        vec4 surfaceWorldPosition = mix(localWorldPosition, projectedWorldPosition, outerVertex);
        vec4 clipPosition = camera_VPMat * surfaceWorldPosition;
        clipPosition.z = mix(clipPosition.z, clipPosition.w * 0.99999, outerVertex);
        output.worldPosition = surfaceWorldPosition.xyz;
        output.positionVS = (camera_ViewMat * surfaceWorldPosition).xyz;
        gl_Position = clipPosition;
        return output;
      }

      void frag(Varyings input) {
        if (waterConnectionFacts(input.worldPosition.xz).w < 0.5) discard;
        vec2 nearshoreUv = input.worldPosition.xz * material_NearshoreWorldToUv.xy
          + material_NearshoreWorldToUv.zw;
        vec4 outsideEdges = vec4(
          1.0 - step(0.0, nearshoreUv.x),
          step(1.000001, nearshoreUv.x),
          1.0 - step(0.0, nearshoreUv.y),
          step(1.000001, nearshoreUv.y)
        );
        float outsideAtlas = max(max(outsideEdges.x, outsideEdges.y), max(outsideEdges.z, outsideEdges.w));
        float outsideWet = mix(1.0, material_NearshoreOutsidePolicy.x, outsideEdges.x)
          * mix(1.0, material_NearshoreOutsidePolicy.y, outsideEdges.y)
          * mix(1.0, material_NearshoreOutsidePolicy.z, outsideEdges.z)
          * mix(1.0, material_NearshoreOutsidePolicy.w, outsideEdges.w);
        float shoreDistance = mix(-material_NearshoreDecode.y, material_NearshoreDecode.y, outsideWet);
        if (outsideAtlas < 0.5) {
          vec2 clampedNearshoreUv = clamp(nearshoreUv, vec2(0.0), vec2(1.0));
          #ifdef GRAPHICS_API_WEBGL2
            vec4 nearshoreSample = textureLod(material_NearshoreTexture, clampedNearshoreUv, 0.0);
          #else
            #ifdef HAS_TEX_LOD
              vec4 nearshoreSample = texture2DLodEXT(material_NearshoreTexture, clampedNearshoreUv, 0.0);
            #else
              vec4 nearshoreSample = texture2D(material_NearshoreTexture, clampedNearshoreUv);
            #endif
          #endif
          shoreDistance = waterSpatialFieldDecodeSignedDistance(
            nearshoreSample.a,
            2.0078740157480315,
            -1.0078740157480315,
            material_NearshoreDecode.y
          );
        }
        float shoreAntialias = max(
          max(material_NearshoreCellSize.x, material_NearshoreCellSize.y) * 0.42,
          max(fwidth(shoreDistance) * 1.25, material_NearshoreDecode.y * (2.0 / 255.0))
        );
        shoreDistance = waterConnectionShore(input.worldPosition.xz, shoreDistance);
        float atlasCoverage = smoothstep(-shoreAntialias, shoreAntialias, shoreDistance);
        float coverage = mix(atlasCoverage, outsideWet, outsideAtlas);
        if (coverage <= 0.001) discard;

        vec3 finalColor;

          finalColor = oceanFarFieldRadiance(input.worldPosition);

#if SCENE_FOG_MODE != 0
        {
          finalColor = waterOceanApplySceneFog(
            vec4(finalColor, 1.0),
            input.positionVS
          ).rgb;
        }
#endif

        vec4 resolvedWaterClosure = vec4(finalColor, coverage);
gl_FragColor = waterSurfaceOutputWithPick(resolvedWaterClosure);
      }

    }
  }

}