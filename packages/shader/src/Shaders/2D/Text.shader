Shader "2D/Text" {
  SubShader "Default" {
    Pass "Default" {
      Tags { pipelineStage = "Forward", uiMask = "Shader" }

      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      DepthState = {
        WriteEnabled = false;
      }
      RasterState = {
        CullMode = CullMode.Off;
      }
      RenderQueueType = Transparent;

      VertexShader = TextVertex;
      FragmentShader = TextFragment;

      struct a2v {
        vec3 POSITION;
        vec2 TEXCOORD_0;
        vec4 COLOR_0;
        #ifdef RENDERER_UI_RECT_MASK
          vec4 CLIP_RECT;
        #endif
      };

      struct v2f {
        vec2 v_uv;
        vec4 v_color;
        #ifdef RENDERER_UI_RECT_MASK
          vec4 v_clip;
        #endif
      };

      #include "ShaderLibrary/UI/MaskClip.glsl"

      mat4 renderer_MVPMat;
      sampler2D renderElement_TextTexture;

      v2f TextVertex(a2v attr) {
        v2f v;
        gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0);
        v.v_uv = attr.TEXCOORD_0;
        v.v_color = attr.COLOR_0;
        #ifdef RENDERER_UI_RECT_MASK
          v.v_clip = getUIClipPosition(gl_Position, attr.CLIP_RECT);
        #endif
        return v;
      }

      void TextFragment(v2f v) {
        vec4 texColor = texture2D(renderElement_TextTexture, v.v_uv);
        float coverage = texColor.r;
        #ifdef RENDERER_UI_RECT_MASK
          clipUIRect(v.v_clip);
        #elif defined(RENDERER_UI_MASK)
          clipUI();
        #endif

        gl_FragColor = vec4(v.v_color.rgb, v.v_color.a * coverage);
      }
    }
  }
}
