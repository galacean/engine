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

    vec4 applySkyFog(vec4 color, vec3 rayDir, float cameraHeight) {
        float fogFactor = computeSkyFogFactor(rayDir, cameraHeight);
        return compositeFog(color, fogFactor, rayDir);
    }
#endif

#endif
