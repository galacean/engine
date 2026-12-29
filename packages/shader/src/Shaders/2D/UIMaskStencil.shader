Shader "2D/UIMaskStencil" {
  SubShader "Default" {
    Pass "Shape" {
      Tags { pipelineStage = "Forward" }
      VertexShader = vert;
      FragmentShader = frag;

      struct Attributes { vec3 POSITION; };
      struct Varyings { vec2 unitXY; };
      mat4 renderElement_MaskMVP;
      mat4 renderElement_UIMaskSprite;
      vec4 renderElement_UIFragCoordToMaskSpace;
      sampler2D renderElement_MaskTexture;
      vec4 renderElement_MaskUV;
      float renderElement_MaskAlphaThreshold;

      Varyings vert(Attributes attr) {
        Varyings v;
        v.unitXY = attr.POSITION.xy;
        gl_Position = renderElement_MaskMVP * vec4(attr.POSITION, 1.0);
        return v;
      }
      void frag(Varyings v) {
        #ifdef UI_MASK_STENCIL_SPRITE
          vec2 unitXY = v.unitXY;
          #ifdef UI_MASK_STENCIL_POINT
            // Reconstruct UV at the pixel center to avoid interpolating across a point-filter boundary.
            vec4 mapping = renderElement_UIFragCoordToMaskSpace;
            vec2 point = (gl_FragCoord.xy - mapping.zw) * mapping.xy;
            vec4 q = renderElement_UIMaskSprite * vec4(point, 1.0, 0.0);
            unitXY = q.xy;
            #ifndef CAMERA_UI_OVERLAY
              unitXY /= q.z == 0.0 ? 1.0 : q.z;
            #endif
          #endif
          vec2 uv = mix(renderElement_MaskUV.xy, renderElement_MaskUV.zw, unitXY);
          if (textureLod(renderElement_MaskTexture, uv, 0.0).a < renderElement_MaskAlphaThreshold) discard;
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
