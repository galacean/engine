// Keep RenderState in sync with the inline DepthNormals passes in PBR.shader and Unlit.shader.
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
  }
}
