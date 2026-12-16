Shader "2D/UIDefault" {
  SubShader "Default" {
    Pass "Default" {
      Tags { pipelineStage = "Forward", uiMask = "Shader" }

      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
        ColorBlendOperation = BlendOperation.Add;
        AlphaBlendOperation = BlendOperation.Add;
      }
      DepthState = {
        WriteEnabled = false;
      }
      RasterState = {
        CullMode = CullMode.Off;
      }
      RenderQueueType = Transparent;

      VertexShader = vert;
      FragmentShader = frag;

      #include "ShaderLibrary/Common/Common.glsl"

      #include "ShaderLibrary/UI/MaskClip.glsl"

      mat4 renderer_MVPMat;
      sampler2D renderer_UITexture;

      struct Attributes {
          vec3 POSITION;
          vec2 TEXCOORD_0;
          vec4 COLOR_0;
      };

      struct Varyings {
          vec2 v_uv;
          vec4 v_color;
      };

      Varyings vert(Attributes attr) {
          Varyings v;

          gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0);
          #if RENDERER_UI_ALPHA_PAIR == 2
              clipUIVertex(gl_Position);
          #endif
          v.v_uv = attr.TEXCOORD_0;
          v.v_color = attr.COLOR_0;
          #if RENDERER_UI_SAMPLE_MASK == 2
              // A single-texel Image has constant tint and texture color across each primitive.
              v.v_color *= textureLod(renderer_UITexture, vec2(0.5), 0.0);
              #ifdef ENGINE_SHOULD_SRGB_CORRECT
                  v.v_color = outputSRGBCorrection(v.v_color);
              #endif
          #endif

          return v;
      }

      void frag(Varyings v) {
          #if RENDERER_UI_SAMPLE_MASK == 2
              vec4 finalColor = v.v_color;
          #else
              vec4 baseColor = texture2D(renderer_UITexture, v.v_uv);
              vec4 finalColor = baseColor * v.v_color;
          #endif
          #ifdef RENDERER_UI_ALPHA_PAIR
              finalColor.a *= uiCoverage();
          #elif defined(RENDERER_UI_MASK) || defined(RENDERER_UI_MASK_EXTENDED) || defined(RENDERER_UI_SAMPLE_MASK)
              clipUI();
          #endif
          #if defined(ENGINE_SHOULD_SRGB_CORRECT) && RENDERER_UI_SAMPLE_MASK != 2
              finalColor = outputSRGBCorrection(finalColor);
          #endif
          gl_FragColor = finalColor;
      }
    }
  }
}
