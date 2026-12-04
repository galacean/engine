Shader "Pipeline/DepthNormals" {
  SubShader "Default" {
    Pass "DepthNormals" {
      Tags { pipelineStage = "DepthNormals" }

      RenderQueueType renderQueueType;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = depthNormalsVertex;
      FragmentShader = depthNormalsFragment;

      #include "ShaderLibrary/Pipeline/DepthNormals.glsl"
    }

    Pass "PBRDepthNormals" {
      Tags { pipelineStage = "DepthNormals" }

      RenderQueueType renderQueueType;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = depthNormalsVertex;
      FragmentShader = depthNormalsFragment;

      #define DEPTH_NORMALS_PBR
      #include "ShaderLibrary/Pipeline/DepthNormals.glsl"
    }

    Pass "UnlitDepthNormals" {
      Tags { pipelineStage = "DepthNormals" }

      RenderQueueType renderQueueType;
      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      RenderQueueType = renderQueueType;

      VertexShader = depthNormalsVertex;
      FragmentShader = depthNormalsFragment;

      #define DEPTH_OMIT_VERTEX_COLOR
      #include "ShaderLibrary/Pipeline/DepthNormals.glsl"
    }
  }
}
