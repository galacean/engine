        mediump vec3 waterDiffuseLighting;
        mediump vec3 directSpecularRadiance = vec3(0.0);
        {
          vec3 directDiffuseRadiance = vec3(0.0);
          vec3 rawDirectSpecularRadiance = vec3(0.0);
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
          mediump float cloudShadowAttenuation = input.cloudShadow;
#else
          mediump float cloudShadowAttenuation = 1.0;
#endif
          evaluateWaterSurfaceDirectionalLighting(
            cloudShadowAttenuation,
            surfaceNormalWS,
            viewDirection,
            normalDotView,
            fresnelF0,
            effectiveSurfaceRoughness,
            directDiffuseRadiance,
            rawDirectSpecularRadiance
          );
#ifndef MATERIAL_WATER_DISABLE_DIRECT_SPECULAR
          directSpecularRadiance = rawDirectSpecularRadiance;
#endif
          mediump vec3 ambientDiffuse = waterSurfaceAppearanceAmbientIrradiance(surfaceNormalWS)
            / WATER_SURFACE_PI;
          waterDiffuseLighting = max(ambientDiffuse + directDiffuseRadiance, vec3(0.0));
        }