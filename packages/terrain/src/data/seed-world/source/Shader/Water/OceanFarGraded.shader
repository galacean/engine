
Shader "AIWorld/OceanFar" {
  SubShader "Default" {
    Pass "Forward" {
      Bool material_DepthWriteEnabled;
      BlendState farBlend {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      DepthState farDepth {
        Enabled = true;
        WriteEnabled = material_DepthWriteEnabled;
        CompareFunction = CompareFunction.LessEqual;
      }
      RasterState farRaster { CullMode = CullMode.Back; }
      BlendState = farBlend;
      DepthState = farDepth;
      RasterState = farRaster;
      RenderQueueType = Transparent;

      VertexShader = vert;
      FragmentShader = frag;
            #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"

      vec4 scene_SunlightColor;
      vec3 scene_SunlightDirection;
#ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      samplerCube material_ReflectionCubeTexture;
#endif
#ifndef WATER_ENVIRONMENT_REFLECTION_UNIFORMS_INCLUDED
#define WATER_ENVIRONMENT_REFLECTION_UNIFORMS_INCLUDED

      #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      vec4 material_EnvironmentReflectionParameters;
      float material_EnvironmentFallbackIntensity;
      float material_EnvironmentReflectionMaximumMip;
      #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
      vec4 material_EnvironmentReflectionProbePosition;
      vec4 material_EnvironmentReflectionBoxMinimum;
      vec4 material_EnvironmentReflectionBoxMaximum;
      #endif
      #ifdef MATERIAL_WATER_SECONDARY_ENVIRONMENT_REFLECTION
      samplerCube material_SecondaryReflectionCubeTexture;
      vec4 material_SecondaryEnvironmentReflectionParameters;
      float material_SecondaryEnvironmentReflectionMaximumMip;
      #ifdef MATERIAL_WATER_ENVIRONMENT_BOX_PROJECTION
      vec4 material_SecondaryEnvironmentReflectionProbePosition;
      vec4 material_SecondaryEnvironmentReflectionBoxMinimum;
      vec4 material_SecondaryEnvironmentReflectionBoxMaximum;
      #endif
      float material_EnvironmentReflectionBlend;
      #endif
      #endif
      #ifdef MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION
      samplerCube material_LocalReflectionCubeTexture;
      float material_LocalEnvironmentReflectionAvailable;
      vec4 material_LocalEnvironmentReflectionParameters;
      float material_LocalEnvironmentReflectionMaximumMip;
      vec4 material_LocalEnvironmentReflectionProbePosition;
      vec4 material_LocalEnvironmentReflectionBoxMinimum;
      vec4 material_LocalEnvironmentReflectionBoxMaximum;
      #endif

#endif

float material_IndexOfRefraction;
float material_ReflectionIntensity;
float material_Roughness;
#ifndef WATER_SURFACE_AMBIENT_LIGHTING_UNIFORMS_INCLUDED
#define WATER_SURFACE_AMBIENT_LIGHTING_UNIFORMS_INCLUDED

      struct WaterSurfaceEnvironmentLight {
        vec3 diffuse;
        float mipMapLevel;
        float diffuseIntensity;
        float specularIntensity;
      };
      WaterSurfaceEnvironmentLight scene_EnvMapLight;
      #ifdef SCENE_USE_SH
        #ifdef SCENE_USE_REALTIME_SH
          #include "ShaderLibrary/Lighting/RealtimeSphericalHarmonics.glsl"
        #else
        vec3 scene_EnvSH[9];
        #endif
      #endif

#endif

      sampler2D material_NearshoreTexture;
      vec4 material_NearshoreWorldToUv;
      vec4 material_NearshoreDecode;
      vec4 material_NearshoreOutsidePolicy;
      vec2 material_NearshoreCellSize;
      float material_WaterLevel;
      vec4 material_OceanFarProjection;
      vec4 material_OceanDeepColor;
      vec4 material_OceanHorizonColor;
      vec2 material_OceanFarReflectionFilter;
#ifndef WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#define WATER_OCEAN_SCENE_FOG_DECLARATIONS_INCLUDED
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
#include "ShaderLibrary/Common/Fog.glsl"
#endif

vec4 waterOceanApplySceneFog(vec4 color, vec3 positionVS) {
#if SCENE_FOG_MODE != 0 && defined(MATERIAL_OCEAN_SCENE_FOG)
  return fog(color, positionVS);
#else
  return color;
#endif
}
#endif


      struct Attributes { vec4 POSITION; vec2 TEXCOORD_0; };
      struct Varyings {
        vec3 worldPosition;
        vec3 positionVS;
      };

#ifndef WATER_SURFACE_AMBIENT_LIGHTING_INCLUDED
#define WATER_SURFACE_AMBIENT_LIGHTING_INCLUDED

      const float WATER_SURFACE_AMBIENT_PI = 3.141592653589793;

      vec3 waterSurfaceAmbientDiffuseRadiance(vec3 normalWS) {
        vec3 ambientIrradiance = scene_EnvMapLight.diffuse * WATER_SURFACE_AMBIENT_PI;
        #ifdef SCENE_USE_SH
          #ifdef SCENE_USE_REALTIME_SH
          ambientIrradiance = getRealtimeLightProbeIrradiance(normalWS);
          #else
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
        #endif
        return ambientIrradiance
          * max(scene_EnvMapLight.diffuseIntensity, 0.0)
          / WATER_SURFACE_AMBIENT_PI;
      }

#endif

#ifndef WATER_SPATIAL_FIELD_DECODE_INCLUDED
#define WATER_SPATIAL_FIELD_DECODE_INCLUDED

float waterSpatialFieldDecodeDepth(
  float encodedDepth,
  float maximumDepth
) {
  return encodedDepth * maximumDepth;
}

float waterSpatialFieldDecodeSignedDistance(
  float encodedDistance,
  float decodeScale,
  float decodeBias,
  float signedDistanceRange
) {
  return (encodedDistance * decodeScale + decodeBias)
    * signedDistanceRange;
}

#endif


#ifndef WATER_CONNECTION_FUNCTIONS
#define WATER_CONNECTION_FUNCTIONS
#ifdef MATERIAL_WATER_CONNECTIONS
float material_WaterConnectionCount;
vec4 material_WaterConnectionFrames[4];
vec4 material_WaterConnectionRanges[4];
vec4 material_WaterConnectionBounds[4];
vec4 material_WaterConnectionShoreFields[4];
sampler2D material_WaterConnectionShoreAtlas;
#endif

// motion, SSR contribution, reserved (-1), coverage.
vec4 waterConnectionFacts(vec2 p) {
  vec4 result = vec4(1.0, 1.0, -1.0, 1.0);
#ifdef MATERIAL_WATER_CONNECTIONS
  for (int i = 0; i < 4; i++) {
    if (float(i) >= material_WaterConnectionCount) break;
    vec4 frame = material_WaterConnectionFrames[i];
    vec4 range = material_WaterConnectionRanges[i];
    vec2 delta = p - frame.xy;
    float along = dot(delta, frame.zw);
    float across = abs(dot(delta, vec2(frame.w, -frame.z)));
    vec4 bounds = material_WaterConnectionBounds[i];
    if (across <= range.x && p.x >= bounds.x && p.y >= bounds.y && p.x <= bounds.z && p.y <= bounds.w &&
      (along * range.z < 0.0 || (along == 0.0 && range.z < 0.0))) result.w = 0.0;
    if (abs(along) <= range.y && across <= range.x) {
      float weight = smoothstep(0.0, range.y, abs(along));
      result.x = min(result.x, weight);
      result.y = min(result.y, mix(1.0, weight, range.w));

    }
  }
#endif
  return result;
}
float waterConnectionShore(vec2 p, float original) {
  float result = original;
#ifdef MATERIAL_WATER_CONNECTIONS
  for (int i = 0; i < 4; i++) {
    if (float(i) >= material_WaterConnectionCount) break;
    vec4 field = material_WaterConnectionShoreFields[i];
    vec2 grid = (p - field.xy) * field.z;
    float edge = min(min(grid.x, grid.y), min(64.0 - grid.x, 64.0 - grid.y));
    if (edge <= 0.0) continue;
    vec2 uv = vec2((grid.x + 0.5) / 65.0, (grid.y + 0.5 + float(i) * 65.0) / 260.0);
    vec2 encoded = texture2D(material_WaterConnectionShoreAtlas, uv).rg;
    float shore = (dot(encoded, vec2(256.0, 1.0)) / 257.0 * 2.0 - 1.0) * 64.0;
    result = mix(result, shore, smoothstep(0.0, 4.0, edge));
  }
#endif
  return result;
}
vec3 waterConnectionNormal(vec2 p, vec3 normal) {
  return normalize(mix(vec3(0.0, 1.0, 0.0), normal, waterConnectionFacts(p).x));
}
#endif
#ifndef WATER_SURFACE_BRDF_INCLUDED
#define WATER_SURFACE_BRDF_INCLUDED

const float WATER_SURFACE_BRDF_MIN_PERCEPTUAL_ROUGHNESS =
  0.045;
const float WATER_SURFACE_BRDF_EPSILON = 0.000001;
const float WATER_SURFACE_BRDF_RECIPROCAL_PI =
  0.3183098861837907;
const float WATER_SURFACE_BRDF_PI = 3.141592653589793;

float waterSurfaceResolvePerceptualRoughness(float perceptualRoughness) {
  return max(
    WATER_SURFACE_BRDF_MIN_PERCEPTUAL_ROUGHNESS,
    clamp(perceptualRoughness, 0.0, 1.0)
  );
}

float waterSurfaceSchlick(float f0, float f90, float dotLH) {
  float boundedF0 = clamp(f0, 0.0, 1.0);
  float boundedF90 = clamp(f90, 0.0, 1.0);
  float oneMinusDot = 1.0 - clamp(dotLH, 0.0, 1.0);
  float oneMinusDot2 = oneMinusDot * oneMinusDot;
  return boundedF0
    + (boundedF90 - boundedF0)
      * (oneMinusDot2 * oneMinusDot2 * oneMinusDot);
}


// Same split-sum DFG fit used by the engine PBR environment BRDF. Every
// reflected-radiance source (distant IBL, Local Probe, or SSR) passes
// through this once after confidence/validity composition.
vec2 waterSurfaceEnvironmentDfg(float perceptualRoughness, float dotNV) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = clamp(perceptualRoughness, 0.0, 1.0) * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * clamp(dotNV, 0.0, 1.0))) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}

vec3 waterSurfaceEnvironmentSpecularWeight(
  float f0,
  float perceptualRoughness,
  float dotNV
) {
  vec2 dfg = waterSurfaceEnvironmentDfg(perceptualRoughness, dotNV);
  return vec3(f0 * dfg.x + dfg.y);
}


// Mobile Lit environment term: perceptual roughness controls both the
// prefiltered probe mip and the F0-to-grazing interpolation (Pow4).

#endif

#ifndef WATER_SURFACE_RAW_CONTRIBUTION_INCLUDED
#define WATER_SURFACE_RAW_CONTRIBUTION_INCLUDED

void waterSurfaceSampleRawEnvironmentReflectionV2(
  vec3 directionWS,
  vec3 positionWS,
  float perceptualRoughness,
  out vec3 radiance,
  out float validity
) {
  radiance = vec3(0.0);
  validity = 0.0;
  #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
    radiance = sampleWaterDistantEnvironmentReflection(
      directionWS,
      positionWS,
      perceptualRoughness
    );
    validity = 1.0;
  #endif
  #ifdef MATERIAL_WATER_LOCAL_ENVIRONMENT_REFLECTION
    if (material_LocalEnvironmentReflectionAvailable > 0.5) {
      float localWeight = waterLocalEnvironmentWeight(positionWS);
      if (localWeight > 0.0) {
        vec3 localRadiance = sampleWaterLocalEnvironmentReflection(
          directionWS,
          positionWS,
          perceptualRoughness
        );
        #ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
          radiance = mix(radiance, localRadiance, localWeight);
        #else
          radiance = localRadiance;
          validity = localWeight;
        #endif
      }
    }
  #endif
}

vec3 waterSurfaceResolveAnalyticReflectionFallbackV2(
  float normalY,
  float perceptualRoughness,
  float environmentIntensity
) {
  return mix(
    vec3(0.075, 0.16, 0.21),
    vec3(0.32, 0.48, 0.57),
    mix(
      clamp(normalY * 0.5 + 0.5, 0.0, 1.0),
      0.5,
      clamp(perceptualRoughness, 0.0, 1.0)
    )
  ) * max(environmentIntensity, 0.0);
}


#endif

#ifndef WATER_SURFACE_CLOSURE_INCLUDED
#define WATER_SURFACE_CLOSURE_INCLUDED



// Shared editor picking output; normal rendering retains the resolved optical closure.
#ifdef RENDERER_WORLD_PICK
float renderer_WorldPickBase;
#endif
vec4 waterSurfaceOutputWithPick(vec4 color) {
#ifdef RENDERER_WORLD_PICK
  if (color.a <= 0.001) discard;
  float id = floor(renderer_WorldPickBase + 0.5);
  #ifdef RENDERER_WORLD_PICK_DEPTH
    id = floor(gl_FragCoord.z * 16777215.0 + 0.5);
  #endif
  return vec4(mod(id, 256.0), mod(floor(id / 256.0), 256.0), floor(id / 65536.0), 255.0) / 255.0;
#else
  return color;
#endif
}

#endif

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


      Varyings vert(Attributes attributes) {
        Varyings output;
        vec4 localWorldPosition = renderer_ModelMat * attributes.POSITION;
        localWorldPosition.y += material_WaterLevel;
        float outerVertex = step(0.5, attributes.TEXCOORD_0.x);
        float viewportHeight = max(material_OceanFarProjection.x, 1.0);
        float projectionScaleY = max(abs(camera_ProjMat[1][1]), 0.0001);
        float cameraHeight = max(camera_Position.y - localWorldPosition.y, 0.0);
        float projectionDistance = cameraHeight * viewportHeight * projectionScaleY
          / 1.0;
        projectionDistance = clamp(
          projectionDistance,
          material_OceanFarProjection.y,
          10000000.0
        );
        vec2 outerDirection = normalize(attributes.POSITION.xz);
        vec2 projectedWorldXZ = camera_Position.xz + outerDirection * projectionDistance;
        vec4 projectedWorldPosition = vec4(projectedWorldXZ.x, localWorldPosition.y, projectedWorldXZ.y, 1.0);
        vec4 surfaceWorldPosition = mix(localWorldPosition, projectedWorldPosition, outerVertex);
        vec4 clipPosition = camera_VPMat * surfaceWorldPosition;
        clipPosition.z = mix(clipPosition.z, clipPosition.w * 0.99999, outerVertex);
        output.worldPosition = surfaceWorldPosition.xyz;
        output.positionVS = (camera_ViewMat * surfaceWorldPosition).xyz;
        gl_Position = clipPosition;
        return output;
      }

      void frag(Varyings input) {
        if (waterConnectionFacts(input.worldPosition.xz).w < 0.5) discard;
        vec2 nearshoreUv = input.worldPosition.xz * material_NearshoreWorldToUv.xy
          + material_NearshoreWorldToUv.zw;
        vec4 outsideEdges = vec4(
          1.0 - step(0.0, nearshoreUv.x),
          step(1.000001, nearshoreUv.x),
          1.0 - step(0.0, nearshoreUv.y),
          step(1.000001, nearshoreUv.y)
        );
        float outsideAtlas = max(max(outsideEdges.x, outsideEdges.y), max(outsideEdges.z, outsideEdges.w));
        float outsideWet = mix(1.0, material_NearshoreOutsidePolicy.x, outsideEdges.x)
          * mix(1.0, material_NearshoreOutsidePolicy.y, outsideEdges.y)
          * mix(1.0, material_NearshoreOutsidePolicy.z, outsideEdges.z)
          * mix(1.0, material_NearshoreOutsidePolicy.w, outsideEdges.w);
        float shoreDistance = mix(-material_NearshoreDecode.y, material_NearshoreDecode.y, outsideWet);
        if (outsideAtlas < 0.5) {
          vec2 clampedNearshoreUv = clamp(nearshoreUv, vec2(0.0), vec2(1.0));
          #ifdef GRAPHICS_API_WEBGL2
            vec4 nearshoreSample = textureLod(material_NearshoreTexture, clampedNearshoreUv, 0.0);
          #else
            #ifdef HAS_TEX_LOD
              vec4 nearshoreSample = texture2DLodEXT(material_NearshoreTexture, clampedNearshoreUv, 0.0);
            #else
              vec4 nearshoreSample = texture2D(material_NearshoreTexture, clampedNearshoreUv);
            #endif
          #endif
          shoreDistance = waterSpatialFieldDecodeSignedDistance(
            nearshoreSample.a,
            2.0078740157480315,
            -1.0078740157480315,
            material_NearshoreDecode.y
          );
        }
        float shoreAntialias = max(
          max(material_NearshoreCellSize.x, material_NearshoreCellSize.y) * 0.42,
          max(fwidth(shoreDistance) * 1.25, material_NearshoreDecode.y * (2.0 / 255.0))
        );
        shoreDistance = waterConnectionShore(input.worldPosition.xz, shoreDistance);
        float atlasCoverage = smoothstep(-shoreAntialias, shoreAntialias, shoreDistance);
        float coverage = mix(atlasCoverage, outsideWet, outsideAtlas);
        if (coverage <= 0.001) discard;

        vec3 finalColor;

          finalColor = oceanFarFieldRadiance(input.worldPosition);

#if SCENE_FOG_MODE != 0
        {
          finalColor = waterOceanApplySceneFog(
            vec4(finalColor, 1.0),
            input.positionVS
          ).rgb;
        }
#endif

        vec4 resolvedWaterClosure = vec4(finalColor, coverage);
gl_FragColor = waterSurfaceOutputWithPick(resolvedWaterClosure);
      }

    }
  }
}
