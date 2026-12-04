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

      #include "ShaderLibrary/Pipeline/DepthPrepass.glsl"
    }
  }
}
