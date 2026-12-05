Shader "Blit/Blit" {
  SubShader "Default" {
    Pass "Forward" {
      Tags { pipelineStage = "Forward" }

      Bool premultipliedSourceOver;
      BlendState = {
        Enabled = premultipliedSourceOver;
        SourceColorBlendFactor = BlendFactor.One;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      RasterState = { CullMode = CullMode.Off; }
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = frag;

      mediump sampler2D renderer_BlitTexture;
        float renderer_BlitMipLevel;
      vec4 renderer_SourceScaleOffset;

      struct Attributes {
        vec4 POSITION_UV;
      };

      struct Varyings {
        vec2 v_uv;
      };

      Varyings vert(Attributes attr) {
        Varyings v;
        gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
        v.v_uv = attr.POSITION_UV.zw;
        return v;
      }

      void frag(Varyings v) {
        vec2 uv = v.v_uv;
        uv = uv * renderer_SourceScaleOffset.xy + renderer_SourceScaleOffset.zw;

        gl_FragColor = textureLod(renderer_BlitTexture, uv, renderer_BlitMipLevel);
      }
    }
  }
}
