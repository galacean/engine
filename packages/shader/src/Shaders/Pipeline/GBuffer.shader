Shader "Pipeline/GBuffer" {
  SubShader "Default" {
    Pass "GBuffer" {
      Tags { pipelineStage = "GBuffer" }

      DepthState = {
        Enabled = true;
        WriteEnabled = true;
        CompareFunction = CompareFunction.LessEqual;
      }

      RasterState = {
        CullMode = CullMode.Back;
      }

      RenderQueueType = Opaque;

      VertexShader = GBufferPBRVertex;
      FragmentShader = GBufferPBRFragment;

      #include "ShaderLibrary/PBR/GBufferPBR.glsl"
    }
  }
}
