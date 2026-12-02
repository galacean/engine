Shader "Pipeline/DepthOnly" {
  SubShader "Default" {
    Pass "DepthOnly" {
      Tags { pipelineStage = "DepthOnly" }

      RenderQueueType material_DepthOnlyRenderQueue;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = material_DepthOnlyRenderQueue;

      VertexShader = depthOnlyVertex;
      FragmentShader = depthOnlyFragment;

      #define DEPTH_USE_VERTEX_COLOR
      #include "ShaderLibrary/Pipeline/DepthOnly.glsl"
    }

    Pass "UnlitDepthOnly" {
      Tags { pipelineStage = "DepthOnly" }

      RenderQueueType material_DepthOnlyRenderQueue;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = material_DepthOnlyRenderQueue;

      VertexShader = depthOnlyVertex;
      FragmentShader = depthOnlyFragment;

      #include "ShaderLibrary/Pipeline/DepthOnly.glsl"
    }
  }
}
