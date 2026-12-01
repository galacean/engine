        mediump vec3 surfaceNormalWS = safeNormalize3(input.macroNormalWS, input.macroNormalWS);
{{APPEARANCE_NORMAL_STATEMENTS}}
#if {{CONNECTION_BEFORE_RAIN}}
#ifdef MATERIAL_WATER_CONNECTIONS
        surfaceNormalWS = normalize(mix(vec3(0.0, 1.0, 0.0), surfaceNormalWS, connectionFacts.x));
#endif
#endif
{{RAIN_NORMAL_STATEMENTS}}
#if !{{CONNECTION_BEFORE_RAIN}}
#ifdef MATERIAL_WATER_CONNECTIONS
        surfaceNormalWS = normalize(mix(vec3(0.0, 1.0, 0.0), surfaceNormalWS, connectionFacts.x));
#endif
#endif
