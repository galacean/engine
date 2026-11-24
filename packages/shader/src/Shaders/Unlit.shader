Shader "Unlit" {
  Editor {
    Properties {
      Header("Base") {
        /** Base RGB tint and alpha multiplier. */
        material_BaseColor("BaseColor", Color) = (1, 1, 1, 1);
        /** RGBA texture multiplied by the base color. */
        material_BaseTexture("BaseTexture", Texture2D);
      }

      Header("Common") {
        /** Enables alpha blending and disables depth writes. */
        isTransparent("Transparent", Boolean) = false;
        /** Selects which sides of triangles are rendered. */
        renderFace("Render Face", Enum(Front:0, Back:1, Double:2)) = 0;
        /** Alpha blending mode, used when isTransparent is true. */
        blendMode("Blend Mode", Enum(Normal:0, Additive:1)) = 0;
        /** Discards fragments below this alpha threshold; zero disables alpha testing. */
        material_AlphaCutoff("AlphaCutoff", Range(0, 1, 0.01)) = 0;
        /** Scales UV0 by (x, y), then adds the (z, w) offset. */
        material_TilingOffset("TilingOffset", Vector4) = (1, 1, 0, 0);
      }
    }

  }

  SubShader "Default" {
    UsePass "Pipeline/ShadowCaster/Default/ShadowCaster"
    UsePass "Pipeline/DepthOnly/Default/DepthOnly"

    // Deferred path. An unlit surface has no lighting response, so it writes its color as
    // emission and leaves albedo at zero with metallic = 1: every light term (punctual,
    // ambient, specular IBL) then multiplies by zero and the pixel stays exactly the authored
    // color. Without this pass the object vanishes whenever a deferred pipeline is active.
    Pass "GBuffer" {
      Tags { pipelineStage = "GBuffer" }

      RenderQueueType renderQueueType;

      DepthState = {
        Enabled = true;
        WriteEnabled = true;
        CompareFunction = CompareFunction.LessEqual;
      }

      RasterState = {
        CullMode = CullMode.Back;
      }

      BlendState = {
        ColorWriteMask = ColorWriteMask.All;
      }

      RenderQueueType = renderQueueType;

      VertexShader = vertGBuffer;
      FragmentShader = fragGBuffer;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      #include "ShaderLibrary/Skin/Skin.glsl"
      #include "ShaderLibrary/Skin/BlendShape.glsl"
      #include "ShaderLibrary/Pipeline/GBufferCommon.glsl"

      vec4 material_TilingOffset;
      vec4 material_BaseColor;
      float material_AlphaCutoff;

      #ifdef MATERIAL_HAS_BASETEXTURE
          sampler2D material_BaseTexture;
      #endif

      struct GBufferVaryings {
          vec2 v_uv;
          vec3 v_positionWS;
      };

      GBufferVaryings vertGBuffer(Attributes attr) {
          GBufferVaryings v;

          vec4 position = vec4(attr.POSITION, 1.0);

          #ifdef RENDERER_HAS_NORMAL
              vec3 normal = attr.NORMAL;
              #ifdef RENDERER_HAS_TANGENT
                  vec4 tangent = attr.TANGENT;
              #endif
          #endif

          #ifdef RENDERER_HAS_BLENDSHAPE
              calculateBlendShape(attr, position
                  #ifdef RENDERER_HAS_NORMAL
                      , normal
                      #ifdef RENDERER_HAS_TANGENT
                          , tangent
                      #endif
                  #endif
              );
          #endif

          #ifdef RENDERER_HAS_SKIN
              mat4 skinMatrix = getSkinMatrix(attr);
              position = skinMatrix * position;
          #endif

          #ifdef RENDERER_HAS_UV
              v.v_uv = attr.TEXCOORD_0;
          #else
              v.v_uv = vec2(0.0);
          #endif
          #ifdef MATERIAL_NEED_TILING_OFFSET
              v.v_uv = v.v_uv * material_TilingOffset.xy + material_TilingOffset.zw;
          #endif

          vec4 positionWS = renderer_ModelMat * position;
          v.v_positionWS = positionWS.xyz / positionWS.w;

          gl_Position = renderer_MVPMat * position;

          return v;
      }

      GBufferOutput fragGBuffer(GBufferVaryings v) {
          vec4 baseColor = material_BaseColor;

          #ifdef MATERIAL_HAS_BASETEXTURE
              baseColor *= texture2DSRGB(material_BaseTexture, v.v_uv);
          #endif

          #ifdef MATERIAL_IS_ALPHA_CUTOFF
              if (baseColor.a < material_AlphaCutoff) {
                  discard;
              }
          #endif

          GBufferOutput output;
          output.gb0 = vec4(vec3(0.0), 1.0);
          // Flat normal: unlit pixels never shade, so any unit vector is fine.
          output.gb1 = vec4(encodeNormalOctahedral(vec3(0.0, 0.0, 1.0)), 1.0, 1.0);
          output.gb2 = vec4(baseColor.rgb, 1.0);
          output.gb3 = vec4(v.v_positionWS, 1.0);
          output.gb4 = encodeLayerMask(renderer_Layer.xy);
          return output;
      }
    }

    Pass "Forward Pass" {
      Tags { pipelineStage = "Forward" }

      RenderQueueType renderQueueType;
      BlendFactor sourceColorBlendFactor;
      BlendFactor destinationColorBlendFactor;
      BlendFactor sourceAlphaBlendFactor;
      BlendFactor destinationAlphaBlendFactor;
      CullMode rasterStateCullMode;
      Bool blendEnabled;
      Bool depthWriteEnabled;

      DepthState = {
        WriteEnabled = depthWriteEnabled;
      }

      BlendState = {
        Enabled = blendEnabled;
        SourceColorBlendFactor = sourceColorBlendFactor;
        DestinationColorBlendFactor = destinationColorBlendFactor;
        SourceAlphaBlendFactor = sourceAlphaBlendFactor;
        DestinationAlphaBlendFactor = destinationAlphaBlendFactor;
      }

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Fog.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      #include "ShaderLibrary/Skin/Skin.glsl"
      #include "ShaderLibrary/Skin/BlendShape.glsl"

      vec4 material_TilingOffset;
      vec4 material_BaseColor;
      float material_AlphaCutoff;

      #ifdef MATERIAL_HAS_BASETEXTURE
          sampler2D material_BaseTexture;
      #endif

      struct Varyings {
          vec2 v_uv;
          #if SCENE_FOG_MODE != 0
              vec3 v_positionVS;
          #endif
      };

      Varyings vert(Attributes attr) {
          Varyings v;

          vec4 position = vec4(attr.POSITION, 1.0);

          #ifdef RENDERER_HAS_NORMAL
              vec3 normal = attr.NORMAL;
              #ifdef RENDERER_HAS_TANGENT
                  vec4 tangent = attr.TANGENT;
              #endif
          #endif

          #ifdef RENDERER_HAS_BLENDSHAPE
              calculateBlendShape(attr, position
                  #ifdef RENDERER_HAS_NORMAL
                      , normal
                      #ifdef RENDERER_HAS_TANGENT
                          , tangent
                      #endif
                  #endif
              );
          #endif

          #ifdef RENDERER_HAS_SKIN
              mat4 skinMatrix = getSkinMatrix(attr);
              position = skinMatrix * position;
          #endif

          #ifdef RENDERER_HAS_UV
              v.v_uv = attr.TEXCOORD_0;
          #else
              v.v_uv = vec2(0.0);
          #endif
          #ifdef MATERIAL_NEED_TILING_OFFSET
              v.v_uv = v.v_uv * material_TilingOffset.xy + material_TilingOffset.zw;
          #endif

          gl_Position = renderer_MVPMat * position;

          #if SCENE_FOG_MODE != 0
              v.v_positionVS = (renderer_MVMat * position).xyz;
          #endif

          return v;
      }

      void frag(Varyings v) {
          vec4 baseColor = material_BaseColor;

          #ifdef MATERIAL_HAS_BASETEXTURE
              baseColor *= texture2DSRGB(material_BaseTexture, v.v_uv);
          #endif

          #ifdef MATERIAL_IS_ALPHA_CUTOFF
              if (baseColor.a < material_AlphaCutoff) {
                  discard;
              }
          #endif

          gl_FragColor = baseColor;

          #ifndef MATERIAL_IS_TRANSPARENT
              gl_FragColor.a = 1.0;
          #endif

          #if SCENE_FOG_MODE != 0
              gl_FragColor = fog(gl_FragColor, v.v_positionVS);
          #endif
      }
    }
  }
}
