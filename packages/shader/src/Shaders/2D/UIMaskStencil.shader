Shader "2D/UIMaskStencil" {
  SubShader "Default" {
    Pass "Shape" {
      Tags { pipelineStage = "Forward" }
      VertexShader = vert;
      FragmentShader = frag;
      #include "ShaderLibrary/UI/MaskSampling.glsl"

      struct Attributes { vec3 POSITION; };
      struct Varyings { vec2 unitXY; };
      mat4 renderElement_MaskMVP;
      mat4 renderElement_UIMaskSprite;
      vec4 renderElement_UIFragCoordToNDC;
      sampler2D renderElement_MaskTexture;
      vec4 renderElement_MaskUV;
      vec4 renderElement_MaskSampling;

      Varyings vert(Attributes attr) {
        Varyings v;
        v.unitXY = attr.POSITION.xy;
        gl_Position = renderElement_MaskMVP * vec4(attr.POSITION, 1.0);
        return v;
      }
      void frag(Varyings v) {
        #ifdef UI_MASK_STENCIL_SPRITE
          #ifdef UI_MASK_STENCIL_POINT
            // Reconstruct UV just as the receiver does: interpolation can select the adjacent texel at a point-filter boundary.
            vec2 unitXY = uiMaskUnitXY(renderElement_UIMaskSprite * uiMaskSamplePoint(renderElement_UIFragCoordToNDC));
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
