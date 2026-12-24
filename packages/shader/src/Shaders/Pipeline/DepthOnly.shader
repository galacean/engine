// Keep RenderState in sync with the inline DepthOnly passes in PBR.shader and Unlit.shader.
Shader "Pipeline/DepthOnly" {
  SubShader "Default" {
    Pass "DepthOnly" {
      Tags { pipelineStage = "DepthOnly" }

      RenderQueueType renderQueueType;

      RenderQueueType = renderQueueType;

      CullMode rasterStateCullMode;

      RasterState = {
        CullMode = rasterStateCullMode;
      }

      VertexShader = depthOnlyVertex;
      FragmentShader = depthOnlyFragment;

      #include "ShaderLibrary/Pipeline/DepthPrepass.glsl"
    }
  }
}
