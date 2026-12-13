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
      };

      struct v2f {
        vec2 v_uv;
        vec4 v_color;
      };

      #include "ShaderLibrary/UI/MaskClip.glsl"

      mat4 renderer_MVPMat;
      sampler2D renderElement_TextTexture;

      v2f TextVertex(a2v attr) {
        v2f v;
        gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0);
        #if RENDERER_UI_ALPHA_PAIR == 2
            clipUIVertex(gl_Position);
        #endif
        v.v_uv = attr.TEXCOORD_0;
        v.v_color = attr.COLOR_0;
        return v;
      }

      void TextFragment(v2f v) {
        vec4 texColor = texture2D(renderElement_TextTexture, v.v_uv);
        float coverage = texColor.r;
        vec4 finalColor = vec4(v.v_color.rgb, v.v_color.a * coverage);
        #ifdef RENDERER_UI_ALPHA_PAIR
        finalColor.a *= uiCoverage();
        #elif defined(RENDERER_UI_MASK) || defined(RENDERER_UI_MASK_EXTENDED) || defined(RENDERER_UI_SAMPLE_MASK)
        clipUI();
        #endif

        gl_FragColor = finalColor;
      }
    }
  }
}
