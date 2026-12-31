Shader "2D/UIMask" {
  SubShader "Default" {
    Pass "Shape" {
      Tags { pipelineStage = "Forward" }
      VertexShader = vert;
      FragmentShader = frag;

      struct Attributes { vec3 POSITION; };
      struct Varyings { vec2 v_uv; };

      mat4 renderElement_MaskMVP;
      vec4 renderElement_MaskUV;
      sampler2D renderElement_MaskTexture;
      float renderElement_MaskAlphaThreshold;

      Varyings vert(Attributes attr) {
        Varyings v;
        gl_Position = renderElement_MaskMVP * vec4(attr.POSITION, 1.0);
        #ifdef UI_MASK_SPRITE
          v.v_uv = mix(renderElement_MaskUV.xy, renderElement_MaskUV.zw, attr.POSITION.xy);
        #endif
        return v;
      }

      void frag(Varyings v) {
        #ifdef UI_MASK_SPRITE
          if (texture2D(renderElement_MaskTexture, v.v_uv).a < renderElement_MaskAlphaThreshold) {
            discard;
          }
        #endif
        gl_FragColor = vec4(0.0);
      }
    }
    Pass "Initialize" {
      Tags { pipelineStage = "UIStencilInitialize" }
      VertexShader = vert;
      FragmentShader = frag;
      struct Attributes { vec4 POSITION_UV; };
      void vert(Attributes attr) {
        gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
      }
      void frag() {
        gl_FragColor = vec4(0.0);
      }
    }
    Pass "Composite" {
      Tags { pipelineStage = "UIOverlayComposite" }
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.One;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      RasterState = { CullMode = CullMode.Off; }
      DepthState = { WriteEnabled = false; }
      VertexShader = vert;
      FragmentShader = frag;
      sampler2D renderer_BlitTexture;
      struct Attributes { vec4 POSITION_UV; };
      void vert(Attributes attr) {
        // All built-in Overlay draws share this clip depth and never write depth.
        gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
      }
      void frag() {
        gl_FragColor = texelFetch(renderer_BlitTexture, ivec2(gl_FragCoord.xy), 0);
      }
    }
  }
}
