Shader "Pipeline/DeferredLighting" {
  SubShader "Default" {
    Pass "Default" {
      Tags { pipelineStage = "Forward" }

      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      RasterState = {
        CullMode = CullMode.Off;
      }

      // 覆盖判定：G-buffer 里没被写到的像素（gb2.a 为 0）直接丢弃，
      // 保留前面已经画好的背景 / 天空，不需要额外的模板或深度搬运。
      // 用 discard 而不是 alpha 混合，是因为不透明材质在引擎里混合状态会被覆盖掉。

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Lighting/Light.glsl"

      // The fullscreen pass receives shadows on behalf of every G-buffer pixel, so the
      // per-renderer macro is forced here instead of coming from a MeshRenderer.
      // SCENE_SHADOW_TYPE must come from the scene, otherwise scene.castShadows would have no effect.
      #define RENDERER_IS_RECEIVE_SHADOWS
      #include "ShaderLibrary/Shadow/Shadow.glsl"

      // G-buffer inputs, see ShaderLibrary/PBR/GBufferPBR.glsl for the layout.
      sampler2D material_GBuffer0;
      sampler2D material_GBuffer1;
      sampler2D material_GBuffer2;
      sampler2D material_GBuffer3;
      sampler2D material_GBuffer4;

      // 灯数据纹理：一盏灯占 4 个 RGBA32F 纹素 —— (位置 xyz, 距离)、(颜色 rgb, 0)、
      // (方向 xyz, 角度余弦)、(半影余弦, 0, 0, 0)，一行 64 盏。由 LightTileCulling._packLightData 填充。
      // 从纹理读灯，而不是按 SCENE_POINT_LIGHT_COUNT 开 uniform 数组，灯数变化不再牵动材质编译。
      sampler2D scene_LightDataTexture;
      // (每行盏数, 行数, 点光数, 聚光数)
      vec4 scene_LightDataParams;

      // 逐图块灯位掩码的三个 uniform 现在统一由 ShaderLibrary/Lighting/Light.glsl 声明，
      // 前向（Forward+）与延迟共用同一套绑定，这里不再重复声明，否则会报 Redefinition。

      // 聚光灯阴影：一张从灯位出发的透视深度图，加上世界坐标到阴影 uv/深度的矩阵。
      // 声明放宏外，宏只包使用处，避免「某宏配置下标识符不可用」。
      // 深度图用普通 sampler2D 读回深度值后自己做比较：sampler2DShadow 的硬件比较路径
      // 在这个 RHI 上和 depth texture 绑定不起来，会直接把上下文打崩。
      sampler2D scene_SpotShadowMap;
      mat4 scene_SpotShadowMatrix;
      vec4 scene_SpotShadowParams;

      struct Attributes {
        vec4 POSITION_UV;
      };

      struct Varyings {
        vec2 v_uv;
      };

      Varyings vert(Attributes attr) {
        Varyings v;
        gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
        v.v_uv = attr.POSITION_UV.zw;
        return v;
      }

      vec3 decodeNormalOctahedral(vec2 encoded) {
        vec2 e = encoded * 2.0 - 1.0;
        vec3 n = vec3(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
        float t = max(-n.z, 0.0);
        n.x += n.x >= 0.0 ? -t : t;
        n.y += n.y >= 0.0 ? -t : t;
        return normalize(n);
      }

      // Rebuilds the two 16-bit halves of the layer mask written by GBufferPBR.glsl.
      ivec2 decodeLayerMask(vec4 packed) {
        ivec4 b = ivec4(floor(packed * 255.0 + 0.5));
        return ivec2(b.r + b.g * 256, b.b + b.a * 256);
      }

      float distributionGGX(float NoH, float roughness) {
        float a = roughness * roughness;
        float a2 = a * a;
        float d = NoH * NoH * (a2 - 1.0) + 1.0;
        return a2 / max(3.14159265 * d * d, 0.000001);
      }

      float visibilitySmith(float NoV, float NoL, float roughness) {
        float a = roughness * roughness;
        float a2 = a * a;
        float gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
        float gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
        return 0.5 / max(gv + gl, 0.000001);
      }

      vec3 fresnelSchlick(float VoH, vec3 f0, float f90) {
        return f0 + (vec3(f90) - f0) * pow(1.0 - VoH, 5.0);
      }

      // Same occlusion term as PBR/LightIndirectFunctions.glsl, applied to specular IBL only.
      float evaluateSpecularOcclusion(float NoV, float ao, float roughness) {
        #ifdef SCENE_USE_SPECULAR_ENV
          return saturate(pow(NoV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao);
        #else
          return 1.0;
        #endif
      }

      // Same DFG fit as PBR/BSDF.glsl's envDFGApprox, so metallic reflections match the
      // forward path instead of being a second hand-tuned approximation.
      vec2 envDFGApprox(float roughness, float dotNV) {
        const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
        const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
        vec4 r = roughness * c0 + c1;
        float a004 = min(r.x * r.x, exp2(-9.28 * dotNV)) * r.x + r.y;
        return vec2(-1.04, 1.04) * a004 + r.zw;
      }

      #ifdef SCENE_USE_SH
        // Same basis as PBR's getLightProbeIrradiance: the SH coefficients are pre-scaled on CPU.
        vec3 deferredIrradianceFromSH(vec3 sh[9], vec3 normal) {
          vec3 result = sh[0] +
            sh[1] * (normal.y) +
            sh[2] * (normal.z) +
            sh[3] * (normal.x) +
            sh[4] * (normal.y * normal.x) +
            sh[5] * (normal.y * normal.z) +
            sh[6] * (3.0 * normal.z * normal.z - 1.0) +
            sh[7] * (normal.z * normal.x) +
            sh[8] * (normal.x * normal.x - normal.y * normal.y);
          return max(result, vec3(0.0));
        }
      #endif

      #ifdef SCENE_LIGHT_TILE_CULLING
        // 像素所在图块是否被这盏灯覆盖：一个图块连着 scene_LightTileMaskParams.x 个纹素，
        // 每个纹素的 r/g/b/a 各承载 8 盏灯，所以单图块容量 = 纹素数 × 32。
        bool isLightInTile(int lightIndex) {
          // 超出掩码容量的灯没有位可用，按「覆盖所有图块」处理，不能误剔除。
          if (lightIndex >= int(scene_LightTileParams.w)) {
            return true;
          }
          vec2 tilePos = floor((gl_FragCoord.xy - scene_LightTileOrigin) / scene_LightTileParams.z);
          float maskTexels = scene_LightTileMaskParams.x;
          int texelIndex = lightIndex >> 5;
          vec2 uv = vec2(
            (tilePos.x * maskTexels + float(texelIndex) + 0.5) / (scene_LightTileParams.x * maskTexels),
            (tilePos.y + 0.5) / scene_LightTileParams.y
          );
          vec4 texel = texture2D(scene_LightTileMask, uv);
          int channel = (lightIndex >> 3) & 3;
          float packed = floor(
            (
              channel == 0 ? texel.r :
              channel == 1 ? texel.g :
              channel == 2 ? texel.b : texel.a
            ) * 255.0 + 0.5
          );
          float shifted = floor(packed / pow(2.0, float(lightIndex & 7)));
          return mod(shifted, 2.0) >= 1.0;
        }

        /**
         * 灯索引列表：直接读「这个图块到底有哪些灯」，不用把场景所有灯挨个判一遍。
         * 计数写满槽位（LIST_SLOTS）说明该图块可能溢出，返回 -1 让调用方回退到全灯循环。
         */
        int tileLightCount(vec2 tilePos) {
          vec2 uv = (tilePos + 0.5) / vec2(scene_LightTileParams.x, scene_LightTileParams.y);
          return int(floor(texture2D(scene_LightTileCounts, uv).r * 255.0 + 0.5));
        }

        int tileLightIndex(vec2 tilePos, int slot) {
          float x = tilePos.x * scene_LightTileListParams.z + float(slot);
          vec2 uv = vec2(
            (x + 0.5) / scene_LightTileListParams.x,
            (tilePos.y + 0.5) / scene_LightTileListParams.y
          );
          // 纹素值 = 灯序号 + 1，0 表示空槽
          return int(floor(texture2D(scene_LightTileIndices, uv).r * 255.0 + 0.5)) - 1;
        }
      #endif

      // 图层剔除 + 图块剔除，两者都通过才对该灯求值。
      bool lightAffectsTile(int lightIndex, ivec2 rendererLayer, ivec2 cullingMask) {
        #ifdef SCENE_LIGHT_TILE_CULLING
          if (!isLightInTile(lightIndex)) {
            return false;
          }
        #endif
        return !isRendererCulledByLight(rendererLayer, cullingMask);
      }

      // Single light evaluation shared by every punctual light type.
      // Factors follow ForwardPassPBR exactly: the forward light loop builds
      // `irradiance = NoL * lightColor * PI` once, the diffuse lobe cancels that PI through
      // BRDF_Diffuse_Lambert while the specular lobe keeps it, and both lobes are multiplied by
      // the multi-scattering energy compensation of the material.
      vec3 shadeLight(
        vec3 normal,
        vec3 viewDir,
        vec3 lightDir,
        vec3 lightColor,
        vec3 f0,
        float specularF90,
        vec3 diffuseColor,
        float roughness,
        vec3 energyCompensation
      ) {
        float NoL = saturate(dot(normal, lightDir));
        if (NoL <= 0.0) {
          return vec3(0.0);
        }

        vec3 halfDir = normalize(lightDir + viewDir);
        float NoV = saturate(dot(normal, viewDir));
        float NoH = saturate(dot(normal, halfDir));
        float VoH = saturate(dot(viewDir, halfDir));

        vec3 F = fresnelSchlick(VoH, f0, specularF90);
        float D = distributionGGX(NoH, roughness);
        float V = visibilitySmith(NoV, NoL, roughness);

        vec3 specular = D * V * F * PI * energyCompensation;
        // The forward diffuse lobe does not subtract F, so neither does this one.
        vec3 diffuse = diffuseColor;
        return (diffuse + specular) * lightColor * NoL;
      }

      // 取灯数据纹理里第 lightIndex 盏灯的第 texel 个纹素。
      vec4 fetchLightTexel(int lightIndex, int texel) {
        int perLight = 4;
        int perRow = int(scene_LightDataParams.x);
        int row = lightIndex / perRow;
        int col = lightIndex - row * perRow;
        vec2 uv = vec2(
          (float(col * perLight + texel) + 0.5) / float(perRow * perLight),
          (float(row) + 0.5) / scene_LightDataParams.y
        );
        return texture2D(scene_LightDataTexture, uv);
      }

      // 单盏点光的贡献。参数化是为了让「图块列表遍历」与「全灯遍历」共用同一份求值，
      // 两条路径的灯序号来源不同，光照公式必须完全一致。
      #ifdef SCENE_POINT_LIGHT_COUNT
      vec3 evalPointLight(int i, vec3 positionWS, vec3 normal, vec3 viewDir, vec3 f0, float specularF90, vec3 diffuseColor, float roughness, vec3 energyCompensation) {
        vec3 toLight = scene_PointLightPosition[i] - positionWS;
        float distanceSquared = dot(toLight, toLight);
        float range = scene_PointLightDistance[i];
        // Same falloff as the forward path: clamp(1 - (d/range)^4). The forward shader has
        // no inverse-square term, so using one here would make deferred visibly darker.
        float rangeAttenuation = clamp(1.0 - pow(distanceSquared / (range * range), 2.0), 0.0, 1.0);
        if (rangeAttenuation <= 0.0) {
          return vec3(0.0);
        }
        vec3 lightDir = toLight / sqrt(max(distanceSquared, 0.000001));
        return shadeLight(
          normal,
          viewDir,
          lightDir,
          scene_PointLightColor[i] * rangeAttenuation,
          f0,
          specularF90,
          diffuseColor,
          roughness,
          energyCompensation
        );
      }
      #endif

      // 单盏聚光的贡献（含可选阴影采样）。
      #ifdef SCENE_SPOT_LIGHT_COUNT
      vec3 evalSpotLight(int i, int shadowIndex, vec3 positionWS, vec3 normal, vec3 viewDir, vec3 f0, float specularF90, vec3 diffuseColor, float roughness, vec3 energyCompensation) {
        vec3 toLight = scene_SpotLightPosition[i] - positionWS;
        float distanceSquared = dot(toLight, toLight);
        float range = scene_SpotLightDistance[i];
        float rangeAttenuation = clamp(1.0 - pow(distanceSquared / (range * range), 2.0), 0.0, 1.0);
        if (rangeAttenuation <= 0.0) {
          return vec3(0.0);
        }
        vec3 lightDir = toLight / sqrt(max(distanceSquared, 0.000001));
        // Same cone test as the forward path: smoothstep between the penumbra and the cone edge.
        float angleCos = dot(lightDir, -scene_SpotLightDirection[i]);
        float spotEffect = smoothstep(scene_SpotLightPenumbraCos[i], scene_SpotLightAngleCos[i], angleCos);
        if (spotEffect <= 0.0) {
          return vec3(0.0);
        }

        float spotShadow = 1.0;
        #ifdef SCENE_SPOT_SHADOW
          // 只有被投影的那盏灯（params.x）采样阴影图，其余灯仍按无阴影计算。
          if (shadowIndex == int(scene_SpotShadowParams.x)) {
            vec4 shadowCoord = scene_SpotShadowMatrix * vec4(positionWS, 1.0);
            if (shadowCoord.z > 0.0 && shadowCoord.z < 1.0 && shadowCoord.w > 0.0) {
              vec2 uv = shadowCoord.xy / shadowCoord.w;
              if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
                // 这里只能用 texture2D：本 shader 是 GLSL ES 1.00 风格（全文用 texture2D），
                // textureLod 在 ES 1.00 的片元着色器里不存在，开了这个宏会直接编译失败。
                float depth = texture2D(scene_SpotShadowMap, uv).r;
                spotShadow = (shadowCoord.z - scene_SpotShadowParams.z) > depth ? 0.0 : 1.0;
              }
            }
            spotShadow = mix(1.0, spotShadow, scene_SpotShadowParams.y);
          }
        #endif

        return shadeLight(
          normal,
          viewDir,
          lightDir,
          scene_SpotLightColor[i] * spotEffect * rangeAttenuation * spotShadow,
          f0,
          specularF90,
          diffuseColor,
          roughness,
          energyCompensation
        );
      }
      #endif

      // ---- 灯数据纹理版本：不依赖 SCENE_POINT/SPOT_LIGHT_COUNT，灯数变化不重编译 ----
      // 图层掩码排在纹素 3 的 y / z 两半（各 16 位），与 ivec2 形式的 cullingMask 对齐。
      ivec2 lightTexelCullingMask(int lightIndex) {
        vec4 texel3 = fetchLightTexel(lightIndex, 3);
        return ivec2(int(texel3.y + 0.5), int(texel3.z + 0.5));
      }

      vec3 evalPointLightTex(int i, vec3 positionWS, vec3 normal, vec3 viewDir, vec3 f0, float specularF90, vec3 diffuseColor, float roughness, vec3 energyCompensation) {
        vec4 texel0 = fetchLightTexel(i, 0);
        vec4 texel1 = fetchLightTexel(i, 1);
        vec3 toLight = texel0.xyz - positionWS;
        float distanceSquared = dot(toLight, toLight);
        float range = texel0.w;
        float rangeAttenuation = clamp(1.0 - pow(distanceSquared / (range * range), 2.0), 0.0, 1.0);
        if (rangeAttenuation <= 0.0) {
          return vec3(0.0);
        }
        vec3 lightDir = toLight / sqrt(max(distanceSquared, 0.000001));
        return shadeLight(
          normal,
          viewDir,
          lightDir,
          texel1.rgb * rangeAttenuation,
          f0,
          specularF90,
          diffuseColor,
          roughness,
          energyCompensation
        );
      }

      vec3 evalSpotLightTex(int i, int shadowIndex, vec3 positionWS, vec3 normal, vec3 viewDir, vec3 f0, float specularF90, vec3 diffuseColor, float roughness, vec3 energyCompensation) {
        vec4 texel0 = fetchLightTexel(i, 0);
        vec4 texel1 = fetchLightTexel(i, 1);
        vec4 texel2 = fetchLightTexel(i, 2);
        vec4 texel3 = fetchLightTexel(i, 3);
        vec3 toLight = texel0.xyz - positionWS;
        float distanceSquared = dot(toLight, toLight);
        float range = texel0.w;
        float rangeAttenuation = clamp(1.0 - pow(distanceSquared / (range * range), 2.0), 0.0, 1.0);
        if (rangeAttenuation <= 0.0) {
          return vec3(0.0);
        }
        vec3 lightDir = toLight / sqrt(max(distanceSquared, 0.000001));
        float angleCos = dot(lightDir, -texel2.xyz);
        float spotEffect = smoothstep(texel3.x, texel2.w, angleCos);
        if (spotEffect <= 0.0) {
          return vec3(0.0);
        }

        float spotShadow = 1.0;
        #ifdef SCENE_SPOT_SHADOW
          if (shadowIndex == int(scene_SpotShadowParams.x)) {
            vec4 shadowCoord = scene_SpotShadowMatrix * vec4(positionWS, 1.0);
            if (shadowCoord.z > 0.0 && shadowCoord.z < 1.0 && shadowCoord.w > 0.0) {
              vec2 uv = shadowCoord.xy / shadowCoord.w;
              if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
                float depth = texture2D(scene_SpotShadowMap, uv).r;
                spotShadow = (shadowCoord.z - scene_SpotShadowParams.z) > depth ? 0.0 : 1.0;
              }
            }
            spotShadow = mix(1.0, spotShadow, scene_SpotShadowParams.y);
          }
        #endif

        return shadeLight(
          normal,
          viewDir,
          lightDir,
          texel1.rgb * spotEffect * rangeAttenuation * spotShadow,
          f0,
          specularF90,
          diffuseColor,
          roughness,
          energyCompensation
        );
      }

      void frag(Varyings v) {
        vec4 gb0 = texture2D(material_GBuffer0, v.v_uv);
        vec4 gb1 = texture2D(material_GBuffer1, v.v_uv);
        vec4 gb2 = texture2D(material_GBuffer2, v.v_uv);
        vec4 gb3 = texture2D(material_GBuffer3, v.v_uv);
        vec4 gb4 = texture2D(material_GBuffer4, v.v_uv);

        vec3 albedo = gb0.rgb;
        float ambientOcclusion = gb0.a;
        // Coverage: gb2.a is 1 only where the G-buffer actually rasterized geometry.
        if (gb2.a <= 0.0) {
          discard;
        }
        vec3 normal = decodeNormalOctahedral(gb1.xy);
        float roughness = max(gb1.z, 0.045);
        float metallic = gb1.w;
        vec3 emission = gb2.rgb;
        vec3 positionWS = gb3.xyz;
        // The lighting pass has no renderer of its own, so Light.cullingMask has to be
        // evaluated against the layer that the G-buffer pass recorded per pixel.
        ivec2 rendererLayer = decodeLayerMask(gb4);

        vec3 viewDir = normalize(camera_Position - positionWS);
        // Dielectric base for IOR 1.5 with the default white specularColor and specularIntensity 1,
        // which is exactly what PBR/BSDF.glsl's initBSDFData derives on the forward path.
        vec3 dielectricF0 = vec3(0.04);
        float dielectricF90 = 1.0;
        vec3 f0 = mix(dielectricF0, albedo, metallic);
        float specularF90 = mix(dielectricF90, 1.0, metallic);
        vec3 diffuseColor = albedo * (1.0 - metallic) * (1.0 - max(max(dielectricF0.r, dielectricF0.g), dielectricF0.b));

        float NoV = saturate(dot(normal, viewDir));
        vec2 dfg = envDFGApprox(roughness, NoV);
        // Kulla & Conty multi-scattering compensation, same closed form as initBSDFData.
        vec3 energyCompensation = 1.0 + f0 * (1.0 / max(dfg.x + dfg.y, 0.000001) - 1.0);

        // Ambient / IBL diffuse: the scene ambient light, attenuated by the G-buffer AO.
        // The 1/PI is the Lambert BRDF factor the forward path applies through
        // BRDF_Diffuse_Lambert; without it the ambient term is PI times too bright.
        // Without SH the forward path multiplies the flat color by PI before that 1/PI.
        #ifdef SCENE_USE_SH
          vec3 irradiance = deferredIrradianceFromSH(scene_EnvSH, normal);
        #else
          vec3 irradiance = scene_EnvMapLight.diffuse * PI;
        #endif
        vec3 color =
          emission + diffuseColor * irradiance * (scene_EnvMapLight.diffuseIntensity * RECIPROCAL_PI) * ambientOcclusion;

        // Shadow attenuation for the sun light only, exactly like the forward path:
        // ForwardPassPBR samples once and applies it to direct light index 0.
        float shadowAttenuation = 1.0;
        #ifdef NEED_CALCULATE_SHADOWS
          vec3 shadowCoord = getShadowCoord(positionWS);
          shadowAttenuation = sampleShadowMap(positionWS, shadowCoord);
        #endif

        #ifdef SCENE_DIRECT_LIGHT_COUNT
          for (int i = 0; i < SCENE_DIRECT_LIGHT_COUNT; i++) {
            // No `continue` here: it triggers a flickering bug on Safari 16.1 in the forward shader.
            if (!isRendererCulledByLight(rendererLayer, scene_DirectLightCullingMask[i])) {
              vec3 lightDir = normalize(-scene_DirectLightDirection[i]);
              vec3 lightColor = scene_DirectLightColor[i];
              #ifdef NEED_CALCULATE_SHADOWS
                if (i == 0) {
                  lightColor *= shadowAttenuation;
                }
              #endif
              color += shadeLight(
                normal,
                viewDir,
                lightDir,
                lightColor,
                f0,
                specularF90,
                diffuseColor,
                roughness,
                energyCompensation
              );
            }
          }
        #endif

        // 灯迭代上界：数组按宏开到固定容量，真实灯数由 scene_LightCounts 提供。
        #if defined(SCENE_POINT_LIGHT_COUNT) && defined(SCENE_SPOT_LIGHT_COUNT)
          const int LIGHT_ITER_MAX = SCENE_POINT_LIGHT_COUNT + SCENE_SPOT_LIGHT_COUNT;
        #elif defined(SCENE_POINT_LIGHT_COUNT)
          const int LIGHT_ITER_MAX = SCENE_POINT_LIGHT_COUNT;
        #elif defined(SCENE_SPOT_LIGHT_COUNT)
          const int LIGHT_ITER_MAX = SCENE_SPOT_LIGHT_COUNT;
        #else
          const int LIGHT_ITER_MAX = 0;
        #endif

        int pointLightCount = int(scene_LightCounts.x);
        int spotLightCount = int(scene_LightCounts.y);
        int lightTotal = pointLightCount + spotLightCount;

        #ifdef SCENE_LIGHT_TILE_CULLING
          #ifdef GRAPHICS_API_WEBGL2
            // 索引列表驱动：只遍历本图块自己的灯。这是去掉 32 盏掩码上限的关键——
            // 灯序号从列表纹理里取，循环次数等于本图块灯数，与场景总灯数无关。
            // 动态下标索引 uniform 数组只在 GLSL ES 3.00（WebGL2）合法，WebGL1 走下面的掩码路径。
            // 循环上界用固定容量常量，真实灯数来自 scene_LightCounts，灯全从数据纹理取，
            // 因此这个分支不需要任何 SCENE_*_LIGHT_COUNT 宏，灯数变化不触发材质重编译。
            const int LIGHT_TEX_ITER_MAX = 256;
            vec2 punctualTilePos = floor((gl_FragCoord.xy - scene_LightTileOrigin) / scene_LightTileParams.z);
            int tileCount = tileLightCount(punctualTilePos);
            // 计数写满槽位说明该图块可能溢出，回退为全灯循环，保证一盏都不漏
            bool listOverflow = tileCount >= int(scene_LightTileListParams.z);
            int iterLimit = listOverflow ? lightTotal : min(tileCount, lightTotal);

            for (int s = 0; s < LIGHT_TEX_ITER_MAX; s++) {
              if (s >= iterLimit) {
                break;
              }
              int lightIndex = listOverflow ? s : tileLightIndex(punctualTilePos, s);
              if (lightIndex < 0 || lightIndex >= lightTotal) {
                continue;
              }

              if (lightIndex < pointLightCount) {
                if (!isRendererCulledByLight(rendererLayer, lightTexelCullingMask(lightIndex))) {
                  color += evalPointLightTex(
                    lightIndex,
                    positionWS,
                    normal,
                    viewDir,
                    f0,
                    specularF90,
                    diffuseColor,
                    roughness,
                    energyCompensation
                  );
                }
              } else {
                if (!isRendererCulledByLight(rendererLayer, lightTexelCullingMask(lightIndex))) {
                  color += evalSpotLightTex(
                    lightIndex - pointLightCount,
                    lightIndex - pointLightCount,
                    positionWS,
                    normal,
                    viewDir,
                    f0,
                    specularF90,
                    diffuseColor,
                    roughness,
                    energyCompensation
                  );
                }
              }
            }
          #else
            // WebGL1：uniform 数组不能用运行期下标，仍按全灯循环 + 位掩码测试。
            #ifdef SCENE_POINT_LIGHT_COUNT
              for (int i = 0; i < SCENE_POINT_LIGHT_COUNT; i++) {
                if (i >= pointLightCount) {
                  break;
                }
                if (lightAffectsTile(i, rendererLayer, scene_PointLightCullingMask[i])) {
                  color += evalPointLight(i, positionWS, normal, viewDir, f0, specularF90, diffuseColor, roughness, energyCompensation);
                }
              }
            #endif

            #ifdef SCENE_POINT_LIGHT_COUNT
              const int pointLightBase = SCENE_POINT_LIGHT_COUNT;
            #else
              const int pointLightBase = 0;
            #endif

            #ifdef SCENE_SPOT_LIGHT_COUNT
              for (int i = 0; i < SCENE_SPOT_LIGHT_COUNT; i++) {
                if (i >= spotLightCount) {
                  break;
                }
                if (lightAffectsTile(pointLightBase + i, rendererLayer, scene_SpotLightCullingMask[i])) {
                  color += evalSpotLight(i, i, positionWS, normal, viewDir, f0, specularF90, diffuseColor, roughness, energyCompensation);
                }
              }
            #endif
          #endif
        #else
          // 没开图块剔除（纯前向等价路径）：遍历全部灯
          #ifdef SCENE_POINT_LIGHT_COUNT
            for (int i = 0; i < SCENE_POINT_LIGHT_COUNT; i++) {
              if (i >= pointLightCount) {
                break;
              }
              color += evalPointLight(i, positionWS, normal, viewDir, f0, specularF90, diffuseColor, roughness, energyCompensation);
            }
          #endif

          #ifdef SCENE_SPOT_LIGHT_COUNT
            for (int i = 0; i < SCENE_SPOT_LIGHT_COUNT; i++) {
              if (i >= spotLightCount) {
                break;
              }
              color += evalSpotLight(i, i, positionWS, normal, viewDir, f0, specularF90, diffuseColor, roughness, energyCompensation);
            }
          #endif
        #endif

        // Specular IBL: prefiltered environment probe sampled at roughness-mapped LOD plus the
        // DFG fit. Without this, metals in the deferred path had no reflection at all.
        #ifdef SCENE_USE_SPECULAR_ENV
          {
            vec3 reflectVec = reflect(-viewDir, normal);
            float lod = roughness * scene_EnvMapLight.mipMapLevel;
            #ifdef HAS_TEX_LOD
              vec4 envSample = textureCubeLodEXT(scene_EnvSpecularSampler, reflectVec, lod);
            #else
              vec4 envSample = textureCube(scene_EnvSpecularSampler, reflectVec, lod);
            #endif
            #ifdef ENGINE_NO_SRGB
              envSample = sRGBToLinear(envSample);
            #endif
            vec3 radiance = envSample.rgb * scene_EnvMapLight.specularIntensity;
            // Specular occlusion follows the forward path: it darkens reflections in creases
            // instead of letting AO only touch the diffuse term.
            float specularAO = evaluateSpecularOcclusion(NoV, ambientOcclusion, roughness);
            color += radiance * (f0 * dfg.x + specularF90 * dfg.y) * specularAO * energyCompensation;
          }
        #endif

        gl_FragColor = vec4(color, gb2.a);
      }
    }
  }
}
