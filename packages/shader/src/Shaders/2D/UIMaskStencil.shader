Shader "2D/UIMaskStencil" {
  SubShader "Default" {
    Pass "Shape" {
      Tags { pipelineStage = "Forward" }
      VertexShader = vert;
      FragmentShader = frag;
      #include "ShaderLibrary/UI/MaskSampling.glsl"

      struct Attributes { vec4 POSITION_UV; };
      struct Varyings { vec2 unitXY; };
      mat4 renderElement_MaskMVP;
      mat4 renderElement_UIMaskSprite;
      sampler2D renderElement_MaskTexture;
      vec4 renderElement_MaskUV;
      vec4 renderElement_MaskSampling;

      Varyings vert(Attributes attr) {
        Varyings v;
        v.unitXY = attr.POSITION_UV.xy;
        gl_Position = renderElement_MaskMVP * vec4(v.unitXY, 0.0, 1.0);
        return v;
      }
      void frag(Varyings v) {
        #ifdef UI_MASK_STENCIL_SPRITE
          #ifdef UI_MASK_STENCIL_POINT
            // Reconstruct UV just as the receiver does: interpolation can select the adjacent texel at a point-filter boundary.
            vec2 unitXY = uiMaskUnitXY(renderElement_UIMaskSprite * uiMaskSamplePoint());
          #else
            vec2 unitXY = v.unitXY;
          #endif
          if (!sampleUIMask(renderElement_MaskTexture, unitXY, renderElement_MaskUV, renderElement_MaskSampling, true)) discard;
        #endif
        gl_FragColor = vec4(0.0);
      }
    }
    Pass "Initialize" {
      Tags { pipelineStage = "UIStencilInitialize" }
      float renderElement_UISamples;
      VertexShader = vert;
      FragmentShader = frag;
      struct Attributes { vec4 POSITION_UV; };
      void vert(Attributes attr) {
        gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
      }
      void frag() {
        #ifdef RENDERER_UI_SAMPLE_MASK
          // Each passing sample contributes a distinct bit after the multisample average.
          // Four bits per channel, scaled by 1/64 to leave room for UNorm rounding at up to eight samples.
          int id = gl_SampleID;
          float bit = float(1 << (id & 3)) * renderElement_UISamples / 64.0;
          gl_FragColor = id < 4 ? vec4(bit, 0.0, 0.0, 0.0) : vec4(0.0, bit, 0.0, 0.0);
        #else
          gl_FragColor = vec4(0.0);
        #endif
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
