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
            // rgb: albedo, w: peak density
            vec4 camera_LFVColorDensity[8];
            // x: shape (0=Box, 1=Sphere), y: edgeFalloff, z: heightFalloff, w: anisotropy g
            vec4 camera_LFVParams[8];
        #endif
    #endif

    #if defined(CAMERA_FOG_COLOR_SKY) || (CAMERA_FOG_MODE == 2 && defined(MATERIAL_IS_TRANSPARENT))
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

        vec3 evalFogSceneSkyRadiance(vec3 rayDir) {
            #ifdef SCENE_USE_SPECULAR_ENV
                return textureLod(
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
                return max(l0 + l1 + l2, vec3(0.0)) * scene_EnvMapLight.diffuseIntensity;
            #else
                return scene_EnvMapLight.diffuse * scene_EnvMapLight.diffuseIntensity;
            #endif
        }
    #endif

    // Analytic exponential height fog optical depth along a segment of length `dist`
    // from altitude `originY` to `targetY`, starting at `startDistance`.
    float computeHeightFogOpticalDepth(float originY, float targetY, float dist, float startDistance) {
        float density = camera_FogParams.x;
        float baseHeight = camera_FogParams.y;
        float heightFalloff = camera_FogParams.z;

        float effectiveDist = max(dist - startDistance, 0.0);
        if (density <= 0.0 || effectiveDist <= 0.0) {
            return 0.0;
        }

        float startFraction = startDistance / max(dist, 1e-6);
        float y0 = mix(originY, targetY, startFraction);
        float a = heightFalloff * (y0 - baseHeight);
        float b = heightFalloff * (targetY - baseHeight);

        float minExp = clamp(min(a, b), -40.0, 80.0);
        float delta = abs(b - a);
        float phi = delta > 1e-3 ? (1.0 - exp(-delta)) / delta : (1.0 - delta * (0.5 - delta * 0.16666667));
        return density * effectiveDist * exp(-minExp) * phi;
    }

    float computeHeightFogFactorWithStart(float originY, float targetY, float dist, float startDistance) {
        float maxOpacity = camera_FogColor.a;
        if (maxOpacity <= 0.0) {
            return 0.0;
        }
        float opticalDepth = computeHeightFogOpticalDepth(originY, targetY, dist, startDistance);
        return min(1.0 - exp(-opticalDepth), maxOpacity);
    }

    float computeHeightFogFactor(float originY, float targetY, float dist) {
        #if CAMERA_FOG_MODE == 1
            return computeHeightFogFactorWithStart(originY, targetY, dist, camera_FogParams.w);
        #elif CAMERA_FOG_MODE == 2
            #ifdef MATERIAL_IS_TRANSPARENT
                return computeHeightFogFactorWithStart(originY, targetY, dist, camera_FogParams.w);
            #else
                // FogVolumetricPass integrates [startDistance, volumetricCutoff] capped at maxOpacity;
                // opaque surfaces integrate ONLY the residual far factor so T_near * T_far == max(exp(-(tau_near + tau_far)), 1 - maxOpacity).
                float startDist = camera_FogParams.w;
                float volCutoff = camera_VolumetricParams.x;
                float maxOpacity = camera_FogColor.a;
                if (maxOpacity <= 0.0) {
                    return 0.0;
                }
                if (volCutoff <= startDist) {
                    return computeHeightFogFactorWithStart(originY, targetY, dist, startDist);
                }
                if (dist <= volCutoff) {
                    return 0.0;
                }
                float tMin = 1.0 - maxOpacity;
                float yCut = mix(originY, targetY, volCutoff / max(dist, 1e-6));
                float tauNear = computeHeightFogOpticalDepth(originY, yCut, volCutoff, startDist);
                float tNear = max(exp(-tauNear), tMin);
                float tauFar = computeHeightFogOpticalDepth(yCut, targetY, dist - volCutoff, 0.0);
                float tTotal = max(exp(-(tauNear + tauFar)), tMin);
                return clamp(1.0 - tTotal / max(tNear, 1e-6), 0.0, 1.0);
            #endif
        #else
            return 0.0;
        #endif
    }

    vec3 getFogColor(vec3 rayDir) {
        #ifdef CAMERA_FOG_COLOR_SKY
            return evalFogSceneSkyRadiance(rayDir) * camera_FogColor.rgb;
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
        float evalTransparentLFVShapeDensity(vec3 q, float peakDensity, float shape, float edgeFalloff, float heightFalloff) {
            float edgeWeight = 1.0;
            if (shape > 0.5) {
                float distNorm = length(q);
                if (distNorm >= 1.0) return 0.0;
                if (edgeFalloff > 1e-4) {
                    float w = 1.0 - smoothstep(max(1.0 - edgeFalloff, 0.0), 1.0, distNorm);
                    edgeWeight = w * w;
                }
            } else {
                vec3 aq = abs(q);
                if (max(max(aq.x, aq.y), aq.z) >= 1.0) return 0.0;
                if (edgeFalloff > 1e-4) {
                    float inner = max(1.0 - edgeFalloff, 0.0);
                    vec3 w = 1.0 - smoothstep(vec3(inner), vec3(1.0), aq);
                    float prod = w.x * w.y * w.z;
                    edgeWeight = prod * prod;
                }
            }
            float heightWeight = heightFalloff > 1e-4 ? exp(-heightFalloff * (q.y * 0.5 + 0.5) * 4.0) : 1.0;
            return peakDensity * edgeWeight * heightWeight;
        }

        void integrateTransparentLFVSpan(
            vec3 rayOrigin,
            vec3 rayDir,
            float originY,
            float spanMin,
            float spanMax,
            float volCutoff,
            vec3 sceneAmbientRadiance,
            int count,
            float tMinArr[8],
            float tMaxArr[8],
            inout float localTrans,
            inout vec3 localAmbient
        ) {
            if (spanMax <= spanMin) return;
            float dt = (spanMax - spanMin) * 0.125;
            for (int s = 0; s < 8; s++) {
                float t = spanMin + (float(s) + 0.5) * dt;
                vec3 posWS = rayOrigin + rayDir * t;
                float sigmaL = 0.0;
                vec3 albedoSum = vec3(0.0);
                for (int i = 0; i < 8; i++) {
                    if (i >= count) break;
                    if (t < tMinArr[i] || t > tMaxArr[i]) continue;
                    vec3 q = vec3(
                        dot(camera_LFVRow0[i].xyz, posWS) + camera_LFVRow0[i].w,
                        dot(camera_LFVRow1[i].xyz, posWS) + camera_LFVRow1[i].w,
                        dot(camera_LFVRow2[i].xyz, posWS) + camera_LFVRow2[i].w
                    );
                    vec4 cd = camera_LFVColorDensity[i];
                    vec4 pr = camera_LFVParams[i];
                    float dens = evalTransparentLFVShapeDensity(q, cd.w, pr.x, pr.y, pr.z);
                    if (dens > 1e-6) {
                        sigmaL += dens;
                        albedoSum += cd.rgb * dens;
                    }
                }
                if (sigmaL > 1e-6) {
                    float stepExt = exp(-sigmaL * dt);
                    float globalVis = volCutoff > 0.0
                        ? (1.0 - computeHeightFogFactorWithStart(originY, originY + rayDir.y * min(t, volCutoff), min(t, volCutoff), camera_FogParams.w))
                        : 1.0;
                    localAmbient += (albedoSum / sigmaL) * sceneAmbientRadiance * (globalVis * localTrans * (1.0 - stepExt));
                    localTrans *= stepExt;
                }
            }
        }

        void evalTransparentLocalFog(
            vec3 rayOrigin,
            vec3 rayDir,
            float originY,
            float fragDist,
            float opaqueDist,
            float volCutoff,
            vec3 sceneAmbientRadiance,
            out float localTransBefore,
            out float localTransTotal,
            out vec3 localAmbientBefore,
            out vec3 localAmbientTotal,
            out bool hasBackVolume
        ) {
            localTransBefore = 1.0;
            localAmbientBefore = vec3(0.0);
            hasBackVolume = false;

            int count = int(camera_LFVCount + 0.5);
            float tMinArr[8];
            float tMaxArr[8];
            float frontMin = fragDist;
            float frontMax = 0.0;
            float backMin = opaqueDist;
            float backMax = fragDist;

            for (int i = 0; i < 8; i++) {
                tMinArr[i] = 0.0;
                tMaxArr[i] = -1.0;
                if (i >= count) continue;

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
                if (camera_LFVParams[i].x > 0.5) {
                    float a = dot(dL, dL);
                    float b = dot(oL, dL);
                    float disc = b * b - a * (dot(oL, oL) - 1.0);
                    if (disc > 0.0) {
                        float sq = sqrt(disc);
                        float invA = 1.0 / max(a, 1e-6);
                        tEnter = (-b - sq) * invA;
                        tExit = (-b + sq) * invA;
                    }
                } else {
                    vec3 invD = 1.0 / mix(dL, vec3(1e-6), lessThan(abs(dL), vec3(1e-6)));
                    vec3 t0 = (-1.0 - oL) * invD;
                    vec3 t1 = (1.0 - oL) * invD;
                    vec3 tMinV = min(t0, t1);
                    vec3 tMaxV = max(t0, t1);
                    tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
                    tExit = min(min(tMaxV.x, tMaxV.y), tMaxV.z);
                }

                float c0 = max(tEnter, 0.0);
                float c1 = min(tExit, opaqueDist);
                if (c1 <= c0) continue;

                tMinArr[i] = c0;
                tMaxArr[i] = c1;
                if (c0 < fragDist) {
                    frontMin = min(frontMin, c0);
                    frontMax = max(frontMax, min(c1, fragDist));
                }
                if (c1 > fragDist) {
                    hasBackVolume = true;
                    backMin = min(backMin, max(c0, fragDist));
                    backMax = max(backMax, c1);
                }
            }

            // Integrate [frontMin, frontMax] strictly in front of fragDist (zero color leak from rear volumes),
            // then continue over [backMin, backMax] to compute total ambient for exact light-only excess separation.
            integrateTransparentLFVSpan(rayOrigin, rayDir, originY, frontMin, frontMax, volCutoff, sceneAmbientRadiance, count, tMinArr, tMaxArr, localTransBefore, localAmbientBefore);
            localTransTotal = localTransBefore;
            localAmbientTotal = localAmbientBefore;
            integrateTransparentLFVSpan(rayOrigin, rayDir, originY, backMin, backMax, volCutoff, sceneAmbientRadiance, count, tMinArr, tMaxArr, localTransTotal, localAmbientTotal);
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

                float localTransBefore = 1.0;
                float localTransTotal = 1.0;
                vec3 localAmbientBefore = vec3(0.0);
                vec3 localAmbientTotal = vec3(0.0);
                bool hasBackVolume = false;
                if (camera_LFVCount > 0.5) {
                    vec3 sceneAmbientRadiance = evalFogSceneSkyRadiance(rayDir);
                    evalTransparentLocalFog(
                        rayOrigin,
                        rayDir,
                        originY,
                        dist,
                        opaqueDist,
                        volCutoff,
                        sceneAmbientRadiance,
                        localTransBefore,
                        localTransTotal,
                        localAmbientBefore,
                        localAmbientTotal,
                        hasBackVolume
                    );
                }

                #ifdef MATERIAL_BLEND_ADDITIVE
                    color.rgb *= (1.0 - fogFactor) * localTransBefore;
                #else
                    vec3 fogCol = getFogColor(rayDir);
                    vec3 globalOpaqueAmbient = globalOpaqueFog * fogCol;
                    vec3 lightOnlyExcess = max(volSample.rgb - globalOpaqueAmbient - localAmbientTotal, vec3(0.0));

                    float globalRatio = volCutoff > 0.0
                        ? clamp((dist - camera_FogParams.w) / max(nearLimit - camera_FogParams.w, 1e-4), 0.0, 1.0)
                        : 0.0;
                    float localLightFrac = (1.0 - localTransTotal) > 1e-4
                        ? (hasBackVolume ? clamp((1.0 - localTransBefore) / (1.0 - localTransTotal), 0.0, 1.0) : 1.0)
                        : 0.0;
                    float lightScale = volCutoff > 0.0
                        ? ((1.0 - localTransTotal) > 1e-4 ? mix(globalRatio, localLightFrac, 1.0 - localTransTotal) : globalRatio)
                        : localLightFrac;

                    color.rgb = color.rgb * ((1.0 - fogFactor) * localTransBefore)
                        + (fogFactor * fogCol) * localTransBefore
                        + localAmbientBefore
                        + lightOnlyExcess * lightScale;
                #endif
                return color;
            }
        #endif

        return compositeFog(color, fogFactor, rayDir);
    }
#endif

#endif
