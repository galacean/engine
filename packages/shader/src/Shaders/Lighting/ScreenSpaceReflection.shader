Shader "Lighting/ScreenSpaceReflection" {
  SubShader "Default" {
    Pass "BuildHiZMip0" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = buildHiZMip0Fragment;

      #define SSR_HIZ_MIP0_PASS
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRHiZPyramid.glsl"
    }

    Pass "BuildHiZMipN" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = buildHiZMipNFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRHiZPyramid.glsl"
    }

    Pass "CopyTexture" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = copyTextureFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"

      // Separate from Blit/Blit because GLES 3.0 mediump only guarantees +-16384 while Hi-Z depth spans up to 65000.
      highp sampler2D renderer_BlitTexture;
      vec4 renderer_SourceScaleOffset;
      float renderer_BlitMipLevel;

      void copyTextureFragment(Varyings v) {
        vec2 uv = v.v_uv * renderer_SourceScaleOffset.xy + renderer_SourceScaleOffset.zw;
        gl_FragColor = textureLod(renderer_BlitTexture, uv, renderer_BlitMipLevel);
      }
    }

    Pass "HiZTrace" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = hiZTraceFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRTrace.glsl"
    }

    Pass "TemporalResolve" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = temporalResolveFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRTemporalResolve.glsl"
    }

    Pass "ColorPyramidPrefilter" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = colorPyramidPrefilterFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRColorPyramid.glsl"
    }

    Pass "ColorPyramidDownsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = colorPyramidDownsampleFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRColorPyramid.glsl"
    }

    Pass "BilateralUpsample" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = bilateralUpsampleFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRBilateralUpsample.glsl"
    }
  }
}
