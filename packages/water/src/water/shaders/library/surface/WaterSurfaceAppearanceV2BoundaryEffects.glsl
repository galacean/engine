#ifndef WATER_SURFACE_APPEARANCE_V2_{{INCLUDE_NAMESPACE}}_EFFECTS_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_{{INCLUDE_NAMESPACE}}_EFFECTS_INCLUDED
        mediump float contactFoamMask = 0.0;
        mediump float appearanceCoastalAlpha = {{COASTAL_ALPHA_INITIAL}};
        mediump vec3 appearanceBoundaryColor = vec3(0.0);
        mediump vec3 appearanceBoundaryAlbedo = vec3(0.0);
        mediump float appearanceBoundaryAlbedoWeight = 0.0;
        mediump float appearanceBoundaryRoughness = 0.0;
        mediump float appearanceBoundaryRefractionSuppression = 0.0;
{{BOUNDARY_EFFECTS}}
#if {{EMIT_ROUGHNESS}}
        mediump float {{ROUGHNESS_RESULT}} = clamp(
          {{BASE_ROUGHNESS}} + appearanceBoundaryRoughness,
          0.045,
          1.0
        );
#endif
#endif
