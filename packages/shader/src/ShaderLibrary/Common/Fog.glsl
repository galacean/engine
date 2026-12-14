#ifndef FOG_INCLUDED
#define FOG_INCLUDED

#if CAMERA_FOG_MODE != 0
    // rgb: constant fog color (Constant mode) or tint multiplier (Sky mode); a: maxOpacity
    vec4 camera_FogColor;
    // x: density, y: baseHeight, z: heightFalloff, w: startDistance
    vec4 camera_FogParams;

    #if CAMERA_FOG_MODE == 2
        // x: global 3D volumetric cutoff distance (0 when only local fog volumes are active),
        // y: camera near, z: camera far, w: screen flipY sign (+1 for FBO, -1 for default framebuffer)
        vec4 camera_VolumetricParams;

        #ifdef MATERIAL_IS_TRANSPARENT
            sampler2D camera_VolumetricFogTexture;
            highp sampler2D camera_DepthTexture;
            // xy: 1/vpW, 1/vpH; zw: -vpX/vpW, -vpY/vpH
            vec4 camera_VolumetricScreenParams;
            float camera_LFVCount;
            vec4 camera_LFVRow0[8];
            vec4 camera_LFVRow1[8];
            vec4 camera_LFVRow2[8];
            // x: shape (0=Box, 1=Sphere), y: density, z: unused, w: unused
            vec4 camera_LFVParams[8];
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

    #if CAMERA_FOG_MODE == 2 && defined(MATERIAL_IS_TRANSPARENT)
        void evalTransparentLocalFogCoverage(
            vec3 rayOrigin,
            vec3 rayDir,
            float fragDist,
            float opaqueDist,
            out float sumBefore,
            out float sumTotal
        ) {
            sumBefore = 0.0;
            sumTotal = 0.0;
            int count = int(camera_LFVCount + 0.5);
            for (int i = 0; i < 8; i++) {
                if (i >= count) break;
                vec4 r0 = camera_LFVRow0[i];
                vec4 r1 = camera_LFVRow1[i];
                vec4 r2 = camera_LFVRow2[i];
                vec3 oL = vec3(
                    dot(r0.xyz, rayOrigin) + r0.w,
                    dot(r1.xyz, rayOrigin) + r1.w,
                    dot(r2.xyz, rayOrigin) + r2.w
                );
                vec3 dL = vec3(
                    dot(r0.xyz, rayDir),
                    dot(r1.xyz, rayDir),
                    dot(r2.xyz, rayDir)
                );

                float tEnter = 0.0;
                float tExit = -1.0;
                float shape = camera_LFVParams[i].x;
                if (shape > 0.5) {
                    float a = dot(dL, dL);
                    float b = dot(oL, dL);
                    float c = dot(oL, oL) - 1.0;
                    float disc = b * b - a * c;
                    if (disc > 0.0) {
                        float sq = sqrt(disc);
                        float invA = 1.0 / max(a, 1e-6);
                        tEnter = (-b - sq) * invA;
                        tExit = (-b + sq) * invA;
                    }
                } else {
                    vec3 safeD = mix(dL, vec3(1e-6), lessThan(abs(dL), vec3(1e-6)));
                    vec3 invD = 1.0 / safeD;
                    vec3 t0 = (-1.0 - oL) * invD;
                    vec3 t1 = (1.0 - oL) * invD;
                    vec3 tMinV = min(t0, t1);
                    vec3 tMaxV = max(t0, t1);
                    tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
                    tExit = min(min(tMaxV.x, tMaxV.y), tMaxV.z);
                }

                if (tExit > tEnter) {
                    float dens = camera_LFVParams[i].y;
                    sumBefore += max(min(tExit, fragDist) - max(tEnter, 0.0), 0.0) * dens;
                    sumTotal += max(min(tExit, opaqueDist) - max(tEnter, 0.0), 0.0) * dens;
                }
            }
        }
    #endif

    vec4 applyHeightFog(vec4 color, vec3 positionWS, vec3 cameraPos, vec3 cameraForward) {
        #ifdef CAMERA_ORTHOGRAPHIC
            float dist = max(dot(positionWS - cameraPos, cameraForward), 0.0);
            vec3 rayDir = cameraForward;
            vec3 rayOrigin = positionWS - cameraForward * dist;
            float originY = rayOrigin.y;
        #else
            vec3 ray = positionWS - cameraPos;
            float dist = length(ray);
            vec3 rayDir = dist > 1e-6 ? ray / dist : cameraForward;
            vec3 rayOrigin = cameraPos;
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
                float nearLimit = volCutoff > 0.0 ? min(opaqueDist, volCutoff) : opaqueDist;

                float globalOpaqueFog = volCutoff > 0.0
                    ? computeHeightFogFactorWithStart(originY, originY + rayDir.y * nearLimit, nearLimit, camera_FogParams.w)
                    : 0.0;
                float globalOpaqueTrans = max(1.0 - globalOpaqueFog, 1e-4);
                float localOpaqueTrans = clamp(volSample.a / globalOpaqueTrans, 1e-4, 1.0);

                float lfvBefore = 0.0;
                float lfvTotal = 0.0;
                if (camera_LFVCount > 0.5) {
                    evalTransparentLocalFogCoverage(rayOrigin, rayDir, dist, opaqueDist, lfvBefore, lfvTotal);
                }

                float localRatio = lfvTotal > 1e-6 ? clamp(lfvBefore / lfvTotal, 0.0, 1.0) : 0.0;
                float localTrans = lfvTotal > 1e-6 ? pow(localOpaqueTrans, localRatio) : 1.0;

                float globalRatio = volCutoff > 0.0
                    ? clamp((dist - camera_FogParams.w) / max(nearLimit - camera_FogParams.w, 1e-4), 0.0, 1.0)
                    : 0.0;

                #ifdef MATERIAL_BLEND_ADDITIVE
                    color.rgb *= (1.0 - fogFactor) * localTrans;
                #else
                    vec3 fogCol = getFogColor(rayDir);
                    vec3 globalOpaqueAmbient = globalOpaqueFog * fogCol;
                    vec3 excessScatter = max(volSample.rgb - globalOpaqueAmbient, vec3(0.0));

                    float localScatterFrac = lfvTotal > 1e-6
                        ? (localOpaqueTrans < 0.999 ? (1.0 - localTrans) / max(1.0 - localOpaqueTrans, 1e-4) : localRatio)
                        : 0.0;
                    float scatterScale = volCutoff > 0.0
                        ? (lfvTotal > 1e-6 ? mix(globalRatio, localScatterFrac, 1.0 - localOpaqueTrans) : globalRatio)
                        : localScatterFrac;

                    color.rgb = color.rgb * ((1.0 - fogFactor) * localTrans)
                        + (fogFactor * fogCol) * localTrans
                        + excessScatter * scatterScale;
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
