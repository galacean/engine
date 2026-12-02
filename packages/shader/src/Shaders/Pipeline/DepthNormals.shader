Shader "Pipeline/DepthNormals" {
  SubShader "Default" {
    Pass "DepthNormals" {
      Tags { pipelineStage = "DepthNormals" }

      RenderQueueType material_DepthOnlyRenderQueue;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = material_DepthOnlyRenderQueue;

      VertexShader = depthNormalsVertex;
      FragmentShader = depthNormalsFragment;

      #define DEPTH_USE_VERTEX_COLOR
      #include "ShaderLibrary/Pipeline/DepthNormals.glsl"
    }

    Pass "UnlitDepthNormals" {
      Tags { pipelineStage = "DepthNormals" }

      RenderQueueType material_DepthOnlyRenderQueue;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = material_DepthOnlyRenderQueue;

      VertexShader = depthNormalsVertex;
      FragmentShader = depthNormalsFragment;

      #include "ShaderLibrary/Pipeline/DepthNormals.glsl"
    }

    Pass "PBRDepthNormals" {
      Tags { pipelineStage = "DepthNormals" }

      RenderQueueType material_DepthOnlyRenderQueue;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = material_DepthOnlyRenderQueue;

      VertexShader = depthNormalsVertex;
      FragmentShader = depthNormalsFragment;

      #define DEPTH_USE_VERTEX_COLOR
      #define DEPTH_NORMALS_PBR
      #include "ShaderLibrary/Pipeline/DepthNormals.glsl"
    }
  }
}
