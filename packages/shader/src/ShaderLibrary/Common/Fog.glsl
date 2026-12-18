#ifndef FOG_INCLUDED
#define FOG_INCLUDED

#if CAMERA_FOG_MODE != 0
    // rgb: constant fog color (Constant mode) or tint multiplier (Sky mode); a: maxOpacity
    vec4 camera_FogColor;
    // x: density, y: baseHeight, z: heightFalloff, w: startDistance
    vec4 camera_FogParams;

    #ifdef CAMERA_FOG_COLOR_SKY
        #ifndef ENV_MAP_LIGHT_INCLUDED
        #define ENV_MAP_LIGHT_INCLUDED
        struct EnvMapLight {
            vec3 diffuse;
            float mipMapLevel;
            float diffuseIntensity;
            float specularIntensity;
        };

        EnvMapLight scene_EnvMapLight;

        #ifdef SCENE_USE_SH
            vec3 scene_EnvSH[9];
        #endif

        #ifdef SCENE_USE_SPECULAR_ENV
            samplerCube scene_EnvSpecularSampler;
        #endif
        #endif
    #endif

    // Analytic exponential height fog line integral along a segment of length `dist`
    // from altitude `originY` to `targetY`. Symmetric in endpoint altitudes to avoid
    // 0 * Inf overflow, with a 2nd-order Taylor guard near horizontal rays and heightFalloff == 0.
    float computeHeightFogFactor(float originY, float targetY, float dist) {
        #if CAMERA_FOG_MODE == 1
            float density = camera_FogParams.x;
            float baseHeight = camera_FogParams.y;
            float heightFalloff = camera_FogParams.z;
            float startDistance = camera_FogParams.w;
            float maxOpacity = camera_FogColor.a;

            float effectiveDist = max(dist - startDistance, 0.0);
            if (density <= 0.0 || maxOpacity <= 0.0 || effectiveDist <= 0.0) {
                return 0.0;
            }

            float startFraction = startDistance / max(dist, 1e-6);
            float y0 = mix(originY, targetY, startFraction);
            float a = heightFalloff * (y0 - baseHeight);
            float b = heightFalloff * (targetY - baseHeight);

            float minExp = clamp(min(a, b), -40.0, 80.0);
            float delta = abs(b - a);
            float phi = delta > 1e-3 ? (1.0 - exp(-delta)) / delta : (1.0 - delta * (0.5 - delta * 0.16666667));
            float opticalDepth = density * effectiveDist * exp(-minExp) * phi;

            return min(1.0 - exp(-opticalDepth), maxOpacity);
        #else
            return 0.0;
        #endif
    }

    vec3 getFogColor(vec3 rayDir) {
        #ifdef CAMERA_FOG_COLOR_SKY
            #ifdef SCENE_USE_SPECULAR_ENV
                vec3 skyColor = textureLod(
                    scene_EnvSpecularSampler,
                    rayDir,
                    scene_EnvMapLight.mipMapLevel * 0.75
                ).rgb * scene_EnvMapLight.specularIntensity;
            #elif defined(SCENE_USE_SH)
                // Deconvolve Lambertian irradiance kernels per SH band (A0=PI, A1=2*PI/3, A2=PI/4)
                // to recover exact directional sky radiance from scene_EnvSH.
                vec3 l0 = scene_EnvSH[0] * 0.31830989;
                vec3 l1 = (
                    scene_EnvSH[1] * rayDir.y +
                    scene_EnvSH[2] * rayDir.z +
                    scene_EnvSH[3] * rayDir.x
                ) * 0.47746483;
                vec3 l2 = (
                    scene_EnvSH[4] * (rayDir.y * rayDir.x) +
                    scene_EnvSH[5] * (rayDir.y * rayDir.z) +
                    scene_EnvSH[6] * (3.0 * rayDir.z * rayDir.z - 1.0) +
                    scene_EnvSH[7] * (rayDir.z * rayDir.x) +
                    scene_EnvSH[8] * (rayDir.x * rayDir.x - rayDir.y * rayDir.y)
                ) * 1.27323954;
                vec3 skyColor = max(l0 + l1 + l2, vec3(0.0)) * scene_EnvMapLight.diffuseIntensity;
            #else
                vec3 skyColor = scene_EnvMapLight.diffuse * scene_EnvMapLight.diffuseIntensity;
            #endif
            return skyColor * camera_FogColor.rgb;
        #else
            return camera_FogColor.rgb;
        #endif
    }

    vec4 compositeFog(vec4 color, float fogFactor, vec3 rayDir) {
        #if defined(MATERIAL_IS_TRANSPARENT) && defined(MATERIAL_BLEND_ADDITIVE)
            color.rgb *= (1.0 - fogFactor);
        #else
            color.rgb = mix(color.rgb, getFogColor(rayDir), fogFactor);
        #endif
        return color;
    }

    vec4 applyHeightFog(vec4 color, vec3 positionWS, vec3 cameraPos, vec3 cameraForward) {
        #ifdef CAMERA_ORTHOGRAPHIC
            float dist = max(dot(positionWS - cameraPos, cameraForward), 0.0);
            vec3 rayDir = cameraForward;
            float originY = positionWS.y - cameraForward.y * dist;
        #else
            vec3 ray = positionWS - cameraPos;
            float dist = length(ray);
            vec3 rayDir = dist > 1e-6 ? ray / dist : cameraForward;
            float originY = cameraPos.y;
        #endif

        float fogFactor = computeHeightFogFactor(originY, positionWS.y, dist);
        return compositeFog(color, fogFactor, rayDir);
    }
#endif

#endif
