#ifndef WATER_SURFACE_APPEARANCE_V2_{{INCLUDE_NAMESPACE}}_EFFECT_{{INDEX}}_INCLUDED
#define WATER_SURFACE_APPEARANCE_V2_{{INCLUDE_NAMESPACE}}_EFFECT_{{INDEX}}_INCLUDED
        float appearanceBoundaryField{{INDEX}} = {{FIELD}};
        float appearanceBoundaryRawNormalized{{INDEX}} = appearanceBoundaryField{{INDEX}}
          / max({{RANGE}}, 0.0001);
#if {{HAS_PATTERN}} == 0 || {{PATTERN_COMBINE}} != 2
        mediump float appearanceBoundaryNormalized{{INDEX}} = clamp(
          appearanceBoundaryRawNormalized{{INDEX}},
          0.0,
          1.0
        );
#if {{BOUNDARY_RESPONSE}} == 0
        mediump float appearanceBoundaryMask{{INDEX}} = appearanceBoundaryNormalized{{INDEX}};
#elif {{BOUNDARY_RESPONSE}} == 1
        mediump float appearanceBoundaryMask{{INDEX}} = smoothstep(0.0, 1.0, appearanceBoundaryNormalized{{INDEX}});
#else
        mediump float appearanceBoundaryMask{{INDEX}} = pow(appearanceBoundaryNormalized{{INDEX}}, {{BOUNDARY_EXPONENT}});
#endif
#if {{INVERT_BOUNDARY}} == 1
        appearanceBoundaryMask{{INDEX}} = 1.0 - appearanceBoundaryMask{{INDEX}};
#endif
#else
        mediump float appearanceBoundaryMask{{INDEX}} = 0.0;
#endif

#if {{HAS_PATTERN}} == 1
        bool appearanceBoundaryGate{{INDEX}} = ({{PATTERN_OPACITY}} > 0.0001);
#if {{OUTPUT_ALPHA}} == 0 && {{USE_MACRO_FEATURE_SWITCHES}} == 0
        appearanceBoundaryGate{{INDEX}} = appearanceBoundaryGate{{INDEX}} && ({{BOUNDARY_MATERIAL_ENABLED}} > 0.0001);
#endif
#if {{USE_OBSTACLE_BEHIND_GATE}} == 1
        appearanceBoundaryGate{{INDEX}} = appearanceBoundaryGate{{INDEX}} && (centeredDepthBehind > 0.0001);
#endif
#if {{GUARD_PATTERN_SAMPLE}} == 1
        appearanceBoundaryGate{{INDEX}} = appearanceBoundaryGate{{INDEX}} && (appearanceBoundaryMask{{INDEX}} > 0.0001);
#endif
        if (appearanceBoundaryGate{{INDEX}}) {
#if {{PATTERN_COMBINE}} == 2
          float appearanceBoundaryRawNorm{{INDEX}} = appearanceBoundaryRawNormalized{{INDEX}};
#if {{PATTERN_RESPONSE}} == 0
          if (appearanceBoundaryRawNorm{{INDEX}} >= 2.0) {
            appearanceBoundaryMask{{INDEX}} = 0.0;
          } else if (appearanceBoundaryRawNorm{{INDEX}} <= 0.0) {
            appearanceBoundaryMask{{INDEX}} = {{PATTERN_OPACITY}};
          } else {
#if {{PATTERN_MODEL}} == 0
            mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterContactFoamVoronoi( input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#elif {{PATTERN_MODEL}} == 1
            mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterAnimatedVoronoiF1( input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#else
            mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterShorelineBreakerBand( appearanceBoundaryField{{INDEX}}, input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#endif
#if {{INVERT_PATTERN}} == 1
            mediump float appearanceBoundaryPatternResponse{{INDEX}} = 1.0 - appearanceBoundaryPattern{{INDEX}};
#else
            mediump float appearanceBoundaryPatternResponse{{INDEX}} = appearanceBoundaryPattern{{INDEX}};
#endif
            appearanceBoundaryMask{{INDEX}} = clamp(1.0 - appearanceBoundaryRawNorm{{INDEX}} + appearanceBoundaryPatternResponse{{INDEX}}, 0.0, 1.0) * {{PATTERN_OPACITY}};
          }
#else
          float appearanceBoundaryPatternExp{{INDEX}} = {{PATTERN_EXPONENT}};
          bool appearanceBoundaryNeedsPattern{{INDEX}} = false;
          if (appearanceBoundaryPatternExp{{INDEX}} == 0.0) {
            appearanceBoundaryMask{{INDEX}} = clamp(2.0 - appearanceBoundaryRawNorm{{INDEX}}, 0.0, 1.0) * {{PATTERN_OPACITY}};
          } else if (appearanceBoundaryPatternExp{{INDEX}} < 0.0) {
            if (appearanceBoundaryRawNorm{{INDEX}} <= 1.0) {
              appearanceBoundaryMask{{INDEX}} = {{PATTERN_OPACITY}};
            } else if (
              appearanceBoundaryRawNorm{{INDEX}} > 2.0 &&
              pow(appearanceBoundaryRawNorm{{INDEX}} - 1.0, 1.0 / appearanceBoundaryPatternExp{{INDEX}}) <= 0.0001
            ) {
              appearanceBoundaryMask{{INDEX}} = 0.0;
            } else {
              appearanceBoundaryNeedsPattern{{INDEX}} = true;
            }
          } else {
            if (appearanceBoundaryRawNorm{{INDEX}} >= 2.0) {
              appearanceBoundaryMask{{INDEX}} = 0.0;
            } else if (appearanceBoundaryRawNorm{{INDEX}} <= 0.0) {
              appearanceBoundaryMask{{INDEX}} = {{PATTERN_OPACITY}};
            } else {
              appearanceBoundaryNeedsPattern{{INDEX}} = true;
            }
          }
          if (appearanceBoundaryNeedsPattern{{INDEX}}) {
#if {{PATTERN_MODEL}} == 0
            mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterContactFoamVoronoi( input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#elif {{PATTERN_MODEL}} == 1
            mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterAnimatedVoronoiF1( input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#else
            mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterShorelineBreakerBand( appearanceBoundaryField{{INDEX}}, input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#endif
#if {{INVERT_PATTERN}} == 1
            float appearanceBoundaryPatternResponse{{INDEX}} = pow(max(abs(1.0 - float(appearanceBoundaryPattern{{INDEX}})), 0.0001), appearanceBoundaryPatternExp{{INDEX}});
#else
            float appearanceBoundaryPatternResponse{{INDEX}} = pow(max(abs(float(appearanceBoundaryPattern{{INDEX}})), 0.0001), appearanceBoundaryPatternExp{{INDEX}});
#endif
            appearanceBoundaryMask{{INDEX}} = clamp(1.0 - appearanceBoundaryRawNorm{{INDEX}} + appearanceBoundaryPatternResponse{{INDEX}}, 0.0, 1.0) * {{PATTERN_OPACITY}};
          }
#endif
#else
#if {{PATTERN_MODEL}} == 0
          mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterContactFoamVoronoi( input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#elif {{PATTERN_MODEL}} == 1
          mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterAnimatedVoronoiF1( input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#else
          mediump float appearanceBoundaryPattern{{INDEX}} = evaluateWaterShorelineBreakerBand( appearanceBoundaryField{{INDEX}}, input.worldPosition.xz, {{PATTERN_TIME}}, {{PATTERN_WORLD_SCALE}}, {{PATTERN_TIME_RATE}}, {{PATTERN_WEIGHTS}}, {{PATTERN_LACUNARITY}} );
#endif

#if {{PATTERN_RESPONSE}} == 0
#if {{INVERT_PATTERN}} == 1
          mediump float appearanceBoundaryPatternResponse{{INDEX}} = 1.0 - appearanceBoundaryPattern{{INDEX}};
#else
          mediump float appearanceBoundaryPatternResponse{{INDEX}} = appearanceBoundaryPattern{{INDEX}};
#endif
#else
#if {{INVERT_PATTERN}} == 1
          float appearanceBoundaryPatternResponse{{INDEX}} = pow(max(abs(1.0 - float(appearanceBoundaryPattern{{INDEX}})), 0.0001), {{PATTERN_EXPONENT}});
#else
          float appearanceBoundaryPatternResponse{{INDEX}} = pow(max(abs(float(appearanceBoundaryPattern{{INDEX}})), 0.0001), {{PATTERN_EXPONENT}});
#endif
#endif

#if {{PATTERN_COMBINE}} == 0
          appearanceBoundaryMask{{INDEX}} = appearanceBoundaryMask{{INDEX}} * appearanceBoundaryPatternResponse{{INDEX}} * {{PATTERN_OPACITY}};
#else
          appearanceBoundaryMask{{INDEX}} = clamp(appearanceBoundaryMask{{INDEX}} + appearanceBoundaryPatternResponse{{INDEX}}, 0.0, 1.0) * {{PATTERN_OPACITY}};
#endif
#endif
        } else {
          appearanceBoundaryMask{{INDEX}} = 0.0;
        }
#endif

#if {{USE_OBSTACLE_BEHIND_GATE}} == 1
        appearanceBoundaryMask{{INDEX}} *= centeredDepthBehind;
#endif
#if {{USE_MACRO_FEATURE_SWITCHES}} == 1
#if {{OUTPUT_ALPHA}} == 1
        appearanceCoastalAlpha = max(
          appearanceCoastalAlpha,
          appearanceBoundaryMask{{INDEX}} * {{BOUNDARY_ALPHA}}
        );
#endif
#if {{EMIT_CONTACT_FOAM}} == 1 || {{OUTPUT_COLOR}} == 1 || {{OUTPUT_ROUGHNESS}} == 1 || {{OUTPUT_REFRACTION}} == 1
#ifndef MATERIAL_WATER_DISABLE_BOUNDARY_MATERIAL
#if {{EMIT_CONTACT_FOAM}} == 1
        contactFoamMask = max(contactFoamMask, appearanceBoundaryMask{{INDEX}});
#endif
#if {{OUTPUT_COLOR}} == 1
#if {{COLOR_ALBEDO}} == 1
        mediump float albedoWeight{{INDEX}} = clamp(appearanceBoundaryMask{{INDEX}}, 0.0, 1.0);
        appearanceBoundaryAlbedo = mix(appearanceBoundaryAlbedo, {{BOUNDARY_COLOR}}, albedoWeight{{INDEX}});
        appearanceBoundaryAlbedoWeight = mix(appearanceBoundaryAlbedoWeight, 1.0, albedoWeight{{INDEX}});
#else
        appearanceBoundaryColor += appearanceBoundaryMask{{INDEX}} * {{BOUNDARY_COLOR}};
#endif
#endif
#if {{OUTPUT_ROUGHNESS}} == 1
        appearanceBoundaryRoughness += appearanceBoundaryMask{{INDEX}} * {{BOUNDARY_ROUGHNESS}};
#endif
#if {{OUTPUT_REFRACTION}} == 1
        appearanceBoundaryRefractionSuppression = max(
          appearanceBoundaryRefractionSuppression,
          appearanceBoundaryMask{{INDEX}} * {{BOUNDARY_REFRACTION_SUPPRESSION}}
        );
#endif
#endif
#endif
#else
#if {{EMIT_CONTACT_FOAM}} == 1
        contactFoamMask = max(
          contactFoamMask,
          appearanceBoundaryMask{{INDEX}}
            * {{BOUNDARY_MATERIAL_ENABLED}}
        );
#endif
#if {{OUTPUT_ALPHA}} == 1
        appearanceCoastalAlpha = max(
          appearanceCoastalAlpha,
          appearanceBoundaryMask{{INDEX}} * {{BOUNDARY_ALPHA}}
        );
#endif
#if {{OUTPUT_COLOR}} == 1
#if {{COLOR_ALBEDO}} == 1
        mediump float albedoWeight{{INDEX}} = clamp(appearanceBoundaryMask{{INDEX}} * {{BOUNDARY_MATERIAL_ENABLED}}, 0.0, 1.0);
        appearanceBoundaryAlbedo = mix(appearanceBoundaryAlbedo, {{BOUNDARY_COLOR}}, albedoWeight{{INDEX}});
        appearanceBoundaryAlbedoWeight = mix(appearanceBoundaryAlbedoWeight, 1.0, albedoWeight{{INDEX}});
#else
        appearanceBoundaryColor += appearanceBoundaryMask{{INDEX}}
          * {{BOUNDARY_COLOR}}
          * {{BOUNDARY_MATERIAL_ENABLED}};
#endif
#endif
#if {{OUTPUT_ROUGHNESS}} == 1
        appearanceBoundaryRoughness += appearanceBoundaryMask{{INDEX}}
          * {{BOUNDARY_ROUGHNESS}}
          * {{BOUNDARY_MATERIAL_ENABLED}};
#endif
#if {{OUTPUT_REFRACTION}} == 1
        appearanceBoundaryRefractionSuppression = max(
          appearanceBoundaryRefractionSuppression,
          appearanceBoundaryMask{{INDEX}}
            * {{BOUNDARY_REFRACTION_SUPPRESSION}}
            * {{BOUNDARY_MATERIAL_ENABLED}}
        );
#endif
#endif
#endif
