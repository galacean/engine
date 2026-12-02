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
                #if {{DIRECT_SPECULAR_MODE}} == 1
                  float resolvedDirectSpecular = waterSurfaceLitDirectSpecular(
                    fresnelF0,
                    roughness,
                    normalDotLight,
                    normalDotHalf,
                    lightDotHalf
                  );
                #else
                  float resolvedDirectSpecular = waterSurfaceDirectSpecular(
                    fresnelF0,
                    roughness,
                    normalDotView,
                    normalDotLight,
                    normalDotHalf,
                    lightDotHalf
                  );
                #endif
                directDiffuseRadiance += lightRadiance * normalDotLight;
                directSpecularRadiance += lightRadiance * resolvedDirectSpecular;
              }
            }
          }
        #endif
      }
