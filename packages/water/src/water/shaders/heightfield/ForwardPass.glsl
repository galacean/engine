
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/ScreenSpaceReflectionSample.glsl"

      mat4 renderer_MVPMat;
      mat4 renderer_ModelMat;
      mat4 renderer_NormalMat;
      mat4 camera_ViewMat;
      // Depth reconstruction needs the inverse view for scene depth and orthographic fallback.
      mat4 camera_ViewInvMat;
      vec3 camera_Position;
      vec4 scene_ElapsedTime;
{{VALUE_005_SCENELIGHTINGUNIFORMDECLARATIONS}}
      vec3 scene_WindVelocity;
      vec3 material_WindVelocity;
      float material_WindVelocityOverride;
#if {{USE_SCENE_DEPTH}}
      highp sampler2D camera_DepthTexture;
#endif
#if {{USE_CAMERA_OPAQUE_TEXTURE}}
      sampler2D camera_OpaqueTexture;
#endif
      sampler2D material_LocalMapTexture;
{{VALUE_008_CREATEWATERSURFACEAPPEARANCEV2UNIFORMDECLARATIONS_SURFAC}}
      vec4 material_LocalMapWorldToUv;
      vec4 material_WaterWorldToLocalPlanar;
      vec4 renderer_AtlasUvRect;
      vec4 material_LocalMapDecode;
#if ({{PRIMARY_COLOR_CLOSURE_MODEL}} != 2 && {{PRIMARY_COLOR_CLOSURE_MODEL}} != 4) || !{{USE_CAMERA_OPAQUE_TEXTURE}}
      vec4 material_ShallowColor;
#endif
      float material_Alpha;
      float material_Clarity;
      float material_TimeScale;
#if {{WAVE_COUNT}} > 0
      float material_WaveStrength;
#endif
#if {{WAVE_COUNT}} > 0 || {{USES_SHORE_DAMPING_WIDTH}} == 1
      float material_ShoreDampingWidth;
#endif
      float material_SurfaceTimeOverride;
#ifdef MATERIAL_WATER_PRESENTATION_REVEAL
      float material_PresentationRevealProgress;
      float material_PresentationRevealBand;
      vec2 material_PresentationRevealRepeat;
#endif
#if {{WAVE_COUNT}} > 0
      float material_MaxVerticalDisplacement;
#endif
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0
      vec3 material_AbsorptionCoefficient;
      vec3 material_ScatteringColor;
      float material_ScatteringCoefficient;
#endif
      float material_MaximumSurfaceOpticalDistance;
      float material_IndexOfRefraction;
      float material_FresnelF0;
      float material_RefractionStrength;
      float material_Roughness;
      float material_ReflectionIntensity;
      float material_ReflectionSource;
      float material_WaterScreenSpaceReflectionCompositeIntensity;
#ifdef MATERIAL_WATER_ENVIRONMENT_REFLECTION
      samplerCube material_ReflectionCubeTexture;
#endif
{{VALUE_009_REFLECTIONUNIFORMDECLARATIONS_QUALITY}}
#if {{WAVE_COUNT}} > 0
      vec4 material_WaveA0;
      vec4 material_WaveB0;
      vec4 material_WaveA1;
      vec4 material_WaveB1;
#endif
#if {{WAVE_COUNT}} > 2
      vec4 material_WaveA2;
      vec4 material_WaveB2;
      vec4 material_WaveA3;
      vec4 material_WaveB3;
      vec4 material_WaveA4;
      vec4 material_WaveB4;
      vec4 material_WaveA5;
      vec4 material_WaveB5;
#endif
#if {{WAVE_COUNT}} > 6
      vec4 material_WaveA6;
      vec4 material_WaveB6;
      vec4 material_WaveA7;
      vec4 material_WaveB7;
      vec4 material_WaveA8;
      vec4 material_WaveB8;
      vec4 material_WaveA9;
      vec4 material_WaveB9;
      vec4 material_WaveA10;
      vec4 material_WaveB10;
      vec4 material_WaveA11;
      vec4 material_WaveB11;
#endif
      struct Attributes {
        vec4 POSITION;
        vec3 NORMAL;
        vec4 TANGENT;
        vec2 TEXCOORD_0;
      };
      struct Varyings {
        vec3 worldPosition;
#if {{USE_OBJECT_POSITION}}
        vec3 objectPosition;
#endif
#if {{WAVE_COUNT}} > 0
        vec3 baseNormalWS;
#endif
        vec3 macroNormalWS;
        vec3 tangentWS;
        vec2 atlasUv;
#if {{USE_VERTEX_DETAIL_0_UV}} == 1 && {{USE_VERTEX_DETAIL_1_UV}} == 1
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
        vec4 appearanceDetailUv;
#endif
#elif {{USE_VERTEX_DETAIL_0_UV}} == 1
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_0)
        vec2 appearanceDetailUv0;
#endif
#endif
#if {{WAVE_COUNT}} > 0
        float waveOffset;
#endif
        float surfaceEyeDepth;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        float cloudShadow;
#endif
        vec4 clipPosition;
      };

{{VALUE_012_HEIGHTFIELD_WATER_PLANAR_TRANSFORM_SHADER_FUNCTIONS}}
{{VALUE_013_HEIGHTFIELD_WATER_RAIN_RIPPLE_SHADER_FUNCTIONS}}
{{VALUE_014_WATER_ENVIRONMENT_REFLECTION_SHADER_FUNCTIONS}}
{{VALUE_015_USELOCALBATHYMETRY_CREATEWATERSPATIALFIELDSHADERDECODEFU}}
{{VALUE_016_CREATEWATERSURFACEAPPEARANCESHADERFUNCTIONS}}
{{HEIGHTFIELD_DEPTH_FUNCTIONS}}
{{VALUE_017_CREATEWATERSURFACEAPPEARANCEV2SHADERFUNCTIONS_SURFACEAPP}}
      #include "ShaderLibrary/Lighting/VolumetricCloudShadow.glsl"
{{VALUE_018_CONTACTFOAMSHADERFUNCTIONSV2_SURFACEAPPEARANCEV2}}
{{VALUE_019_SHAREDSURFACEASSEMBLY_SHAREDFUNCTIONSOURCE}}
{{VALUE_020_SURFACEAPPEARANCELIGHTINGFUNCTIONS}}
{{HEIGHTFIELD_GEOMETRY_FUNCTIONS}}

      Varyings vert(Attributes attr) {
        Varyings output;
        vec4 baseWorldPosition = renderer_ModelMat * attr.POSITION;
        vec3 computedBaseNormalWS = normalize(mat3(renderer_ModelMat) * attr.NORMAL);
        vec3 computedBaseTangentWS = normalize(mat3(renderer_ModelMat) * attr.TANGENT.xyz);
        vec2 computedAtlasUv = attr.TEXCOORD_0;
#if {{WAVE_COUNT}} > 0
        vec3 computedBaseBitangentWS = normalize(
          cross(computedBaseNormalWS, computedBaseTangentWS) * attr.TANGENT.w
        );
        float waveOffset = 0.0;
        float tangentSlope = 0.0;
        float bitangentSlope = 0.0;
        vec4 localMap = texture2D(material_LocalMapTexture, computedAtlasUv);
        vec2 flowXZ = (localMap.rg * 2.0 - 1.0) * material_LocalMapDecode.x;
{{VALUE_035_USELOCALBATHYMETRY_FLOAT_AUTHOREDDEPTH_WATERSPATIALFIELD}}
        signedDistance = waterConnectionShore(baseWorldPosition.xz, signedDistance);
        float shoreDamping = smoothstep(0.0, max(material_ShoreDampingWidth, 0.0001), signedDistance);
        float flowSpeed = length(flowXZ);
        float flowWeight = smoothstep(
          {{VALUE_036_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_MINIMUMFLOWSPEED}},
          {{VALUE_037_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_MAXIMUMFLOWSPEED_0}},
          flowSpeed
        );
        vec2 flowDirection = safeNormalize2(flowXZ, vec2(-0.36, -0.9329523));
        float macroFlowAlignment = flowWeight * {{VALUE_038_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_MACROFLOWALIGNMENT}};
        float macroAmplitudeScale = mix(
          {{VALUE_039_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_STILLMACROAMPLITUD}},
          1.0,
          flowWeight
        );
{{VALUE_041_WAVEAPPLYSTATEMENTS_WAVECOUNT}}
        waveOffset *= waterConnectionFacts(baseWorldPosition.xz).x;
        vec3 computedMacroNormalWS = normalize(
          computedBaseNormalWS
            - computedBaseTangentWS * tangentSlope
            - computedBaseBitangentWS * bitangentSlope
        );
        vec3 displacedWorldPosition = baseWorldPosition.xyz + computedBaseNormalWS * waveOffset;
        vec4 localPosition = attr.POSITION + vec4(attr.NORMAL * waveOffset, 0.0);
        vec4 computedClipPosition = renderer_MVPMat * localPosition;
#else
        vec3 computedMacroNormalWS = computedBaseNormalWS;
        computedBaseTangentWS = normalize(
          computedBaseTangentWS - computedBaseNormalWS * dot(computedBaseTangentWS, computedBaseNormalWS)
        );
        vec3 displacedWorldPosition = baseWorldPosition.xyz;
        vec4 computedClipPosition = renderer_MVPMat * attr.POSITION;
#endif
        gl_Position = computedClipPosition;
        output.worldPosition = displacedWorldPosition;
#if {{USE_OBJECT_POSITION}}
        output.objectPosition = attr.POSITION.xyz;
#endif
#if {{WAVE_COUNT}} > 0
        output.baseNormalWS = computedBaseNormalWS;
#endif
        output.macroNormalWS = computedMacroNormalWS;
        output.tangentWS = computedBaseTangentWS;
        output.atlasUv = computedAtlasUv;
#if {{USE_VERTEX_DETAIL_0_UV}} == 1 && {{USE_VERTEX_DETAIL_1_UV}} == 1
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS)
        vec2 detail0Uv = vec2(0.0);
#ifndef MATERIAL_WATER_DISABLE_DETAIL_0
        vec2 detail0Scaled = baseWorldPosition.xz * material_AppearanceV2Detail0Transform.xy;
        detail0Uv = vec2(
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.x - detail0Scaled.y * material_AppearanceV2Detail0Rotation.y,
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.y + detail0Scaled.y * material_AppearanceV2Detail0Rotation.x
        ) + material_AppearanceV2Detail0Transform.zw;
#endif
        vec2 detail1Uv = vec2(0.0);
#ifndef MATERIAL_WATER_DISABLE_DETAIL_1
        vec2 detail1Scaled = baseWorldPosition.xz * material_AppearanceV2Detail1Transform.xy;
        detail1Uv = vec2(
          detail1Scaled.x * material_AppearanceV2Detail1Rotation.x - detail1Scaled.y * material_AppearanceV2Detail1Rotation.y,
          detail1Scaled.x * material_AppearanceV2Detail1Rotation.y + detail1Scaled.y * material_AppearanceV2Detail1Rotation.x
        ) + material_AppearanceV2Detail1Transform.zw;
#endif
        output.appearanceDetailUv = vec4(detail0Uv, detail1Uv);
#endif
#elif {{USE_VERTEX_DETAIL_0_UV}} == 1
#if !defined(MATERIAL_WATER_DISABLE_DETAIL) && !defined(MATERIAL_WATER_DISABLE_MICRO_NORMALS) && !defined(MATERIAL_WATER_DISABLE_DETAIL_0)
        vec2 detail0Scaled = baseWorldPosition.xz * material_AppearanceV2Detail0Transform.xy;
        output.appearanceDetailUv0 = vec2(
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.x - detail0Scaled.y * material_AppearanceV2Detail0Rotation.y,
          detail0Scaled.x * material_AppearanceV2Detail0Rotation.y + detail0Scaled.y * material_AppearanceV2Detail0Rotation.x
        ) + material_AppearanceV2Detail0Transform.zw;
#endif
#endif
#if {{WAVE_COUNT}} > 0
        output.waveOffset = waveOffset;
#endif
        output.surfaceEyeDepth = -(camera_ViewMat * vec4(displacedWorldPosition, 1.0)).z;
#if defined(SCENE_VOLUMETRIC_CLOUD_SHADOW) && !defined(RENDERER_WORLD_PICK)
        output.cloudShadow = sampleVolumetricCloudShadow(displacedWorldPosition);
#endif
        output.clipPosition = computedClipPosition;
        return output;
      }

      void frag(Varyings input) {
#if defined(CAMERA_ENABLE_SSR) && (defined(CAMERA_SSR_BILATERAL_SAMPLE) || defined(CAMERA_SSR_VERIFY_RECEIVER_DEPTH)) && defined(HAS_DERIVATIVES)
        // Compute SSR depth slope before shoreline/connection discards to stay in uniform control flow.
        float ssrDepthSlope = fwidth(input.surfaceEyeDepth);
#elif defined(CAMERA_ENABLE_SSR)
        float ssrDepthSlope = 0.0;
#endif
        vec4 connectionFacts = waterConnectionFacts(input.worldPosition.xz);
        if (connectionFacts.w < 0.5) discard;

        vec4 localMap = texture2D(material_LocalMapTexture, input.atlasUv);
        vec2 flowXZ = (localMap.rg * 2.0 - 1.0) * material_LocalMapDecode.x;
{{VALUE_042_USELOCALBATHYMETRY_FLOAT_AUTHOREDDEPTH_MAX_WATERSPATIALF}}
        signedDistance = waterConnectionShore(input.worldPosition.xz, signedDistance);
        // Keep the shoreline transition wider than both one screen-space
        // derivative and one RGBA8 signed-distance decode step. A fixed 8cm
        // threshold becomes a hard staircase once a large Lake is capped to a
        // multi-metre Coverage texel size.
        float coverageHalfWidth = max(
          0.08,
          max(
            fwidth(signedDistance) * 1.25,
            material_LocalMapDecode.z * (2.0 / 255.0)
          )
        );
        mediump float coverage = smoothstep(-coverageHalfWidth, coverageHalfWidth, signedDistance);
#if {{IS_PRECOMPOSED_REPLACE}} == 1
#ifndef MATERIAL_WATER_ALPHA_BLEND
        if (coverage <= 0.001) discard;
#endif
#else
#ifdef MATERIAL_WATER_PRECOMPOSED_REPLACE
        if (coverage <= 0.001) discard;
#endif
#endif
#if {{WAVE_COUNT}} > 0
        mediump vec3 baseNormalWS = input.baseNormalWS;
        float waveOffset = input.waveOffset;
        vec3 baseWorldPosition = input.worldPosition - baseNormalWS * waveOffset;
#else
        mediump vec3 baseNormalWS = input.macroNormalWS;
        vec3 baseWorldPosition = input.worldPosition;
#endif
        vec3 cameraToSurfaceDelta = camera_Position - input.worldPosition;
        float cameraDistance = length(cameraToSurfaceDelta);
{{VALUE_043_OPTICALDEPTHCALCULATION_USESCENEDEPTH_USECOMPOSITEDEPTHR}}
#if !({{USE_SCENE_DEPTH}} && {{USE_LOCAL_BATHYMETRY}})
        opticalDepth = min(opticalDepth, max(material_MaximumSurfaceOpticalDistance, 0.0));
#endif
#if {{USE_FLOW_ADVECTED_DETAIL}}
        float elapsedTime = surfaceTime();
        float flowSpeed = length(flowXZ);
        float flowWeight = smoothstep(
          {{VALUE_045_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_MINIMUMFLOWSPEED}},
          {{VALUE_046_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_MAXIMUMFLOWSPEED_0}},
          flowSpeed
        );
        float sceneWindSpeed = length(waterWindVelocity().xz);
        vec2 stillWaterDirection = sceneWindSpeed > 0.0001
          ? waterWindVelocity().xz / sceneWindSpeed
          : vec2(-0.36, -0.9329523);
        vec2 flowDirection = safeNormalize2(
          mix(stillWaterDirection, safeNormalize2(flowXZ, stillWaterDirection), flowWeight * {{VALUE_047_GLSL_HEIGHTFIELD_WATER_SURFACE_TUNING_FLOWINGDIRECTIONWE}}),
          stillWaterDirection
        );
#endif
#if {{WAVE_COUNT}} > 0
        signedDistance = waterConnectionShore(baseWorldPosition.xz, signedDistance);
#endif
#if !{{USE_SCENE_DEPTH}}
        float heightfieldObstacleContact = opticalDepth;
#endif
{{SURFACE_NORMAL_STATEMENTS}}
#if {{WAVE_COUNT}} == 0
#ifdef CAMERA_ORTHOGRAPHIC
        mediump vec3 viewDirection = cameraDistance > 0.001
          ? cameraToSurfaceDelta / cameraDistance
          : baseNormalWS;
#else
        mediump vec3 viewDirection = fieldViewDirection;
#endif
#else
        mediump vec3 viewDirection = cameraDistance > 0.001
          ? cameraToSurfaceDelta / cameraDistance
          : baseNormalWS;
#endif
        mediump float normalFacing = step(0.0, dot(surfaceNormalWS, viewDirection)) * 2.0 - 1.0;
        surfaceNormalWS *= normalFacing;
        mediump float normalDotView = saturate(dot(surfaceNormalWS, viewDirection));
{{VALUE_054_LOCALBATHYMETRYOPTICALDEPTHREFINEMENT_USELOCALBATHYMETRY}}
        mediump float fresnelF0 = clamp(material_FresnelF0, 0.0, 1.0);
{{VALUE_066_CREATEWATERSURFACEAPPEARANCEV2BOUNDARYSTATEMENTS_SURFACE}}
{{VALUE_067_WATERDIFFUSELIGHTINGSTATEMENTS_LITSCENECOLORCLOSURE}}
{{VALUE_069_CREATEWATERSURFACEAPPEARANCEV2DEPTHRESPONSESTATEMENTS_SU}}
        mediump float clarity = saturate(material_Clarity);
        // Authored color is resolved only by the shared V2 Closure below.
#if ({{PRIMARY_COLOR_CLOSURE_MODEL}} != 2 && {{PRIMARY_COLOR_CLOSURE_MODEL}} != 4) || !{{USE_CAMERA_OPAQUE_TEXTURE}}
        mediump vec3 waterColor = material_ShallowColor.rgb;
#else
        mediump vec3 waterColor = vec3(0.0);
#endif
        mediump vec3 centeredOpaqueColor = waterColor;
        bool centeredOpaqueSampled = false;
        mediump vec3 displacedOpaqueColor = waterColor;
        mediump float refractionSampleValidity = 0.0;
#if {{PRIMARY_COLOR_CLOSURE_MODEL}} == 0 || {{PRIMARY_COLOR_CLOSURE_MODEL}} == 1
        mediump float refractionDepthWeight = 0.0;
        mediump float refractionShoreWeight = 0.0;
#endif
{{VALUE_068_SCENECOLORREFRACTIONV2_QUALITY_SURFACEAPPEARANCEV2_USESC}}
{{VALUE_070_SURFACEREFLECTIONSTATEMENTS_QUALITY}}
{{VALUE_071_CREATEHEIGHTFIELDV2FINALCLOSURESTATEMENTS_SURFACEAPPEARA}}

        // C and A are retained independently so framebuffer analysis can prove
        // whether the legacy transparent path applies the opaque background twice.
        mediump vec3 fragmentColor = resolvedWaterClosure.rgb;
        mediump float fragmentAlpha = resolvedWaterClosure.a;
#ifdef MATERIAL_WATER_PRESENTATION_REVEAL
        float presentationBand = max(material_PresentationRevealBand, 0.0001);
        vec2 presentationTileUv = fract(input.atlasUv * max(material_PresentationRevealRepeat, vec2(1.0)));
        vec2 presentationGrid = vec2(64.0, 48.0);
        vec2 presentationNoisePosition = presentationTileUv * presentationGrid;
        vec2 presentationCell = floor(presentationNoisePosition);
        vec2 presentationCellUv = fract(presentationNoisePosition);
        presentationCellUv = presentationCellUv * presentationCellUv * (3.0 - 2.0 * presentationCellUv);
        float presentationCellNoise00 = fract(sin(dot(presentationCell, vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise10 = fract(sin(dot(presentationCell + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise01 = fract(sin(dot(presentationCell + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationCellNoise11 = fract(sin(dot(presentationCell + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453123);
        float presentationNoise = mix(
          mix(presentationCellNoise00, presentationCellNoise10, presentationCellUv.x),
          mix(presentationCellNoise01, presentationCellNoise11, presentationCellUv.x),
          presentationCellUv.y
        );
        float presentationProgress = clamp(material_PresentationRevealProgress, 0.0, 1.0);
        float presentationVisibility = smoothstep(
          presentationNoise - presentationBand,
          presentationNoise + presentationBand,
          presentationProgress
        );
        if (presentationVisibility <= 0.001) discard;
        float presentationCrest = 1.0 - smoothstep(
          0.0,
          presentationBand * 1.8,
          abs(presentationProgress - presentationNoise)
        );
        vec3 presentationCrestColor = mix(
          vec3(0.18, 0.86, 1.0),
          vec3(0.72, 0.38, 1.0),
          presentationNoise
        );
        fragmentColor = mix(fragmentColor, presentationCrestColor, presentationCrest * 0.72);
        fragmentAlpha *= presentationVisibility;
#endif
#if {{IS_PRECOMPOSED_REPLACE}} == 1
#ifndef MATERIAL_WATER_ALPHA_BLEND
        // Precomposed-replace writes complete C. Blend is disabled by the
        // matching material render-state binding, so B is not consumed again.
        fragmentAlpha = 1.0;
#endif
#else
#ifdef MATERIAL_WATER_PRECOMPOSED_REPLACE
        fragmentAlpha = 1.0;
#endif
#endif
        {{VALUE_093_CREATEWATERSURFACEV2RESOLVEDOUTPUTSTATEMENT_VEC4_FRAGMEN}}
      }
