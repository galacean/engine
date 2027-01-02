
Shader "AIWorld/HeightfieldWaterSurfaceAppearanceV2ed93d4a81a01602dHybridHigh0" {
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
int material_Water_appearance_appearance_primaryColorClosure;
int material_Water_appearance_appearance_detailLayers_0_space;
vec2 material_Water_appearance_appearance_detailLayers_0_scale;
vec2 material_Water_appearance_appearance_detailLayers_0_velocity;
float material_Water_appearance_appearance_detailLayers_0_rotationDegrees;
float material_Water_appearance_appearance_detailLayers_0_strength;
int material_Water_appearance_appearance_detailLayers_0_normalConvention;
int material_Water_appearance_appearance_detailLayers_0_strengthMode;
int material_Water_appearance_appearance_detailLayers_0_blend;
int material_Water_appearance_appearance_detailLayers_1_space;
vec2 material_Water_appearance_appearance_detailLayers_1_scale;
vec2 material_Water_appearance_appearance_detailLayers_1_velocity;
float material_Water_appearance_appearance_detailLayers_1_rotationDegrees;
float material_Water_appearance_appearance_detailLayers_1_strength;
int material_Water_appearance_appearance_detailLayers_1_normalConvention;
int material_Water_appearance_appearance_detailLayers_1_strengthMode;
int material_Water_appearance_appearance_detailLayers_1_blend;
float material_Water_appearance_appearance_boundaryEffects_0_rangeMeters;
int material_Water_appearance_appearance_boundaryEffects_0_invert;
float material_Water_appearance_appearance_boundaryEffects_0_outputs_alpha;
float material_Water_appearance_appearance_boundaryEffects_1_rangeMeters;
int material_Water_appearance_appearance_boundaryEffects_1_invert;
float material_Water_appearance_appearance_boundaryEffects_1_pattern_worldScale;
float material_Water_appearance_appearance_boundaryEffects_1_pattern_timeRate;
float material_Water_appearance_appearance_boundaryEffects_1_pattern_opacity;
float material_Water_appearance_appearance_boundaryEffects_1_pattern_octaves_count;
vec3 material_Water_appearance_appearance_boundaryEffects_1_pattern_octaves_weights;
float material_Water_appearance_appearance_boundaryEffects_1_pattern_lacunarity;
int material_Water_appearance_appearance_boundaryEffects_1_pattern_invert;
float material_Water_appearance_appearance_boundaryEffects_1_pattern_exponent;
vec3 material_Water_appearance_appearance_boundaryEffects_1_outputs_color;
float material_Water_appearance_appearance_boundaryEffects_1_outputs_roughness;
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
sampler2D material_Water_appearance_appearance_detailLayers_0_texture;
sampler2D material_Water_appearance_appearance_detailLayers_1_texture;
Editor { Properties {
Header("Normal maps") {
material_Water_appearance_appearance_detailLayers_0_texture("Detail normal 0", Texture2D);
material_Water_appearance_appearance_detailLayers_1_texture("Detail normal 1", Texture2D);
}
[Hide] material_WaterProfile("material_WaterProfile", Enum(lake:0, river:1, ocean:2)) = 0;
material_Water_look_reflectionSampling_screenSpaceCompositeIntensity("material_Water_look_reflectionSampling_screenSpaceCompositeIntensity", Range(0, 1, 0.01)) = 1;
material_Water_look_reflectionSampling_environmentFallbackIntensity("material_Water_look_reflectionSampling_environmentFallbackIntensity", Range(0, 4, 0.01)) = 1;
material_Water_look_reflectionSampling_distortionStrength("material_Water_look_reflectionSampling_distortionStrength", Range(0, 0.25, 0.001)) = 0.09;
material_Water_look_reflectionSampling_maximumDistortionPixels("material_Water_look_reflectionSampling_maximumDistortionPixels", Range(0, 64, 1)) = 32;
material_Water_look_reflectionSampling_edgeFadeTexels("material_Water_look_reflectionSampling_edgeFadeTexels", Range(1, 64, 0.1)) = 23;
material_Water_look_reflectionSampling_minimumClipW("material_Water_look_reflectionSampling_minimumClipW", Range(0.000001, 1, 0.000001)) = 0.001;
material_Water_look_reflectionSampling_roughnessFootprintTexels("material_Water_look_reflectionSampling_roughnessFootprintTexels", Range(0.5, 8, 0.1)) = 3;
material_Water_look_reflectionSampling_highFilterSampleCount("material_Water_look_reflectionSampling_highFilterSampleCount", Float) = 1;
material_Water_look_environmentResponse_surfaceNormalVarianceToRoughness("material_Water_look_environmentResponse_surfaceNormalVarianceToRoughness", Float) = 0;
[Hide] material_Water_look_oceanResponse_timeScale("material_Water_look_oceanResponse_timeScale", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_0_speedMetresPerSecond("material_Water_look_oceanResponse_microDetailResponse_0_speedMetresPerSecond", Float) = 0;
[Hide] material_Water_look_oceanResponse_microDetailResponse_0_strengthRatio("material_Water_look_oceanResponse_microDetailResponse_0_strengthRatio", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_0_speedRatio("material_Water_look_oceanResponse_microDetailResponse_0_speedRatio", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_1_speedMetresPerSecond("material_Water_look_oceanResponse_microDetailResponse_1_speedMetresPerSecond", Float) = 100;
[Hide] material_Water_look_oceanResponse_microDetailResponse_1_strengthRatio("material_Water_look_oceanResponse_microDetailResponse_1_strengthRatio", Float) = 1;
[Hide] material_Water_look_oceanResponse_microDetailResponse_1_speedRatio("material_Water_look_oceanResponse_microDetailResponse_1_speedRatio", Float) = 1;
material_Water_appearance_appearance_primaryColorClosure("material_Water_appearance_appearance_primaryColorClosure", Enum(physical-volume:0, refracted-albedo-depth-ramp:1, stylized-depth-ramp:2, lit-scene-color-depth-ramp:3, scene-color-composite-depth-ramp:4)) = 3;
material_Water_appearance_appearance_detailLayers_0_space("material_Water_appearance_appearance_detailLayers_0_space", Enum(world-xz:0, object-xz:1, mesh-uv:2, flow-advected:3)) = 0;
material_Water_appearance_appearance_detailLayers_0_scale("material_Water_appearance_appearance_detailLayers_0_scale", Vector2) = (0.05, 0.05);
material_Water_appearance_appearance_detailLayers_0_velocity("material_Water_appearance_appearance_detailLayers_0_velocity", Vector2) = (0.02, 0.02);
material_Water_appearance_appearance_detailLayers_0_rotationDegrees("material_Water_appearance_appearance_detailLayers_0_rotationDegrees", Range(-360, 360, 1)) = 0;
material_Water_appearance_appearance_detailLayers_0_strength("material_Water_appearance_appearance_detailLayers_0_strength", Range(0.001, 4, 0.001)) = 0.2;
material_Water_appearance_appearance_detailLayers_0_normalConvention("material_Water_appearance_appearance_detailLayers_0_normalConvention", Enum(opengl:0, directx:1)) = 0;
material_Water_appearance_appearance_detailLayers_0_strengthMode("material_Water_appearance_appearance_detailLayers_0_strengthMode", Enum(reconstruct-after-scale:0, preserve-source-z:1)) = 1;
material_Water_appearance_appearance_detailLayers_0_blend("material_Water_appearance_appearance_detailLayers_0_blend", Enum(whiteout:0, partial-derivative:1, reoriented:2, add-slope:3)) = 1;
material_Water_appearance_appearance_detailLayers_1_space("material_Water_appearance_appearance_detailLayers_1_space", Enum(world-xz:0, object-xz:1, mesh-uv:2, flow-advected:3)) = 0;
material_Water_appearance_appearance_detailLayers_1_scale("material_Water_appearance_appearance_detailLayers_1_scale", Vector2) = (0.05, 0.05);
material_Water_appearance_appearance_detailLayers_1_velocity("material_Water_appearance_appearance_detailLayers_1_velocity", Vector2) = (0.02, 0.02);
material_Water_appearance_appearance_detailLayers_1_rotationDegrees("material_Water_appearance_appearance_detailLayers_1_rotationDegrees", Range(-360, 360, 1)) = 180;
material_Water_appearance_appearance_detailLayers_1_strength("material_Water_appearance_appearance_detailLayers_1_strength", Range(0.001, 4, 0.001)) = 0.2;
material_Water_appearance_appearance_detailLayers_1_normalConvention("material_Water_appearance_appearance_detailLayers_1_normalConvention", Enum(opengl:0, directx:1)) = 0;
material_Water_appearance_appearance_detailLayers_1_strengthMode("material_Water_appearance_appearance_detailLayers_1_strengthMode", Enum(reconstruct-after-scale:0, preserve-source-z:1)) = 1;
material_Water_appearance_appearance_detailLayers_1_blend("material_Water_appearance_appearance_detailLayers_1_blend", Enum(whiteout:0, partial-derivative:1, reoriented:2, add-slope:3)) = 1;
material_AppearanceV2DepthDistance("material_AppearanceV2DepthDistance", Range(0.01, 1000, 0.01)) = 3.6;
material_AppearanceV2DepthExponent("material_AppearanceV2DepthExponent", Range(0.01, 32, 0.01)) = 1.1;
material_AppearanceV2DepthColor("material_AppearanceV2DepthColor", Vector4) = (0, 0.16451614, 0.34, 1);
material_Water_appearance_appearance_boundaryEffects_0_rangeMeters("material_Water_appearance_appearance_boundaryEffects_0_rangeMeters", Range(0.01, 20, 0.01)) = 1.5;
material_Water_appearance_appearance_boundaryEffects_0_invert("material_Water_appearance_appearance_boundaryEffects_0_invert", Boolean) = false;
material_Water_appearance_appearance_boundaryEffects_0_outputs_alpha("material_Water_appearance_appearance_boundaryEffects_0_outputs_alpha", Range(0, 1, 0.01)) = 1;
material_Water_appearance_appearance_boundaryEffects_1_rangeMeters("material_Water_appearance_appearance_boundaryEffects_1_rangeMeters", Range(0.01, 20, 0.01)) = 0.1791;
material_Water_appearance_appearance_boundaryEffects_1_invert("material_Water_appearance_appearance_boundaryEffects_1_invert", Boolean) = true;
material_Water_appearance_appearance_boundaryEffects_1_pattern_worldScale("material_Water_appearance_appearance_boundaryEffects_1_pattern_worldScale", Float) = 2.5;
material_Water_appearance_appearance_boundaryEffects_1_pattern_timeRate("material_Water_appearance_appearance_boundaryEffects_1_pattern_timeRate", Float) = 1;
material_Water_appearance_appearance_boundaryEffects_1_pattern_opacity("material_Water_appearance_appearance_boundaryEffects_1_pattern_opacity", Range(0, 1, 0.001)) = 0.453;
material_Water_appearance_appearance_boundaryEffects_1_pattern_octaves_count("material_Water_appearance_appearance_boundaryEffects_1_pattern_octaves_count", Float) = 3;
material_Water_appearance_appearance_boundaryEffects_1_pattern_octaves_weights("material_Water_appearance_appearance_boundaryEffects_1_pattern_octaves_weights", Vector3) = (0.5, 0.25, 0.125);
material_Water_appearance_appearance_boundaryEffects_1_pattern_lacunarity("material_Water_appearance_appearance_boundaryEffects_1_pattern_lacunarity", Float) = 2;
material_Water_appearance_appearance_boundaryEffects_1_pattern_invert("material_Water_appearance_appearance_boundaryEffects_1_pattern_invert", Boolean) = true;
material_Water_appearance_appearance_boundaryEffects_1_pattern_exponent("material_Water_appearance_appearance_boundaryEffects_1_pattern_exponent", Float) = -1.5;
material_Water_appearance_appearance_boundaryEffects_1_outputs_color("material_Water_appearance_appearance_boundaryEffects_1_outputs_color", Vector3) = (1, 1, 1);
material_Water_appearance_appearance_boundaryEffects_1_outputs_roughness("material_Water_appearance_appearance_boundaryEffects_1_outputs_roughness", Range(0, 1, 0.01)) = 1;
material_Water_appearance_appearance_refraction_enabled("material_Water_appearance_appearance_refraction_enabled", Boolean) = true;
material_AppearanceV2RefractionUvScale("material_AppearanceV2RefractionUvScale", Range(0, 8, 0.01)) = 0.17;
material_Water_appearance_appearance_refraction_normalSource("material_Water_appearance_appearance_refraction_normalSource", Enum(view-space-delta:0, tangent-space:1, first-detail-layer:2)) = 1;
material_Water_appearance_appearance_refraction_validation("material_Water_appearance_appearance_refraction_validation", Enum(full-scene-depth:0, shifted-scene-depth:1, local-only-safe:2)) = 1;
material_Water_appearance_appearance_composition("material_Water_appearance_appearance_composition", Enum(alpha-blend:0, precomposed-replace:1)) = 1;
material_Water_appearance_featureFlags_externalNormal("material_Water_appearance_featureFlags_externalNormal", Boolean) = true;
material_Water_appearance_featureFlags_depthTint("material_Water_appearance_featureFlags_depthTint", Boolean) = true;
material_Water_appearance_featureFlags_coastalAlpha("material_Water_appearance_featureFlags_coastalAlpha", Boolean) = true;
material_Water_appearance_featureFlags_contactFoam("material_Water_appearance_featureFlags_contactFoam", Boolean) = true;
material_Water_appearance_featureFlags_directSpecular("material_Water_appearance_featureFlags_directSpecular", Boolean) = true;
[Hide] material_Water_optics_profile_absorptionCoefficient("material_Water_optics_profile_absorptionCoefficient", Vector3) = (0.21, 0.085, 0.04);
[Hide] material_Water_optics_profile_scatteringColor("material_Water_optics_profile_scatteringColor", Vector3) = (0.06, 0.28, 0.32);
[Hide] material_Water_optics_profile_scatteringCoefficient("material_Water_optics_profile_scatteringCoefficient", Range(0, 1000, 0.01)) = 0.16;
material_Water_optics_profile_maximumViewDistance("material_Water_optics_profile_maximumViewDistance", Range(0.001, 1000000, 0.1)) = 36;
material_Water_optics_profile_indexOfRefraction("material_Water_optics_profile_indexOfRefraction", Range(1, 4, 0.001)) = 1.333;
material_Water_optics_profile_maximumSurfaceOpticalDistance("material_Water_optics_profile_maximumSurfaceOpticalDistance", Range(0.001, 1000000, 0.1)) = 4;
material_Water_optics_profile_refractionStrength("material_Water_optics_profile_refractionStrength", Range(0, 8, 0.01)) = 0.05;
material_Water_optics_profile_roughness("material_Water_optics_profile_roughness", Range(0, 1, 0.01)) = 0.02;
material_Water_optics_profile_reflectionIntensity("material_Water_optics_profile_reflectionIntensity", Range(0, 8, 0.01)) = 1;
material_Water_optics_refractionEnabled("material_Water_optics_refractionEnabled", Boolean) = true;
material_Water_optics_caustics("material_Water_optics_caustics", Boolean) = false;
material_Water_reflectionPolicy_policy_preferred("material_Water_reflectionPolicy_policy_preferred", Enum(environment:0, ssr:1, analytic:2)) = 1;
material_WaterReflectionFallback0("material_WaterReflectionFallback0", Enum(None:-1, environment:0, ssr:1, analytic:2)) = 0;
material_WaterReflectionFallback1("material_WaterReflectionFallback1", Enum(None:-1, environment:0, ssr:1, analytic:2)) = 2;
material_Water_renderState_depthWriteEnabled("material_Water_renderState_depthWriteEnabled", Boolean) = true;
material_Water_renderState_queue("material_Water_renderState_queue", Enum(opaque:0, alpha-test:1, transparent:2)) = 2;
material_Water_renderState_priorityOffset("material_Water_renderState_priorityOffset", Float) = 0;
material_Water_renderState_cullMode("material_Water_renderState_cullMode", Enum(off:0, front:1, back:2)) = 0;
material_Water_renderState_blendMode("material_Water_renderState_blendMode", Enum(opaque:0, alpha:1, premultiplied-alpha:2, additive:3)) = 1;
} }

  SubShader "Default" {
    Pass "Forward" {
      Tags { pipelineStage = "Forward" }
      Bool blendEnabled;
      Bool depthWriteEnabled;
      BlendState customBlendState {
        Enabled = blendEnabled;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      DepthState customDepthState {
        WriteEnabled = depthWriteEnabled;
        CompareFunction = CompareFunction.LessEqual;
      }
      RasterState customRasterState { CullMode = CullMode.Off; }
      BlendState = customBlendState;
      DepthState = customDepthState;
      RasterState = customRasterState;
      RenderQueueType = Transparent;

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionSample.glsl"

      mat4 renderer_MVPMat;
      mat4 renderer_ModelMat;
      mat4 renderer_NormalMat;
      mat4 camera_ViewMat;
      // Depth reconstruction needs the inverse view for scene depth and orthographic fallback.
      mat4 camera_ViewInvMat;
      vec3 camera_Position;
      vec4 scene_ElapsedTime;
      ivec4 renderer_Layer;
      #ifndef GRAPHICS_API_WEBGL2
        bool waterSurfaceLightLayerBitSet(float value, float mask, float bitIndex) {
          return mod(floor(value / pow(2.0, bitIndex)), 2.0) == 1.0
            && mod(floor(mask / pow(2.0, bitIndex)), 2.0) == 1.0;
        }
      #endif

      bool waterSurfaceIsRendererCulledByLight(ivec2 rendererLayer, ivec2 lightCullingMask) {
        #ifdef GRAPHICS_API_WEBGL2
          return !(
            (rendererLayer.x & lightCullingMask.x) != 0
              || (rendererLayer.y & lightCullingMask.y) != 0
          );
        #else
          for (int layerBit = 0; layerBit < 16; layerBit++) {
            if (
              waterSurfaceLightLayerBitSet(
                float(rendererLayer.x),
                float(lightCullingMask.x),
                float(layerBit)
              )
                || waterSurfaceLightLayerBitSet(
                  float(rendererLayer.y),
                  float(lightCullingMask.y),
                  float(layerBit)
                )
            ) {
              return false;
            }
          }
          return true;
        #endif
      }

      #ifdef SCENE_DIRECT_LIGHT_COUNT
        ivec2 scene_DirectLightCullingMask[SCENE_DIRECT_LIGHT_COUNT];
        vec3 scene_DirectLightColor[SCENE_DIRECT_LIGHT_COUNT];
        vec3 scene_DirectLightDirection[SCENE_DIRECT_LIGHT_COUNT];
      #endif

      struct WaterSurfaceEnvironmentLight {
        vec3 diffuse;
        float mipMapLevel;
        float diffuseIntensity;
        float specularIntensity;
      };
      WaterSurfaceEnvironmentLight scene_EnvMapLight;
      #ifdef SCENE_USE_SH
        vec3 scene_EnvSH[9];
      #endif
      vec3 scene_WindVelocity;
      vec3 material_WindVelocity;
      float material_WindVelocityOverride;
      highp sampler2D camera_DepthTexture;
      sampler2D camera_OpaqueTexture;
      sampler2D material_LocalMapTexture;
#ifndef WATER_SURFACE_APPEARANCE_V2_UNIFORMS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_UNIFORMS_INCLUDED
#ifndef MATERIAL_WATER_DISABLE_BOUNDARY_MATERIAL
      sampler2D material_AppearanceV2VoronoiTexture;
#endif
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
      float material_AppearanceV2DetailNormalStrength;
#endif
#ifdef MATERIAL_WATER_REFRACTION
      float material_AppearanceV2RefractionUvScale;
#endif

#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_0)
      sampler2D material_AppearanceV2Detail0Texture;
      vec4 material_AppearanceV2Detail0Transform;
      vec2 material_AppearanceV2Detail0Rotation;
      float material_AppearanceV2Detail0Strength;
#endif
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_1)
      sampler2D material_AppearanceV2Detail1Texture;
      vec4 material_AppearanceV2Detail1Transform;
      vec2 material_AppearanceV2Detail1Rotation;
      float material_AppearanceV2Detail1Strength;
#endif

      float material_AppearanceV2DepthDistance;
      float material_AppearanceV2DepthExponent;
      vec4 material_AppearanceV2DepthColor;

      float material_AppearanceV2Boundary0Range;
      float material_AppearanceV2Boundary0Alpha;

      float material_AppearanceV2Boundary1Range;
      vec3 material_AppearanceV2Boundary1Color;
      float material_AppearanceV2Boundary1Roughness;
      float material_AppearanceV2Boundary1PatternWorldScale;
      float material_AppearanceV2Boundary1PatternTimeRate;
      float material_AppearanceV2Boundary1PatternOpacity;
      vec3 material_AppearanceV2Boundary1PatternWeights;
      float material_AppearanceV2Boundary1PatternLacunarity;
      float material_AppearanceV2Boundary1PatternExponent;



#endif

      vec4 material_LocalMapWorldToUv;
      vec4 material_WaterWorldToLocalPlanar;
      vec4 renderer_AtlasUvRect;
      vec4 material_LocalMapDecode;
      float material_Alpha;
      float material_Clarity;
      float material_TimeScale;
      float material_SurfaceTimeOverride;
#ifdef MATERIAL_WATER_PRESENTATION_REVEAL
      float material_PresentationRevealProgress;
      float material_PresentationRevealBand;
      vec2 material_PresentationRevealRepeat;
#endif
      float material_MaximumSurfaceOpticalDistance;
      float material_IndexOfRefraction;
      float material_FresnelF0;
      float material_RefractionStrength;
      float material_Roughness;
      float material_ReflectionIntensity;
      float material_ReflectionSource;
      float material_WaterScreenSpaceReflectionCompositeIntensity;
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

      struct Attributes {
        vec4 POSITION;
        vec3 NORMAL;
        vec4 TANGENT;
        vec2 TEXCOORD_0;
      };
      struct Varyings {
        vec3 worldPosition;
        vec3 macroNormalWS;
        vec3 tangentWS;
        vec2 atlasUv;
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
        vec4 appearanceDetailUv;
#endif
        float surfaceEyeDepth;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        float cloudShadow;
#endif
        vec4 clipPosition;
      };




#ifndef WATER_HEIGHTFIELD_RAIN_RIPPLE_INCLUDED
#define WATER_HEIGHTFIELD_RAIN_RIPPLE_INCLUDED

#ifndef SCENE_SURFACE_CLIMATE_DRY
      vec4 scene_WeatherState;
      float scene_WeatherTime;
      sampler2D scene_SurfaceRippleNormalAtlas;

      vec3 rainRippleSafeNormalize3(vec3 value, vec3 fallbackValue) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }

      vec3 rainRippleDecodeNormal(vec3 encodedNormal) {
        vec3 normal = encodedNormal * 2.0 - 1.0;
        return rainRippleSafeNormalize3(vec3(normal.xy, max(normal.z, 0.08)), vec3(0.0, 0.0, 1.0));
      }

      vec3 rainRippleSampleFrame(vec2 localUv, float frame) {
        vec2 frameCell = vec2(mod(frame, 8.0), floor(frame * 0.125));
        vec2 frameUv = (
          frameCell + mix(vec2(0.04), vec2(0.96), clamp(localUv, 0.0, 1.0))
        ) * 0.125;
        return rainRippleDecodeNormal(
          texture2D(scene_SurfaceRippleNormalAtlas, frameUv).xyz
        );
      }

      vec2 rainRippleField(
        vec2 fieldUv,
        float weatherTime,
        float frameOffset,
        float rainStrength
      ) {
        float frameRate = mix(8.0, 24.0, clamp(rainStrength, 0.0, 1.0));
        float frame = floor(mod(weatherTime * frameRate + frameOffset, 64.0));
        return rainRippleSampleFrame(fract(fieldUv), frame).xy;
      }

      float rainRippleDensityWeight(vec2 rippleSlope, float rainAmount) {
        float minimumSlope = mix(0.14, 0.025, rainAmount);
        float feather = mix(0.07, 0.025, rainAmount);
        return smoothstep(
          minimumSlope,
          minimumSlope + feather,
          length(rippleSlope)
        );
      }

      vec3 rainRippleApplyNormal(
        vec3 surfaceNormalWS,
        vec3 macroNormalWS,
        vec2 rippleSlope
      ) {
        vec3 worldRippleSlope = vec3(rippleSlope.x, 0.0, rippleSlope.y);
        vec3 tangentRippleSlope = worldRippleSlope
          - macroNormalWS * dot(worldRippleSlope, macroNormalWS);
        return rainRippleSafeNormalize3(surfaceNormalWS + tangentRippleSlope, macroNormalWS);
      }
#endif

#endif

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

#ifndef WATER_SURFACE_APPEARANCE_INCLUDED
#define WATER_SURFACE_APPEARANCE_INCLUDED

#ifndef WATER_SURFACE_NORMAL_FUNCTIONS_INCLUDED
#define WATER_SURFACE_NORMAL_FUNCTIONS_INCLUDED
vec3 waterSurfaceAppearanceSafeNormalize3(vec3 value, vec3 fallbackValue) {
  float lengthSquared = dot(value, value);
  return lengthSquared > 0.000001
    ? value * inversesqrt(lengthSquared)
    : fallbackValue;
}


vec3 waterSurfaceAppearanceDecodeTangentNormalPreserveSourceZ(
  vec4 packedNormal,
  float strength,
  float flipGreen
) {
  vec2 sourceSlope = packedNormal.rg * 2.0 - 1.0;
  sourceSlope.y *= mix(1.0, -1.0, step(0.5, flipGreen));
  float sourceNormalZ = sqrt(max(1.0 - clamp(dot(sourceSlope, sourceSlope), 0.0, 1.0), 0.0001));
  float normalZ = mix(1.0, sourceNormalZ, clamp(strength, 0.0, 1.0));
  // Do not normalize here: partial-derivative/whiteout blends own the final
  // normalization and must retain the authored XY-to-Z strength relation.
  return vec3(sourceSlope * strength, normalZ);
}


vec3 waterSurfaceAppearanceBlendTangentNormalsPartialDerivative(
  vec3 firstNormal,
  vec3 secondNormal
) {
  return waterSurfaceAppearanceSafeNormalize3(
    vec3(
      firstNormal.xy * secondNormal.z + secondNormal.xy * firstNormal.z,
      firstNormal.z * secondNormal.z
    ),
    vec3(0.0, 0.0, 1.0)
  );
}



#endif

float waterSurfaceAppearanceDepthTintFactor(
  float sceneDepthDelta,
  float distance,
  float exponent
) {
  return pow(
    clamp(sceneDepthDelta / max(distance, 0.0001), 0.0, 1.0),
    max(exponent, 0.0001)
  );
}

#endif

#ifndef WATER_SURFACE_DEPTH_RESPONSE_INCLUDED
#define WATER_SURFACE_DEPTH_RESPONSE_INCLUDED

float waterSurfaceDepthSampleValidity(float rawDepth, float sceneEyeDepth, float surfaceEyeDepth) {
  return step(0.0, sceneEyeDepth)
    * step(sceneEyeDepth, 1000000.0)
    * step(surfaceEyeDepth + 0.000001, sceneEyeDepth)
    * (1.0 - step(0.999999, rawDepth));
}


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

#endif

#ifndef WATER_SURFACE_APPEARANCE_V2_FUNCTIONS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_FUNCTIONS_INCLUDED


#endif

      #include "ShaderLibrary/Lighting/VolumetricCloudShadow.glsl"
#ifndef MATERIAL_WATER_DISABLE_BOUNDARY_MATERIAL
#ifndef WATER_ANIMATED_VORONOI_F1_INCLUDED
#define WATER_ANIMATED_VORONOI_F1_INCLUDED

float evaluateWaterAnimatedVoronoiF1(
  vec2 worldPositionXz,
  float surfaceTime,
  float worldScale,
  float timeRate,
  vec3 octaveWeights,
  float lacunarity
) {
    float weightSum = octaveWeights.x + octaveWeights.y + octaveWeights.z;
    bool validWeights = octaveWeights.x >= 0.0 && octaveWeights.y >= 0.0 && octaveWeights.z >= 0.0;
  if (
    !(worldScale > 0.0)
    || !(timeRate > 0.0)
    || !(lacunarity > 0.0)
    || !validWeights
    || !(weightSum > 0.0)
  ) {
    return 0.0;
  }
  float animatedTime = surfaceTime * timeRate;
  // Shared 128x128 R8 periodic Voronoi tile spans 8 cells (1 / 8 = 0.125 UV per world cell).
  // Dual-speed UV velocities are exact multiples of 1 / 64 for seamless 64s clock wrapping.
  vec2 baseUv = (worldPositionXz * worldScale) * 0.125;
  float sampleA = texture2D(
    material_AppearanceV2VoronoiTexture,
    baseUv + animatedTime * vec2(0.03125, 0.015625)
  ).r;
  vec2 rotatedBaseUv = vec2(-baseUv.y, baseUv.x);
      float fineWeight = (octaveWeights.y + octaveWeights.z) / weightSum;
    float sampleB = texture2D(
      material_AppearanceV2VoronoiTexture,
      rotatedBaseUv * lacunarity + animatedTime * vec2(-0.015625, -0.03125)
    ).r;
    return clamp(mix(sampleA, sampleB, fineWeight), 0.0, 1.0);
}

#endif

#endif
#ifndef WATER_SURFACE_BRDF_INCLUDED
#define WATER_SURFACE_BRDF_INCLUDED

const float WATER_SURFACE_BRDF_MIN_PERCEPTUAL_ROUGHNESS =
  0.045;
const float WATER_SURFACE_BRDF_EPSILON = 0.000001;
const float WATER_SURFACE_BRDF_RECIPROCAL_PI =
  0.3183098861837907;
const float WATER_SURFACE_BRDF_PI = 3.141592653589793;

float waterSurfaceResolvePerceptualRoughness(float perceptualRoughness) {
  return max(
    WATER_SURFACE_BRDF_MIN_PERCEPTUAL_ROUGHNESS,
    clamp(perceptualRoughness, 0.0, 1.0)
  );
}

float waterSurfaceSchlick(float f0, float f90, float dotLH) {
  float boundedF0 = clamp(f0, 0.0, 1.0);
  float boundedF90 = clamp(f90, 0.0, 1.0);
  float oneMinusDot = 1.0 - clamp(dotLH, 0.0, 1.0);
  float oneMinusDot2 = oneMinusDot * oneMinusDot;
  return boundedF0
    + (boundedF90 - boundedF0)
      * (oneMinusDot2 * oneMinusDot2 * oneMinusDot);
}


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

// The mobile Lit closure uses a stable direct-BRDF fit rather than the full
// correlated-Smith evaluation above. Keep it opt-in so physical Water PCG
// materials retain the physically-derived default.
float waterSurfaceLitDirectSpecular(
  float f0,
  float perceptualRoughness,
  float dotNL,
  float dotNH,
  float dotLH
) {
  float resolvedPerceptualRoughness =
    waterSurfaceResolvePerceptualRoughness(perceptualRoughness);
  float roughness = max(
    resolvedPerceptualRoughness * resolvedPerceptualRoughness,
    0.0078125
  );
  float roughnessSquared = max(roughness * roughness, 0.00006103515625);
  float denominator = clamp(dotNH, 0.0, 1.0);
  denominator = denominator * denominator * (roughnessSquared - 1.0) + 1.00001;
  float lightDotHalfSquared = max(
    clamp(dotLH, 0.0, 1.0) * clamp(dotLH, 0.0, 1.0),
    0.1
  );
  float normalization = roughness * 4.0 + 2.0;
  float specularTerm = roughnessSquared
    / max(
      denominator * denominator * lightDotHalfSquared * normalization,
      WATER_SURFACE_BRDF_EPSILON
    );
  return clamp(f0, 0.0, 1.0) * specularTerm * clamp(dotNL, 0.0, 1.0);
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


vec3 waterSurfaceResolveReflectionRadianceV2(
  vec3 analyticSample,
  vec3 environmentSample,
  float environmentValidity
  ,
  vec3 ssrPremultipliedSample,
  float ssrValidity,
  float reflectionSource,
  float ssrCompositeIntensity
) {
  vec3 environment = mix(
    analyticSample,
    environmentSample,
    clamp(environmentValidity, 0.0, 1.0)
  );
    #ifdef CAMERA_ENABLE_SSR
      if (reflectionSource > 2.5) {
        float ssrScale = clamp(ssrCompositeIntensity, 0.0, 1.0);
        float ssrBlend = clamp(ssrValidity * ssrScale, 0.0, 1.0);
        return environment * (1.0 - ssrBlend) + ssrPremultipliedSample * ssrScale;
      }
    #endif
    return reflectionSource > 0.5 ? environment : analyticSample;
}

#endif

#ifndef WATER_SURFACE_CLOSURE_INCLUDED
#define WATER_SURFACE_CLOSURE_INCLUDED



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

struct WaterSurfaceFinalClosureV2Input {
  mediump vec3 primarySceneColor;
  mediump vec3 depthColor;
  mediump float depthFactor;
  mediump vec3 diffuseLighting;
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
  highp float opticalDepth;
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
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
  mediump float baseAlpha;
  mediump float clarity;
  mediump float coastalAlphaWeight;
#endif
  mediump float coastalAlpha;
  mediump float coverage;
#ifndef MATERIAL_WATER_ALPHA_BLEND
  mediump vec3 compositionSceneColor;
#endif
};

mediump vec4 waterSurfaceEvaluateFinalClosureV2(
  WaterSurfaceFinalClosureV2Input closure,
  mediump float foamColorWeight,
  mediump float depthOpacity
) {
  mediump float safeDepthFactor = clamp(closure.depthFactor, 0.0, 1.0);
  mediump vec3 safeDiffuseLighting = max(closure.diffuseLighting, vec3(0.0));
    mediump vec3 color = mix(
      clamp(closure.primarySceneColor, vec3(0.0), vec3(1.0)),
      closure.depthColor * safeDiffuseLighting,
      safeDepthFactor
    );

  mediump vec3 boundaryContribution = closure.boundaryColor * safeDiffuseLighting;
    color += boundaryContribution;


  mediump vec3 reflectionBrdfWeight = waterSurfaceEnvironmentSpecularWeight(
    closure.fresnelF0,
    closure.perceptualRoughness,
    closure.normalDotView
  );
    mediump float fresnel = waterSurfaceSchlick(closure.fresnelF0, 1.0, closure.normalDotView);
  color *= mix(
    1.0,
    1.0 - fresnel,
    clamp(closure.transmissionFresnelWeight, 0.0, 1.0)
  );
  color += closure.reflectionRadiance
    * reflectionBrdfWeight
    * max(closure.reflectionIntensity, 0.0);
  color += closure.directSpecularRadiance;


  mediump vec3 litFoamColor = closure.foamColor * safeDiffuseLighting;
  color = mix(color, litFoamColor, clamp(foamColorWeight, 0.0, 1.0));

  mediump float safeCoverage = clamp(closure.coverage, 0.0, 1.0);

    #ifndef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
      mediump float alpha = clamp(closure.coastalAlpha, 0.0, 1.0) * safeCoverage;
    #else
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

    #ifndef MATERIAL_WATER_ALPHA_BLEND
        color = mix(closure.compositionSceneColor, color, alpha);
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

      const float WATER_SURFACE_PI = 3.141592653589793;

      vec3 waterSurfaceLightingSafeNormalize3(vec3 value, vec3 fallbackValue) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }

      vec3 waterSurfaceAppearanceAmbientIrradiance(vec3 normalWS) {
        vec3 ambientIrradiance = scene_EnvMapLight.diffuse * WATER_SURFACE_PI;
        #ifdef SCENE_USE_SH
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
        return ambientIrradiance * max(scene_EnvMapLight.diffuseIntensity, 0.0);
      }

      void evaluateWaterSurfaceDirectionalLighting(
        float cloudShadowAttenuation,
        vec3 normalWS,
        vec3 viewDirection,
        float normalDotView,
        float fresnelF0,
        float roughness,
        out vec3 directDiffuseRadiance,
        out vec3 directSpecularRadiance
      ) {
        directDiffuseRadiance = vec3(0.0);
        directSpecularRadiance = vec3(0.0);
        #ifdef SCENE_DIRECT_LIGHT_COUNT
          for (int lightIndex = 0; lightIndex < SCENE_DIRECT_LIGHT_COUNT; lightIndex++) {
            if (!waterSurfaceIsRendererCulledByLight(renderer_Layer.xy, scene_DirectLightCullingMask[lightIndex])) {
              vec3 lightDirection = -scene_DirectLightDirection[lightIndex];
              float lightDirectionLengthSquared = dot(lightDirection, lightDirection);
              if (lightDirectionLengthSquared > 0.000001) {
                lightDirection *= inversesqrt(lightDirectionLengthSquared);
                float lightAttenuation = lightIndex == 0 ? cloudShadowAttenuation : 1.0;
                vec3 lightRadiance = max(scene_DirectLightColor[lightIndex], vec3(0.0)) * lightAttenuation;
                float normalDotLight = saturate(dot(normalWS, lightDirection));
                vec3 halfDirection = waterSurfaceLightingSafeNormalize3(
                  viewDirection + lightDirection,
                  lightDirection
                );
                float normalDotHalf = saturate(dot(normalWS, halfDirection));
                float lightDotHalf = saturate(dot(lightDirection, halfDirection));
                  float resolvedDirectSpecular = waterSurfaceLitDirectSpecular(
                    fresnelF0,
                    roughness,
                    normalDotLight,
                    normalDotHalf,
                    lightDotHalf
                  );
                directDiffuseRadiance += lightRadiance * normalDotLight;
                directSpecularRadiance += lightRadiance * resolvedDirectSpecular;
              }
            }
          }
        #endif
      }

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

      float surfaceTime() {
        float selected = material_SurfaceTimeOverride >= 0.0
          ? material_SurfaceTimeOverride
          : scene_ElapsedTime.x;
        return mod(max(selected, 0.0), 4096.0);
      }


      vec3 safeNormalize3(vec3 value, vec3 fallbackValue) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }



      Varyings vert(Attributes attr) {
        Varyings output;
        vec4 baseWorldPosition = renderer_ModelMat * attr.POSITION;
        vec3 computedBaseNormalWS = normalize(mat3(renderer_ModelMat) * attr.NORMAL);
        vec3 computedBaseTangentWS = normalize(mat3(renderer_ModelMat) * attr.TANGENT.xyz);
        vec2 computedAtlasUv = attr.TEXCOORD_0;
        vec3 computedMacroNormalWS = computedBaseNormalWS;
        computedBaseTangentWS = normalize(
          computedBaseTangentWS - computedBaseNormalWS * dot(computedBaseTangentWS, computedBaseNormalWS)
        );
        vec3 displacedWorldPosition = baseWorldPosition.xyz;
        vec4 computedClipPosition = renderer_MVPMat * attr.POSITION;
        gl_Position = computedClipPosition;
        output.worldPosition = displacedWorldPosition;
        output.macroNormalWS = computedMacroNormalWS;
        output.tangentWS = computedBaseTangentWS;
        output.atlasUv = computedAtlasUv;
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
        vec2 detail0Uv = vec2(0.0);
#ifndef MATERIAL_WATER_DISABLE_DETAIL_0
        vec2 detail0Scaled = baseWorldPosition.xz * material_AppearanceV2Detail0Transform.xy;
        detail0Uv = vec2(
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.x - detail0Scaled.y * material_AppearanceV2Detail0Rotation.y,
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.y + detail0Scaled.y * material_AppearanceV2Detail0Rotation.x
        ) + material_AppearanceV2Detail0Transform.zw;
#endif
        vec2 detail1Uv = vec2(0.0);
#ifndef MATERIAL_WATER_DISABLE_DETAIL_1
        vec2 detail1Scaled = baseWorldPosition.xz * material_AppearanceV2Detail1Transform.xy;
        detail1Uv = vec2(
          detail1Scaled.x * material_AppearanceV2Detail1Rotation.x - detail1Scaled.y * material_AppearanceV2Detail1Rotation.y,
          detail1Scaled.x * material_AppearanceV2Detail1Rotation.y + detail1Scaled.y * material_AppearanceV2Detail1Rotation.x
        ) + material_AppearanceV2Detail1Transform.zw;
#endif
        output.appearanceDetailUv = vec4(detail0Uv, detail1Uv);
#endif
        output.surfaceEyeDepth = -(camera_ViewMat * vec4(displacedWorldPosition, 1.0)).z;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        output.cloudShadow = sampleVolumetricCloudShadow(displacedWorldPosition);
#endif
        output.clipPosition = computedClipPosition;
        return output;
      }

      void frag(Varyings input) {
#if defined(CAMERA_ENABLE_SSR) && (defined(CAMERA_SSR_BILATERAL_SAMPLE) || defined(CAMERA_SSR_VERIFY_RECEIVER_DEPTH)) && defined(HAS_DERIVATIVES)
        // Compute SSR depth slope before shoreline/connection discards to stay in uniform control flow.
        float ssrDepthSlope = fwidth(input.surfaceEyeDepth);
#elif defined(CAMERA_ENABLE_SSR)
        float ssrDepthSlope = 0.0;
#endif
        vec4 connectionFacts = waterConnectionFacts(input.worldPosition.xz);
        if (connectionFacts.w < 0.5) discard;

        vec4 localMap = texture2D(material_LocalMapTexture, input.atlasUv);
        vec2 flowXZ = (localMap.rg * 2.0 - 1.0) * material_LocalMapDecode.x;
        float authoredDepth = max(
          waterSpatialFieldDecodeDepth(
            localMap.b,
            material_LocalMapDecode.y
          ),
          0.0
        );
        float signedDistance =
          waterSpatialFieldDecodeSignedDistance(
            localMap.a,
            2.0,
            -1.0,
            material_LocalMapDecode.z
          );

        signedDistance = waterConnectionShore(input.worldPosition.xz, signedDistance);
        // Keep the shoreline transition wider than both one screen-space
        // derivative and one RGBA8 signed-distance decode step. A fixed 8cm
        // threshold becomes a hard staircase once a large Lake is capped to a
        // multi-metre Coverage texel size.
        float coverageHalfWidth = max(
          0.08,
          max(
            fwidth(signedDistance) * 1.25,
            material_LocalMapDecode.z * (2.0 / 255.0)
          )
        );
        mediump float coverage = smoothstep(-coverageHalfWidth, coverageHalfWidth, signedDistance);
#ifndef MATERIAL_WATER_ALPHA_BLEND
        if (coverage <= 0.001) discard;
#endif
        mediump vec3 baseNormalWS = input.macroNormalWS;
        vec3 baseWorldPosition = input.worldPosition;
        vec3 cameraToSurfaceDelta = camera_Position - input.worldPosition;
        float cameraDistance = length(cameraToSurfaceDelta);
        vec3 fieldViewDirection = cameraDistance > 0.001
          ? cameraToSurfaceDelta / cameraDistance
          : input.macroNormalWS;
        float sceneRayEyeScale = input.surfaceEyeDepth / max(cameraDistance, 0.001);
        float orthographicProjection = 0.0;
#ifdef CAMERA_ORTHOGRAPHIC
        fieldViewDirection = safeNormalize3((camera_ViewInvMat * vec4(0.0, 0.0, -1.0, 0.0)).xyz, input.macroNormalWS);
        sceneRayEyeScale = 1.0;
        orthographicProjection = 1.0;
#endif
        float fallbackSceneRayDepth = waterSurfaceDerivedSceneRayDepth(authoredDepth, input.macroNormalWS, fieldViewDirection);
        vec2 screenUv = (input.clipPosition.xy / input.clipPosition.w) * 0.5 + 0.5;
        float sceneDepthBufferSample = texture2D(camera_DepthTexture, screenUv).r;
        float sceneEyeDepthSample = remapDepthBufferEyeDepth(sceneDepthBufferSample);
        float centeredSceneDepthAvailable = waterSurfaceDepthSampleValidity(sceneDepthBufferSample, sceneEyeDepthSample, input.surfaceEyeDepth);
        float sceneEyeDepth = mix(input.surfaceEyeDepth + fallbackSceneRayDepth * sceneRayEyeScale, sceneEyeDepthSample, centeredSceneDepthAvailable);
        float sceneDepthDelta = max(sceneEyeDepth - input.surfaceEyeDepth, 0.0);
        float sceneRayDepth = sceneDepthDelta / max(sceneRayEyeScale, 0.001);
        float centeredDepthBehind = centeredSceneDepthAvailable * step(0.000001, sceneDepthDelta);

        mediump vec3 surfaceNormalWS = safeNormalize3(input.macroNormalWS, input.macroNormalWS);
#ifndef WATER_SURFACE_APPEARANCE_V2_NORMAL_DETAIL_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_NORMAL_DETAIL_INCLUDED
        mediump vec3 appearanceNormalTS = vec3(0.0, 0.0, 1.0);
        mediump vec3 appearanceLayerNormal0 = vec3(0.0, 0.0, 1.0);

#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
#ifndef MATERIAL_WATER_DISABLE_DETAIL_0
        vec2 appearanceLayerUv0 = input.appearanceDetailUv.xy;
        appearanceLayerNormal0 = waterSurfaceAppearanceDecodeTangentNormalPreserveSourceZ(
          texture2D(material_AppearanceV2Detail0Texture, appearanceLayerUv0),
          material_AppearanceV2Detail0Strength,
          0.0
        );
        appearanceNormalTS = appearanceLayerNormal0;
#endif

#ifndef MATERIAL_WATER_DISABLE_DETAIL_1
#ifdef CAMERA_ORTHOGRAPHIC
        mediump float appearanceLayer1DistanceWeight = 1.0;
#else
        mediump float appearanceLayer1DistanceWeight = 1.0 - smoothstep(25.0, 55.0, cameraDistance);
#endif
        if (appearanceLayer1DistanceWeight > 0.001) {
          mediump float appearanceLayer1EffectiveStrength = material_AppearanceV2Detail1Strength * appearanceLayer1DistanceWeight;
          vec2 appearanceLayerUv1 = input.appearanceDetailUv.zw;
          mediump vec3 appearanceLayerNormal1 = waterSurfaceAppearanceDecodeTangentNormalPreserveSourceZ(
            texture2D(material_AppearanceV2Detail1Texture, appearanceLayerUv1),
            appearanceLayer1EffectiveStrength,
            0.0
          );
          appearanceNormalTS = waterSurfaceAppearanceBlendTangentNormalsPartialDerivative(appearanceNormalTS, appearanceLayerNormal1);
        }
#endif

        appearanceNormalTS = normalize(mix(vec3(0.0, 0.0, 1.0), appearanceNormalTS, material_AppearanceV2DetailNormalStrength));
        mediump vec3 appearanceBitangentWS = cross(surfaceNormalWS, input.tangentWS);
        surfaceNormalWS = normalize(
          input.tangentWS * appearanceNormalTS.x
            + appearanceBitangentWS * appearanceNormalTS.y
            + surfaceNormalWS * appearanceNormalTS.z
        );
#endif
#endif

#ifdef MATERIAL_WATER_CONNECTIONS
        surfaceNormalWS = normalize(mix(vec3(0.0, 1.0, 0.0), surfaceNormalWS, connectionFacts.x));
#endif
#ifndef WATER_HEIGHTFIELD_RAIN_RIPPLE_LAYERED_STATEMENTS_INCLUDED
#define WATER_HEIGHTFIELD_RAIN_RIPPLE_LAYERED_STATEMENTS_INCLUDED

#if defined(SCENE_SURFACE_CLIMATE_DRY) || defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
        mediump float rainRippleSurfaceRoughness = clamp(material_Roughness, 0.0, 1.0);
#else
        mediump float rainRate = clamp(scene_WeatherState.x, 0.0, 1.0);
        float rainRippleMask = 0.0;
        float rainRippleStormAmount = 0.0;
        if (rainRate > 0.0001) {
          float rainRippleUpwardCosine = clamp(input.macroNormalWS.y, 0.0, 1.0);
          float rainRippleUpwardFade = rainRippleUpwardCosine * smoothstep(
            0.2,
            0.55,
            rainRippleUpwardCosine
          );
          vec3 rainRippleCameraDelta = camera_Position - input.worldPosition;
          float rainRippleHorizontalDistance = length(rainRippleCameraDelta.xz);
          float rainRippleVerticalDistance = abs(rainRippleCameraDelta.y);
          float rainRippleDistance =
            rainRippleHorizontalDistance + rainRippleVerticalDistance * 0.25;
          float rainRippleDistanceFade = 1.0 - smoothstep(
            42.0,
            150.0,
            rainRippleDistance
          );
          rainRippleStormAmount = smoothstep(0.68, 1.0, rainRate);
          float rainRippleRingAmplitude = mix(0.82, 1.0, rainRippleStormAmount);
          float rainRippleContribution = rainRippleUpwardFade
            * rainRippleDistanceFade
            * rainRippleRingAmplitude;
          if (rainRippleContribution > 0.001) {
            float rainRipplePlaybackStrength = smoothstep(0.04, 0.72, rainRate);
            float rainRippleRainAmount = smoothstep(0.02, 1.0, rainRate);
            vec2 rainRipplePrimarySample = rainRippleField(
              baseWorldPosition.xz * 0.68,
              scene_WeatherTime,
              0.0,
              rainRipplePlaybackStrength
            );
            float rainRipplePrimaryDensity = rainRippleDensityWeight(
              rainRipplePrimarySample,
              rainRippleRainAmount
            );
            vec2 rainRippleSlope = rainRipplePrimarySample
              * (0.28 * rainRipplePrimaryDensity);
            float rainRippleRawMask = length(rainRipplePrimarySample)
              * rainRipplePrimaryDensity;
            float rainRippleSecondaryAmount = smoothstep(0.35, 1.0, rainRate);
            if (rainRippleSecondaryAmount > 0.0) {
              vec2 rotatedRainRippleXZ = vec2(
                baseWorldPosition.x * 0.8 - baseWorldPosition.z * 0.6,
                baseWorldPosition.x * 0.6 + baseWorldPosition.z * 0.8
              );
              vec2 rainRippleSecondarySample = rainRippleField(
                rotatedRainRippleXZ * 1.07 + vec2(0.37, 0.19),
                scene_WeatherTime,
                23.0,
                rainRipplePlaybackStrength
              );
              float rainRippleSecondaryDensity = rainRippleDensityWeight(
                rainRippleSecondarySample,
                rainRippleRainAmount
              );
              float rainRippleSecondaryWeight = rainRippleSecondaryDensity
                * rainRippleSecondaryAmount;
              rainRippleSlope += rainRippleSecondarySample
                * (0.18 * rainRippleSecondaryWeight);
              rainRippleRawMask = max(
                rainRippleRawMask,
                length(rainRippleSecondarySample) * rainRippleSecondaryWeight
              );
            }
            rainRippleMask = smoothstep(0.035, 0.24, rainRippleRawMask)
              * clamp(rainRippleContribution, 0.0, 1.0);
            surfaceNormalWS = rainRippleApplyNormal(
              surfaceNormalWS,
              input.macroNormalWS,
              rainRippleSlope * rainRippleContribution
            );
          }
        }
        float rainRippleRoughnessResponse = mix(
          -0.018,
          0.08,
          rainRippleStormAmount
        );
        float rainRippleRoughnessFloor = max(
          material_Roughness * 0.88,
          material_Roughness - 0.02
        );
        float rainRippleSurfaceRoughness = clamp(
          material_Roughness + rainRippleMask * rainRippleRoughnessResponse,
          rainRippleRoughnessFloor,
          1.0
        );
#endif

#endif


#ifdef CAMERA_ORTHOGRAPHIC
        mediump vec3 viewDirection = cameraDistance > 0.001
          ? cameraToSurfaceDelta / cameraDistance
          : baseNormalWS;
#else
        mediump vec3 viewDirection = fieldViewDirection;
#endif
        mediump float normalFacing = step(0.0, dot(surfaceNormalWS, viewDirection)) * 2.0 - 1.0;
        surfaceNormalWS *= normalFacing;
        mediump float normalDotView = saturate(dot(surfaceNormalWS, viewDirection));
        // Water-owned normal depth projects to ray distance. Eye-Z remains a separate artistic field.
        // Flat heightfield shares baseNormalWS == input.macroNormalWS and viewDirection == fieldViewDirection,
        // so Stage 0's fallbackSceneRayDepth is mathematically identical to localSceneRayDepth.
        float localSceneRayDepth = fallbackSceneRayDepth;
        float bodyBoundedSceneRayDepth = min(sceneRayDepth, localSceneRayDepth);
        sceneRayDepth = mix(localSceneRayDepth, bodyBoundedSceneRayDepth, centeredSceneDepthAvailable);
        sceneDepthDelta = sceneRayDepth * sceneRayEyeScale;
        centeredDepthBehind = max(centeredDepthBehind, (1.0 - centeredSceneDepthAvailable) * step(0.000001, authoredDepth));
        float opticalDepth = min(sceneRayDepth, max(material_MaximumSurfaceOpticalDistance, 0.0));

        mediump float fresnelF0 = clamp(material_FresnelF0, 0.0, 1.0);
#ifndef WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECTS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECTS_INCLUDED
        mediump float contactFoamMask = 0.0;
        mediump float appearanceCoastalAlpha = 0.0;
        mediump vec3 appearanceBoundaryColor = vec3(0.0);
        mediump vec3 appearanceBoundaryAlbedo = vec3(0.0);
        mediump float appearanceBoundaryAlbedoWeight = 0.0;
        mediump float appearanceBoundaryRoughness = 0.0;
        mediump float appearanceBoundaryRefractionSuppression = 0.0;
#ifndef WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECT_0_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECT_0_INCLUDED
        float appearanceBoundaryField0 = sceneDepthDelta;
        float appearanceBoundaryRawNormalized0 = appearanceBoundaryField0
          / max(material_AppearanceV2Boundary0Range, 0.0001);
        mediump float appearanceBoundaryNormalized0 = clamp(
          appearanceBoundaryRawNormalized0,
          0.0,
          1.0
        );
        mediump float appearanceBoundaryMask0 = appearanceBoundaryNormalized0;


        appearanceCoastalAlpha = max(
          appearanceCoastalAlpha,
          appearanceBoundaryMask0 * material_AppearanceV2Boundary0Alpha
        );
#endif

#ifndef MATERIAL_WATER_DISABLE_BOUNDARY_MATERIAL
#ifndef WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECT_1_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_BOUNDARY_EFFECT_1_INCLUDED
        float appearanceBoundaryField1 = sceneDepthDelta;
        float appearanceBoundaryRawNormalized1 = appearanceBoundaryField1
          / max(material_AppearanceV2Boundary1Range, 0.0001);
        mediump float appearanceBoundaryMask1 = 0.0;

        bool appearanceBoundaryGate1 = (material_AppearanceV2Boundary1PatternOpacity > 0.0001);
        appearanceBoundaryGate1 = appearanceBoundaryGate1 && (centeredDepthBehind > 0.0001);
        if (appearanceBoundaryGate1) {
          float appearanceBoundaryRawNorm1 = appearanceBoundaryRawNormalized1;
          float appearanceBoundaryPatternExp1 = material_AppearanceV2Boundary1PatternExponent;
          bool appearanceBoundaryNeedsPattern1 = false;
          if (appearanceBoundaryPatternExp1 == 0.0) {
            appearanceBoundaryMask1 = clamp(2.0 - appearanceBoundaryRawNorm1, 0.0, 1.0) * material_AppearanceV2Boundary1PatternOpacity;
          } else if (appearanceBoundaryPatternExp1 < 0.0) {
            if (appearanceBoundaryRawNorm1 <= 1.0) {
              appearanceBoundaryMask1 = material_AppearanceV2Boundary1PatternOpacity;
            } else if (
              appearanceBoundaryRawNorm1 > 2.0 &&
              pow(appearanceBoundaryRawNorm1 - 1.0, 1.0 / appearanceBoundaryPatternExp1) <= 0.0001
            ) {
              appearanceBoundaryMask1 = 0.0;
            } else {
              appearanceBoundaryNeedsPattern1 = true;
            }
          } else {
            if (appearanceBoundaryRawNorm1 >= 2.0) {
              appearanceBoundaryMask1 = 0.0;
            } else if (appearanceBoundaryRawNorm1 <= 0.0) {
              appearanceBoundaryMask1 = material_AppearanceV2Boundary1PatternOpacity;
            } else {
              appearanceBoundaryNeedsPattern1 = true;
            }
          }
          if (appearanceBoundaryNeedsPattern1) {
            mediump float appearanceBoundaryPattern1 = evaluateWaterAnimatedVoronoiF1( input.worldPosition.xz, material_AppearanceV2Boundary1PatternTimeRate, material_AppearanceV2Boundary1PatternWorldScale, 1.0, material_AppearanceV2Boundary1PatternWeights, material_AppearanceV2Boundary1PatternLacunarity );
            float appearanceBoundaryPatternResponse1 = pow(max(abs(1.0 - float(appearanceBoundaryPattern1)), 0.0001), appearanceBoundaryPatternExp1);
            appearanceBoundaryMask1 = clamp(1.0 - appearanceBoundaryRawNorm1 + appearanceBoundaryPatternResponse1, 0.0, 1.0) * material_AppearanceV2Boundary1PatternOpacity;
          }
        } else {
          appearanceBoundaryMask1 = 0.0;
        }

        appearanceBoundaryMask1 *= centeredDepthBehind;
#ifndef MATERIAL_WATER_DISABLE_BOUNDARY_MATERIAL
        contactFoamMask = max(contactFoamMask, appearanceBoundaryMask1);
        appearanceBoundaryColor += appearanceBoundaryMask1 * material_AppearanceV2Boundary1Color;
        appearanceBoundaryRoughness += appearanceBoundaryMask1 * material_AppearanceV2Boundary1Roughness;
#endif
#endif

#endif
        mediump float effectiveSurfaceRoughness = clamp(
          material_Roughness + appearanceBoundaryRoughness,
          0.045,
          1.0
        );
#endif

        mediump vec3 waterDiffuseLighting;
        mediump vec3 directSpecularRadiance = vec3(0.0);
        {
          vec3 directDiffuseRadiance = vec3(0.0);
          vec3 rawDirectSpecularRadiance = vec3(0.0);
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
          mediump float cloudShadowAttenuation = input.cloudShadow;
#else
          mediump float cloudShadowAttenuation = 1.0;
#endif
          evaluateWaterSurfaceDirectionalLighting(
            cloudShadowAttenuation,
            surfaceNormalWS,
            viewDirection,
            normalDotView,
            fresnelF0,
            effectiveSurfaceRoughness,
            directDiffuseRadiance,
            rawDirectSpecularRadiance
          );
#ifndef MATERIAL_WATER_DISABLE_DIRECT_SPECULAR
          directSpecularRadiance = rawDirectSpecularRadiance;
#endif
          mediump vec3 ambientDiffuse = waterSurfaceAppearanceAmbientIrradiance(surfaceNormalWS)
            / WATER_SURFACE_PI;
          waterDiffuseLighting = max(ambientDiffuse + directDiffuseRadiance, vec3(0.0));
        }
#ifndef WATER_SURFACE_APPEARANCE_V2_DEPTH_RESPONSE_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_DEPTH_RESPONSE_INCLUDED
        float appearanceDepthTintFactor = waterSurfaceAppearanceDepthTintFactor(
          authoredDepth,
          material_AppearanceV2DepthDistance,
          material_AppearanceV2DepthExponent
        );
        vec3 appearanceDepthTintColor = material_AppearanceV2DepthColor.rgb;
        appearanceDepthTintColor = appearanceDepthTintColor * (1.0 - appearanceBoundaryAlbedoWeight) + appearanceBoundaryAlbedo;
        appearanceDepthTintFactor = clamp(appearanceDepthTintFactor + appearanceBoundaryAlbedoWeight, 0.0, 1.0);
#endif

        mediump float clarity = saturate(material_Clarity);
        // Authored color is resolved only by the shared V2 Closure below.
        mediump vec3 waterColor = vec3(0.0);
        mediump vec3 centeredOpaqueColor = waterColor;
        bool centeredOpaqueSampled = false;
        mediump vec3 displacedOpaqueColor = waterColor;
        mediump float refractionSampleValidity = 0.0;
        {
#ifdef MATERIAL_WATER_DISABLE_DEPTH_RESPONSE
        mediump float refractionEffectiveDepthTint = 0.0;
#else
        mediump float refractionEffectiveDepthTint = appearanceDepthTintFactor;
#endif
#ifdef MATERIAL_WATER_CONNECTIONS
        refractionEffectiveDepthTint *= connectionFacts.x;
#endif
#ifdef MATERIAL_WATER_ALPHA_BLEND
        bool skipOpaqueColorForFullTint = refractionEffectiveDepthTint >= 0.9999;
#elif defined(MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA)
        bool skipOpaqueColorForFullTint = false;
#else
        bool skipOpaqueColorForFullTint = refractionEffectiveDepthTint >= 0.9999
          && appearanceCoastalAlpha >= 0.9999
          && coverage >= 0.9999;
#endif
#if defined(MATERIAL_WATER_REFRACTION) && 1 == 1
        mediump vec2 refractionNormalDelta = appearanceNormalTS.xy;
        // Smoothly taper refraction UV displacement at far distance, extreme grazing angles,
        // deep high-tint water, and ultra-shallow shoreline (< 8cm) so pixels outside the visible
        // refraction zone skip shifted depth and secondary opaque fetches without shoreline seams.
#ifdef CAMERA_ORTHOGRAPHIC
        mediump float refractionDistanceFade = 1.0;
#else
        mediump float refractionDistanceFade = 1.0 - smoothstep(32.0, 64.0, cameraDistance);
#endif
        mediump float refractionGrazingFade = smoothstep(0.05, 0.20, normalDotView);
        mediump float refractionDepthTintFade = 1.0 - smoothstep(0.75, 0.92, refractionEffectiveDepthTint);
        mediump float refractionShallowFade = smoothstep(0.0, 0.08, opticalDepth);
        mediump float refractionLodWeight = refractionDistanceFade * refractionGrazingFade * refractionDepthTintFade * refractionShallowFade;
        vec2 displacedScreenUv = screenUv
          + refractionNormalDelta
            * material_AppearanceV2RefractionUvScale
            * refractionLodWeight;
        float refractionScreenInterior = step(0.002, displacedScreenUv.x)
          * step(displacedScreenUv.x, 0.998)
          * step(0.002, displacedScreenUv.y)
          * step(displacedScreenUv.y, 0.998);
        vec2 refractedScreenUv = clamp(displacedScreenUv, vec2(0.002), vec2(0.998));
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
        // Source-faithful shifted-depth validation: the displaced sample is
        // accepted only while its geometry remains behind the water surface.
        float refractedGeometryBehindSurface = step(
          0.000001,
          refractedSceneEyeDepth - input.surfaceEyeDepth
        ) * refractedSceneDepthAvailable;
        float localRefractedGeometryBehindSurface = coverage * step(0.000001, authoredDepth);
        refractionSampleValidity = refractionScreenInterior * max(
          refractedGeometryBehindSurface,
          (1.0 - refractedSceneDepthAvailable) * localRefractedGeometryBehindSurface
        );
        vec2 refractionUvDelta = refractedScreenUv - screenUv;
        float refractionUvDeltaSq = dot(refractionUvDelta, refractionUvDelta);
        if (skipOpaqueColorForFullTint) {
          centeredOpaqueSampled = true;
        } else if (refractionSampleValidity > 0.9999) {
          displacedOpaqueColor = texture2D(camera_OpaqueTexture, refractedScreenUv).rgb;
          centeredOpaqueColor = displacedOpaqueColor;
          // Reuse displacedOpaqueColor as centeredOpaqueColor when offset is sub-texel (~<= 1px at 1080p),
          // including ultra-shallow shoreline (< 8cm) where refractionShallowFade tapers offset to zero.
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
        }

        mediump vec3 rawAnalyticReflectionSample = vec3(0.0);
        mediump vec3 rawEnvironmentReflectionSample = vec3(0.0);
        mediump float rawEnvironmentReflectionValidity = 0.0;
        mediump vec3 rawSsrReflectionPremultipliedSample = vec3(0.0);
        mediump float rawSsrReflectionValidity = 0.0;
        {
          bool sampleEnvironmentReflection = true;
          #ifdef CAMERA_ENABLE_SSR
          if (material_ReflectionSource > 2.5) {
            mediump vec4 ssrRaw = sampleScreenSpaceReflectionRawWithDepth(
              input.clipPosition,
              surfaceNormalWS,
              rainRippleSurfaceRoughness,
              input.surfaceEyeDepth,
              ssrDepthSlope
            );
            mediump float connectionSsrValidity = clamp(connectionFacts.y, 0.0, 1.0);
            rawSsrReflectionValidity = connectionSsrValidity * ssrRaw.a;
            rawSsrReflectionPremultipliedSample = ssrRaw.rgb * connectionSsrValidity;
            mediump float ssrCompositeScale = clamp(material_WaterScreenSpaceReflectionCompositeIntensity, 0.0, 1.0);
            sampleEnvironmentReflection = rawSsrReflectionValidity * ssrCompositeScale < 0.9999;
          }
          #endif
          if (sampleEnvironmentReflection) {
            mediump vec3 probeDirection = safeNormalize3(
              reflect(-viewDirection, surfaceNormalWS),
              baseNormalWS
            );
            rawAnalyticReflectionSample = waterSurfaceResolveAnalyticReflectionFallbackV2(
              surfaceNormalWS.y,
              effectiveSurfaceRoughness,
              scene_EnvMapLight.specularIntensity
            );
            vec3 envSample = vec3(0.0);
            float envValidity = 0.0;
            waterSurfaceSampleRawEnvironmentReflectionV2(
              probeDirection,
              input.worldPosition,
              effectiveSurfaceRoughness,
              envSample,
              envValidity
            );
            rawEnvironmentReflectionSample = envSample;
            rawEnvironmentReflectionValidity = envValidity;
          }
        }
        mediump float reflectionIntensity = max(material_ReflectionIntensity, 0.0);

        mediump vec4 resolvedWaterClosure;
        {
        mediump float resolvedFoamWeight = clamp(contactFoamMask, 0.0, 1.0);
#if defined(MATERIAL_WATER_REFRACTION) && 1 == 1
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
        closureInput.depthColor = appearanceDepthTintColor;
#ifdef MATERIAL_WATER_DISABLE_DEPTH_RESPONSE
        closureInput.depthFactor = 0.0;
#else
        closureInput.depthFactor = appearanceDepthTintFactor;
#endif
        closureInput.diffuseLighting = waterDiffuseLighting;
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        closureInput.opticalDepth = opticalDepth;
#endif
        closureInput.reflectionRadiance = resolvedReflectionRadiance;
        closureInput.fresnelF0 = fresnelF0;
        closureInput.perceptualRoughness = effectiveSurfaceRoughness;
        closureInput.normalDotView = normalDotView;
        closureInput.transmissionFresnelWeight = 1.0;
        closureInput.reflectionIntensity = reflectionIntensity;
        closureInput.directSpecularRadiance = directSpecularRadiance;
        closureInput.boundaryColor = appearanceBoundaryColor;
        closureInput.foamColor = vec3(0.0);
        closureInput.foamWeight = resolvedFoamWeight;
        closureInput.coastalAlpha = appearanceCoastalAlpha;
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        closureInput.baseAlpha = material_Alpha;
        closureInput.clarity = clarity;
        closureInput.coastalAlphaWeight = 0.0;
#endif
        closureInput.coverage = coverage;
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
#ifndef MATERIAL_WATER_ALPHA_BLEND
        closureInput.compositionSceneColor = centeredOpaqueColor;
#endif
        #ifdef MATERIAL_WATER_CONNECTIONS
        // Both sides approach clear, flat water before their authored optical response resumes.
        mediump float connectionWeight = connectionFacts.x;
        closureInput.depthFactor *= connectionWeight;
#ifdef MATERIAL_WATER_DISABLE_BOUNDARY_ALPHA
        closureInput.opticalDepth *= connectionWeight;
#endif
        closureInput.directSpecularRadiance *= connectionWeight;
        closureInput.perceptualRoughness = mix(0.1, closureInput.perceptualRoughness, connectionWeight);
#endif
        resolvedWaterClosure = waterSurfaceEvaluateFinalClosureV2(closureInput, 0.0);
        }


        // C and A are retained independently so framebuffer analysis can prove
        // whether the legacy transparent path applies the opaque background twice.
        mediump vec3 fragmentColor = resolvedWaterClosure.rgb;
        mediump float fragmentAlpha = resolvedWaterClosure.a;
#ifdef MATERIAL_WATER_PRESENTATION_REVEAL
        float presentationBand = max(material_PresentationRevealBand, 0.0001);
        vec2 presentationTileUv = fract(input.atlasUv * max(material_PresentationRevealRepeat, vec2(1.0)));
        vec2 presentationGrid = vec2(64.0, 48.0);
        vec2 presentationNoisePosition = presentationTileUv * presentationGrid;
        vec2 presentationCell = floor(presentationNoisePosition);
        vec2 presentationCellUv = fract(presentationNoisePosition);
        presentationCellUv = presentationCellUv * presentationCellUv * (3.0 - 2.0 * presentationCellUv);
        float presentationCellNoise00 = fract(sin(dot(presentationCell, vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise10 = fract(sin(dot(presentationCell + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise01 = fract(sin(dot(presentationCell + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise11 = fract(sin(dot(presentationCell + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationNoise = mix(
          mix(presentationCellNoise00, presentationCellNoise10, presentationCellUv.x),
          mix(presentationCellNoise01, presentationCellNoise11, presentationCellUv.x),
          presentationCellUv.y
        );
        float presentationProgress = clamp(material_PresentationRevealProgress, 0.0, 1.0);
        float presentationVisibility = smoothstep(
          presentationNoise - presentationBand,
          presentationNoise + presentationBand,
          presentationProgress
        );
        if (presentationVisibility <= 0.001) discard;
        float presentationCrest = 1.0 - smoothstep(
          0.0,
          presentationBand * 1.8,
          abs(presentationProgress - presentationNoise)
        );
        vec3 presentationCrestColor = mix(
          vec3(0.18, 0.86, 1.0),
          vec3(0.72, 0.38, 1.0),
          presentationNoise
        );
        fragmentColor = mix(fragmentColor, presentationCrestColor, presentationCrest * 0.72);
        fragmentAlpha *= presentationVisibility;
#endif
#ifndef MATERIAL_WATER_ALPHA_BLEND
        // Precomposed-replace writes complete C. Blend is disabled by the
        // matching material render-state binding, so B is not consumed again.
        fragmentAlpha = 1.0;
#endif
        gl_FragColor = waterSurfaceOutputWithPick(vec4(fragmentColor, fragmentAlpha));
      }

    }
    Pass "SSRReceiver" {
      Tags { pipelineStage = "SSRReceiver" }
      DepthState = {
        Enabled = true;
        WriteEnabled = true;
        CompareFunction = CompareFunction.LessEqual;
      }
      BlendState = {
        Enabled = false;
      }
      StencilState = {
        Enabled = true;
        ReferenceValue = 1;
        Mask = 255;
        WriteMask = 255;
        CompareFunctionFront = CompareFunction.Always;
        CompareFunctionBack = CompareFunction.Always;
        PassOperationFront = StencilOperation.Replace;
        PassOperationBack = StencilOperation.Replace;
        FailOperationFront = StencilOperation.Keep;
        FailOperationBack = StencilOperation.Keep;
        ZFailOperationFront = StencilOperation.Keep;
        ZFailOperationBack = StencilOperation.Keep;
      }
      RasterState ssrReceiverRasterState { CullMode = CullMode.Off; }
      RasterState = ssrReceiverRasterState;
      RenderQueueType = Transparent;

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionCommon.glsl"

      sampler2D material_LocalMapTexture;
#ifndef WATER_SURFACE_APPEARANCE_V2_UNIFORMS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_UNIFORMS_INCLUDED
#ifndef MATERIAL_WATER_DISABLE_BOUNDARY_MATERIAL
      sampler2D material_AppearanceV2VoronoiTexture;
#endif
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
      float material_AppearanceV2DetailNormalStrength;
#endif
#ifdef MATERIAL_WATER_REFRACTION
      float material_AppearanceV2RefractionUvScale;
#endif

#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_0)
      sampler2D material_AppearanceV2Detail0Texture;
      vec4 material_AppearanceV2Detail0Transform;
      vec2 material_AppearanceV2Detail0Rotation;
      float material_AppearanceV2Detail0Strength;
#endif
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_1)
      sampler2D material_AppearanceV2Detail1Texture;
      vec4 material_AppearanceV2Detail1Transform;
      vec2 material_AppearanceV2Detail1Rotation;
      float material_AppearanceV2Detail1Strength;
#endif

      float material_AppearanceV2DepthDistance;
      float material_AppearanceV2DepthExponent;
      vec4 material_AppearanceV2DepthColor;

      float material_AppearanceV2Boundary0Range;
      float material_AppearanceV2Boundary0Alpha;

      float material_AppearanceV2Boundary1Range;
      vec3 material_AppearanceV2Boundary1Color;
      float material_AppearanceV2Boundary1Roughness;
      float material_AppearanceV2Boundary1PatternWorldScale;
      float material_AppearanceV2Boundary1PatternTimeRate;
      float material_AppearanceV2Boundary1PatternOpacity;
      vec3 material_AppearanceV2Boundary1PatternWeights;
      float material_AppearanceV2Boundary1PatternLacunarity;
      float material_AppearanceV2Boundary1PatternExponent;



#endif

      vec4 material_LocalMapDecode;
      float material_Roughness;
      float material_ScreenSpaceReflectionIntensity;
      vec4 camera_SSRParams;
#if !defined(SCENE_SURFACE_CLIMATE_DRY) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
      vec4 scene_WeatherState;
#endif
#ifdef MATERIAL_WATER_PRESENTATION_REVEAL
      float material_PresentationRevealProgress;
      float material_PresentationRevealBand;
      vec2 material_PresentationRevealRepeat;
#endif

      struct Attributes {
        vec4 POSITION;
        vec3 NORMAL;
        vec4 TANGENT;
        vec2 TEXCOORD_0;
      };
      struct Varyings {
        vec3 worldPosition;
        vec3 macroNormalWS;
        vec3 tangentWS;
        vec2 atlasUv;
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_0)
        vec2 appearanceDetailUv0;
#endif
      };
      struct HeightfieldSSRReceiverOutput {
        layout(location = 0) vec4 normalRoughness;
        layout(location = 1) vec4 receiverDepth;
      };


#ifndef WATER_SURFACE_NORMAL_FUNCTIONS_INCLUDED
#define WATER_SURFACE_NORMAL_FUNCTIONS_INCLUDED


vec3 waterSurfaceAppearanceDecodeTangentNormalPreserveSourceZ(
  vec4 packedNormal,
  float strength,
  float flipGreen
) {
  vec2 sourceSlope = packedNormal.rg * 2.0 - 1.0;
  sourceSlope.y *= mix(1.0, -1.0, step(0.5, flipGreen));
  float sourceNormalZ = sqrt(max(1.0 - clamp(dot(sourceSlope, sourceSlope), 0.0, 1.0), 0.0001));
  float normalZ = mix(1.0, sourceNormalZ, clamp(strength, 0.0, 1.0));
  // Do not normalize here: partial-derivative/whiteout blends own the final
  // normalization and must retain the authored XY-to-Z strength relation.
  return vec3(sourceSlope * strength, normalZ);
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

      vec3 safeNormalize3(vec3 value, vec3 fallbackValue) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }



      Varyings vert(Attributes attr) {
        Varyings varyings;
        vec4 baseWorldPosition = renderer_ModelMat * attr.POSITION;
        vec3 computedBaseNormalWS = normalize(mat3(renderer_ModelMat) * attr.NORMAL);
        vec3 computedBaseTangentWS = normalize(mat3(renderer_ModelMat) * attr.TANGENT.xyz);
        vec3 computedMacroNormalWS = computedBaseNormalWS;
        computedBaseTangentWS = normalize(
          computedBaseTangentWS - computedBaseNormalWS * dot(computedBaseTangentWS, computedBaseNormalWS)
        );
        gl_Position = renderer_MVPMat * attr.POSITION;
        varyings.worldPosition = baseWorldPosition.xyz;
        varyings.macroNormalWS = computedMacroNormalWS;
        varyings.tangentWS = computedBaseTangentWS;
        varyings.atlasUv = attr.TEXCOORD_0;
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_0)
        vec2 detail0Scaled = baseWorldPosition.xz * material_AppearanceV2Detail0Transform.xy;
        varyings.appearanceDetailUv0 = vec2(
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.x - detail0Scaled.y * material_AppearanceV2Detail0Rotation.y,
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.y + detail0Scaled.y * material_AppearanceV2Detail0Rotation.x
        ) + material_AppearanceV2Detail0Transform.zw;
#endif
        return varyings;
      }

      HeightfieldSSRReceiverOutput frag(Varyings input) {
        if (material_ScreenSpaceReflectionIntensity <= 0.0) discard;
        vec4 connectionFacts = waterConnectionFacts(input.worldPosition.xz);
        vec4 localMap = texture2D(material_LocalMapTexture, input.atlasUv);
        float signedDistance = (localMap.a * 2.0 - 1.0) * material_LocalMapDecode.z;
        signedDistance = waterConnectionShore(input.worldPosition.xz, signedDistance);
        // Keep the shoreline transition wider than both one screen-space
        // derivative and one RGBA8 signed-distance decode step, matching ForwardPass
        // and computing derivatives before any per-fragment discard.
        #ifdef HAS_DERIVATIVES
          float coverageHalfWidth = max(
            0.08,
            max(
              fwidth(signedDistance) * 1.25,
              material_LocalMapDecode.z * (2.0 / 255.0)
            )
          );
        #else
          float coverageHalfWidth = max(0.08, material_LocalMapDecode.z * (2.0 / 255.0));
        #endif
        if (connectionFacts.w < 0.5) discard;
        if (smoothstep(-coverageHalfWidth, coverageHalfWidth, signedDistance) <= 0.001) discard;
#ifdef MATERIAL_WATER_PRESENTATION_REVEAL
        float presentationBand = max(material_PresentationRevealBand, 0.0001);
        vec2 presentationTileUv = fract(input.atlasUv * max(material_PresentationRevealRepeat, vec2(1.0)));
        vec2 presentationGrid = vec2(64.0, 48.0);
        vec2 presentationNoisePosition = presentationTileUv * presentationGrid;
        vec2 presentationCell = floor(presentationNoisePosition);
        vec2 presentationCellUv = fract(presentationNoisePosition);
        presentationCellUv = presentationCellUv * presentationCellUv * (3.0 - 2.0 * presentationCellUv);
        float presentationCellNoise00 = fract(sin(dot(presentationCell, vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise10 = fract(sin(dot(presentationCell + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise01 = fract(sin(dot(presentationCell + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise11 = fract(sin(dot(presentationCell + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationNoise = mix(
          mix(presentationCellNoise00, presentationCellNoise10, presentationCellUv.x),
          mix(presentationCellNoise01, presentationCellNoise11, presentationCellUv.x),
          presentationCellUv.y
        );
        float presentationProgress = clamp(material_PresentationRevealProgress, 0.0, 1.0);
        float presentationVisibility = smoothstep(
          presentationNoise - presentationBand,
          presentationNoise + presentationBand,
          presentationProgress
        );
        if (presentationVisibility <= 0.001) discard;
#endif
        vec3 baseWorldPosition = input.worldPosition;
        mediump vec3 surfaceNormalWS = safeNormalize3(input.macroNormalWS, input.macroNormalWS);
#ifndef WATER_SURFACE_APPEARANCE_V2_NORMAL_DETAIL_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_NORMAL_DETAIL_INCLUDED
        mediump vec3 appearanceNormalTS = vec3(0.0, 0.0, 1.0);
        mediump vec3 appearanceLayerNormal0 = vec3(0.0, 0.0, 1.0);

#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
#ifndef MATERIAL_WATER_DISABLE_DETAIL_0
        vec2 appearanceLayerUv0 = input.appearanceDetailUv0;
        appearanceLayerNormal0 = waterSurfaceAppearanceDecodeTangentNormalPreserveSourceZ(
          texture2D(material_AppearanceV2Detail0Texture, appearanceLayerUv0),
          material_AppearanceV2Detail0Strength,
          0.0
        );
        appearanceNormalTS = appearanceLayerNormal0;
#endif


        appearanceNormalTS = normalize(mix(vec3(0.0, 0.0, 1.0), appearanceNormalTS, material_AppearanceV2DetailNormalStrength));
        mediump vec3 appearanceBitangentWS = cross(surfaceNormalWS, input.tangentWS);
        surfaceNormalWS = normalize(
          input.tangentWS * appearanceNormalTS.x
            + appearanceBitangentWS * appearanceNormalTS.y
            + surfaceNormalWS * appearanceNormalTS.z
        );
#endif
#endif

#ifdef MATERIAL_WATER_CONNECTIONS
        surfaceNormalWS = normalize(mix(vec3(0.0, 1.0, 0.0), surfaceNormalWS, connectionFacts.x));
#endif

        // Half-resolution SSRReceiver skips fine rain-ripple micro-normal fetches;
        // apply only the conservative spatial-average storm roughness delta (~25% ripple coverage).
#if defined(SCENE_SURFACE_CLIMATE_DRY) || defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
        mediump float rainRippleSurfaceRoughness = clamp(material_Roughness, 0.0, 1.0);
#else
        mediump float rainRate = clamp(scene_WeatherState.x, 0.0, 1.0);
        mediump float rainRippleStormAmount = smoothstep(0.68, 1.0, rainRate);
        mediump float rainRippleSurfaceRoughness = clamp(
          material_Roughness + rainRippleStormAmount * 0.02,
          material_Roughness,
          1.0
        );
#endif

        if (rainRippleSurfaceRoughness >= camera_SSRParams.y) discard;
        mediump vec3 viewDirection = safeNormalize3(camera_Position - input.worldPosition, vec3(0.0, 1.0, 0.0));
        surfaceNormalWS *= step(0.0, dot(surfaceNormalWS, viewDirection)) * 2.0 - 1.0;
        HeightfieldSSRReceiverOutput ssrOutput;
        ssrOutput.normalRoughness = packSSRNormalRoughness(surfaceNormalWS, rainRippleSurfaceRoughness);
        ssrOutput.receiverDepth = encodeSSRDepth(remapDepthBufferEyeDepth(gl_FragCoord.z), camera_ProjectionParams.z);
        return ssrOutput;
      }

    }

  }
}
