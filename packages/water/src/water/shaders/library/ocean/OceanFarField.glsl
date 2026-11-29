#ifndef WATER_OCEAN_FAR_FIELD_INCLUDED
#define WATER_OCEAN_FAR_FIELD_INCLUDED

      vec3 oceanFarFieldSafeNormalize(
        vec3 value,
        vec3 fallbackValue
      ) {
        float lengthSquared = dot(value, value);
        return lengthSquared > 0.00000001 ? value * inversesqrt(lengthSquared) : fallbackValue;
      }

      #ifdef ENGINE_NO_SRGB
      vec3 oceanFarFieldSrgbToLinear(vec3 color) {
        vec3 low = color / 12.92;
        vec3 high = pow(max((color + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
        return mix(low, high, step(vec3(0.04045), color));
      }
      #endif

      // Reflecting a normal slope doubles its angular excursion. Preserve the
      // unresolved reflection cone with one prefiltered environment lookup.
      vec3 oceanFarReflectionDirection(vec3 viewDirection) {
        vec3 direction = reflect(-viewDirection, vec3(0.0, 1.0, 0.0));
        direction.y = sqrt(direction.y * direction.y + 4.0 * material_OceanFarReflectionFilter.y);
        return normalize(direction);
      }

      float oceanFarReflectionNormalDotView(vec3 viewDirection) {
        // For a symmetric Gaussian slope, E[max(slope, 0)] = sigma / sqrt(2*pi).
        // This bounded moment avoids treating the whole wave distribution as
        // a single positive RMS slope, which removes too much grazing reflection.
        float normalDotView = clamp(viewDirection.y, 0.0, 1.0);
        float positiveSlopeMeanSquared = material_OceanFarReflectionFilter.y * 0.159154943;
        return clamp(sqrt(normalDotView * normalDotView + positiveSlopeMeanSquared), 0.0, 1.0);
      }

      vec3 sampleOceanFarFieldReflection(vec3 analyticFallback, vec3 directionWS) {
        #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
          vec2 rotation = material_EnvironmentReflectionParameters.xy;
          vec3 sampleDirection = vec3(
            rotation.x * directionWS.x + rotation.y * directionWS.z,
            directionWS.y,
            -rotation.y * directionWS.x + rotation.x * directionWS.z
          );
          float mipLevel = clamp(material_OceanFarReflectionFilter.x, 0.0, 1.0)
            * max(material_EnvironmentReflectionMaximumMip, 0.0);
          #ifdef HAS_TEX_LOD
            vec3 reflectedRadiance = textureCubeLodEXT(
              material_ReflectionCubeTexture,
              sampleDirection,
              mipLevel
            ).rgb;
          #else
            vec3 reflectedRadiance = textureCube(
              material_ReflectionCubeTexture,
              sampleDirection,
              mipLevel
            ).rgb;
          #endif
          #ifdef ENGINE_NO_SRGB
            reflectedRadiance = mix(
              reflectedRadiance,
              oceanFarFieldSrgbToLinear(reflectedRadiance),
              step(0.5, material_EnvironmentReflectionParameters.w)
            );
          #endif
          return reflectedRadiance
            * max(material_EnvironmentReflectionParameters.z, 0.0)
            * max(material_EnvironmentFallbackIntensity, 0.0);
        #else
          return analyticFallback;
        #endif
      }

      // Scene-texture-free far closure: fully opaque deep-water limit with flat geometric normal
      // and rough environment sampling, mathematically equivalent to the shared V2 SceneColorCompositeDepthRamp closure.
      vec3 oceanFarFieldRadiance(vec3 worldPosition) {
        const vec3 surfaceNormal = vec3(0.0, 1.0, 0.0);
        vec3 viewDirection = oceanFarFieldSafeNormalize(
          camera_Position - worldPosition,
          surfaceNormal
        );
        float horizonBase = 1.0 - clamp(dot(viewDirection, surfaceNormal), 0.0, 1.0);
        float horizonPow2 = horizonBase * horizonBase;
        float horizonPow4 = horizonPow2 * horizonPow2;
        float horizonFactor = horizonPow4 * horizonPow4 * material_OceanHorizonColor.a;
        vec3 baseColor = mix(
          material_OceanDeepColor.rgb,
          material_OceanHorizonColor.rgb,
          horizonFactor
        );

        vec3 lightVector = -scene_SunlightDirection;
        float sunlightAvailable = step(0.00000001, dot(lightVector, lightVector));
        vec3 lightDirection = oceanFarFieldSafeNormalize(lightVector, surfaceNormal);
        vec3 sunlightColor = max(scene_SunlightColor.rgb, vec3(0.0)) * sunlightAvailable;
        vec3 diffuseLighting = waterSurfaceAmbientDiffuseRadiance(surfaceNormal)
          + sunlightColor * max(dot(surfaceNormal, lightDirection), 0.0);

        vec3 analyticReflection = waterSurfaceResolveAnalyticReflectionFallbackV2(
          1.0,
          material_OceanFarReflectionFilter.x,
          1.0
        );
        vec3 reflectionRadiance = sampleOceanFarFieldReflection(
          analyticReflection,
          oceanFarReflectionDirection(viewDirection)
        );
        float iorRatio = (material_IndexOfRefraction - 1.0) / (material_IndexOfRefraction + 1.0);
        float fresnelF0 = iorRatio * iorRatio;
        vec3 reflectionBrdfWeight = waterSurfaceEnvironmentSpecularWeight(
          fresnelF0,
          material_Roughness,
          oceanFarReflectionNormalDotView(viewDirection)
        );
        float transmissionFresnel = clamp(reflectionBrdfWeight.x, 0.0, 1.0);
        return baseColor * max(diffuseLighting, vec3(0.0)) * (1.0 - transmissionFresnel)
          + reflectionRadiance * reflectionBrdfWeight * max(material_ReflectionIntensity, 0.0);
      }

#endif
