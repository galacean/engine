#ifndef FOG_INCLUDED
#define FOG_INCLUDED

#if CAMERA_FOG_MODE != 0
    // rgb: constant fog color (Constant mode) or tint multiplier (Sky mode); a: maxOpacity
    vec4 camera_FogColor;
    // x: density, y: baseHeight, z: heightFalloff, w: startDistance
    vec4 camera_FogParams;

    #if CAMERA_FOG_MODE == 2
        // x: global 3D volumetric cutoff distance,
        // y: camera near, z: camera far, w: screen flipY sign (+1 for FBO, -1 for default framebuffer)
        vec4 camera_VolumetricParams;

        #ifdef MATERIAL_IS_TRANSPARENT
            sampler2D camera_VolumetricFogTexture;
            highp sampler2D camera_DepthTexture;
            // xy: 1/vpW, 1/vpH; zw: -vpX/vpW, -vpY/vpH
            vec4 camera_VolumetricScreenParams;
        #endif
    #endif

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
    // from altitude `originY` to `targetY`, starting at `startDistance`.
    float computeHeightFogFactorWithStart(float originY, float targetY, float dist, float startDistance) {
        float density = camera_FogParams.x;
        float baseHeight = camera_FogParams.y;
        float heightFalloff = camera_FogParams.z;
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
    }

    float computeHeightFogFactor(float originY, float targetY, float dist) {
        #if CAMERA_FOG_MODE == 1
            return computeHeightFogFactorWithStart(originY, targetY, dist, camera_FogParams.w);
        #elif CAMERA_FOG_MODE == 2
            #ifdef MATERIAL_IS_TRANSPARENT
                return computeHeightFogFactorWithStart(originY, targetY, dist, camera_FogParams.w);
            #else
                // Stage 5 FogVolumetricPass handles [startDistance, volumetricCutoff];
                // opaque surfaces integrate only the far tail beyond volumetricCutoff (zero double-fogging).
                float effectiveStart = max(camera_FogParams.w, camera_VolumetricParams.x);
                return computeHeightFogFactorWithStart(originY, targetY, dist, effectiveStart);
            #endif
        #else
            return 0.0;
        #endif
    }

    // Analytic infinite-distance limit of exponential height fog for sky rendering.
    float computeSkyFogFactor(vec3 rayDir, float cameraHeight) {
        #if CAMERA_FOG_MODE == 1 || CAMERA_FOG_MODE == 2
            float density = camera_FogParams.x;
            float baseHeight = camera_FogParams.y;
            float heightFalloff = camera_FogParams.z;
            #if CAMERA_FOG_MODE == 2
                float startDistance = max(camera_FogParams.w, camera_VolumetricParams.x);
            #else
                float startDistance = camera_FogParams.w;
            #endif
            float maxOpacity = camera_FogColor.a;

            if (density <= 0.0 || maxOpacity <= 0.0) {
                return 0.0;
            }

            float kDy = heightFalloff * rayDir.y;
            if (kDy <= 1e-6) {
                return maxOpacity;
            }

            float y0 = cameraHeight + startDistance * rayDir.y;
            float a = clamp(heightFalloff * (y0 - baseHeight), -40.0, 80.0);
            float opticalDepth = density * exp(-a) / kDy;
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
            float originY = (positionWS - cameraForward * dist).y;
        #else
            vec3 ray = positionWS - cameraPos;
            float dist = length(ray);
            vec3 rayDir = dist > 1e-6 ? ray / dist : cameraForward;
            float originY = cameraPos.y;
        #endif

        float fogFactor = computeHeightFogFactor(originY, positionWS.y, dist);

        #if CAMERA_FOG_MODE == 2 && defined(MATERIAL_IS_TRANSPARENT)
            if (camera_VolumetricScreenParams.x > 0.0) {
                vec2 rawUV = gl_FragCoord.xy * camera_VolumetricScreenParams.xy + camera_VolumetricScreenParams.zw;
                vec2 screenUV = vec2(rawUV.x, camera_VolumetricParams.w > 0.0 ? rawUV.y : (1.0 - rawUV.y));
                screenUV = clamp(screenUV, vec2(0.0), vec2(1.0));

                vec4 volSample = texture2D(camera_VolumetricFogTexture, screenUV);
                float rawDepth = texture2D(camera_DepthTexture, screenUV).r;
                float nearP = camera_VolumetricParams.y;
                float farP = camera_VolumetricParams.z;
                #ifdef CAMERA_ORTHOGRAPHIC
                    float opaqueDist = nearP + (farP - nearP) * rawDepth;
                #else
                    float eyeDepth = (nearP * farP) / max(farP - rawDepth * (farP - nearP), 1e-6);
                    float opaqueDist = eyeDepth / max(dot(rayDir, cameraForward), 0.1);
                #endif

                float volCutoff = camera_VolumetricParams.x;
                float nearLimit = min(opaqueDist, volCutoff);
                float globalOpaqueFog = computeHeightFogFactorWithStart(
                    originY,
                    originY + rayDir.y * nearLimit,
                    nearLimit,
                    camera_FogParams.w
                );
                float globalRatio = clamp(
                    (dist - camera_FogParams.w) / max(nearLimit - camera_FogParams.w, 1e-4),
                    0.0,
                    1.0
                );

                #ifdef MATERIAL_BLEND_ADDITIVE
                    color.rgb *= (1.0 - fogFactor);
                #else
                    vec3 fogCol = getFogColor(rayDir);
                    vec3 globalOpaqueAmbient = globalOpaqueFog * fogCol;
                    vec3 excessScatter = max(volSample.rgb - globalOpaqueAmbient, vec3(0.0));
                    color.rgb = mix(color.rgb, fogCol, fogFactor) + excessScatter * globalRatio;
                #endif
                return color;
            }
        #endif

        return compositeFog(color, fogFactor, rayDir);
    }

    vec4 applySkyFog(vec4 color, vec3 rayDir, float cameraHeight) {
        float fogFactor = computeSkyFogFactor(rayDir, cameraHeight);
        return compositeFog(color, fogFactor, rayDir);
    }
#endif

#endif
