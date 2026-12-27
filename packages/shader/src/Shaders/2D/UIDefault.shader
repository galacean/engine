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
          #ifdef RENDERER_UI_RECT_MASK
            vec4 CLIP_RECT;
          #endif
      };

      struct Varyings {
          vec2 v_uv;
          vec4 v_color;
          #ifdef RENDERER_UI_RECT_MASK
            vec4 v_clip;
          #endif
      };

      Varyings vert(Attributes attr) {
          Varyings v;

          gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0);
          v.v_uv = attr.TEXCOORD_0;
          v.v_color = attr.COLOR_0;
          #ifdef RENDERER_UI_RECT_MASK
            v.v_clip = getUIClipPosition(gl_Position, attr.CLIP_RECT);
          #endif

          return v;
      }

      void frag(Varyings v) {
          vec4 baseColor = texture2D(renderer_UITexture, v.v_uv);
          vec4 finalColor = baseColor * v.v_color;

          #ifdef RENDERER_UI_RECT_MASK
            clipUIRect(v.v_clip);
          #elif defined(RENDERER_UI_MASK)
            clipUI();
          #endif
          #ifdef ENGINE_SHOULD_SRGB_CORRECT
              finalColor = outputSRGBCorrection(finalColor);
          #endif

          gl_FragColor = finalColor;
      }
    }
  }
}
