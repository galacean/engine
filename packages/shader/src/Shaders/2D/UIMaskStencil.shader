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
          if (!sampleUIMask(renderElement_MaskTexture, v.unitXY, renderElement_MaskUV, renderElement_MaskSampling, true)) discard;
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
  }
}
