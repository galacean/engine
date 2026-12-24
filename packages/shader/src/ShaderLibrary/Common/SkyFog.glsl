#ifndef SKY_FOG_INCLUDED
#define SKY_FOG_INCLUDED

#include "ShaderLibrary/Common/Fog.glsl"

#if CAMERA_FOG_MODE != 0
    // Analytic infinite-distance limit of exponential height fog for sky rendering.
    float computeSkyFogFactor(vec3 rayDir, float cameraHeight) {
        #if CAMERA_FOG_MODE == 1 || CAMERA_FOG_MODE == 2
            float density = camera_FogParams.x;
            float baseHeight = camera_FogParams.y;
            float heightFalloff = camera_FogParams.z;
            float startDistance = camera_FogParams.w;
            float maxOpacity = camera_FogColor.a;

            if (density <= 0.0 || maxOpacity <= 0.0) {
                return 0.0;
            }

            float kDy = heightFalloff * rayDir.y;
            #if CAMERA_FOG_MODE == 2
                float volCutoff = camera_VolumetricParams.x;
                if (volCutoff > startDistance) {
                    float tMin = 1.0 - maxOpacity;
                    float yCut = cameraHeight + volCutoff * rayDir.y;
                    float tauNear = computeHeightFogOpticalDepth(cameraHeight, yCut, volCutoff, startDistance);
                    float tNear = max(exp(-tauNear), tMin);
                    float tTotal = tMin;
                    if (kDy > 1e-6) {
                        float a = clamp(heightFalloff * (yCut - baseHeight), -40.0, 80.0);
                        float tauFar = density * exp(-a) / kDy;
                        tTotal = max(exp(-(tauNear + tauFar)), tMin);
                    }
                    return clamp(1.0 - tTotal / max(tNear, 1e-6), 0.0, 1.0);
                }
            #endif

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

    vec4 applySkyFog(vec4 color, vec3 rayDir, float cameraHeight) {
        float fogFactor = computeSkyFogFactor(rayDir, cameraHeight);
        return compositeFog(color, fogFactor, rayDir);
    }
#endif

#endif
