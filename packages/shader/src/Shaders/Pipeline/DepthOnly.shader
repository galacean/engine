Shader "Pipeline/DepthOnly" {
  SubShader "Default" {
    Pass "DepthOnly" {
      Tags { pipelineStage = "DepthOnly" }

      RenderQueueType renderQueueType;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = depthOnlyVertex;
      FragmentShader = depthOnlyFragment;

      #include "ShaderLibrary/Pipeline/DepthOnly.glsl"
    }

    Pass "PBRDepthOnly" {
      Tags { pipelineStage = "DepthOnly" }

      RenderQueueType renderQueueType;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = depthOnlyVertex;
      FragmentShader = depthOnlyFragment;

      #define DEPTH_ALWAYS_TILING_OFFSET
      #include "ShaderLibrary/Pipeline/DepthOnly.glsl"
    }

    Pass "UnlitDepthOnly" {
      Tags { pipelineStage = "DepthOnly" }

      RenderQueueType renderQueueType;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = depthOnlyVertex;
      FragmentShader = depthOnlyFragment;

      #define DEPTH_OMIT_VERTEX_COLOR
      #include "ShaderLibrary/Pipeline/DepthOnly.glsl"
    }
  }
}
