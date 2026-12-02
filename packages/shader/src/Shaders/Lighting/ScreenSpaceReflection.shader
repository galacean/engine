Shader "Lighting/ScreenSpaceReflection" {
  SubShader "Default" {
    Pass "BuildLinearDepth" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = buildLinearDepthFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRLinearDepth.glsl"
    }

    Pass "Trace" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = traceFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRTrace.glsl"
    }

    Pass "CaptureColor" {
      DepthState = {
        Enabled = false;
        WriteEnabled = false;
      }

      VertexShader = vert;
      FragmentShader = captureColorFragment;

      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Lighting/ScreenSpaceReflection/SSRColorPyramid.glsl"
    }
  }
}
