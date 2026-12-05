import { Camera } from "../Camera";
import { PipelinePass } from "../RenderPipeline/PipelinePass";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { RenderTarget } from "../texture/RenderTarget";
import { CullingResults } from "./CullingResults";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelineStage } from "./enums/PipelineStage";

/**
 * @internal
 * Depth only pass.
 */
export class DepthOnlyPass extends PipelinePass {
  renderTarget: RenderTarget | null;

  override onRender(context: RenderContext, cullingResults: CullingResults): void {
    const { engine } = this;
    const { camera } = context;
    const { z: width, w: height } = context.cameraPixelViewport;
    const renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      this.renderTarget,
      width,
      height,
      null,
      cullingResults.depthNeedsUIStencil ? TextureFormat.Depth24Stencil8 : TextureFormat.Depth24,
      true,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );

    this.renderTarget = renderTarget;

    const rhi = engine._hardwareRenderer;
    context.setRenderTarget(renderTarget, PipelineUtils.defaultViewport, 0);
    const { depthNeedsUIStencil } = cullingResults;
    rhi.clearRenderTarget(engine, depthNeedsUIStencil ? CameraClearFlags.DepthStencil : CameraClearFlags.Depth, null);
    const masks = camera.scene!._maskManager;
    engine._renderCount++;
    try {
      cullingResults.opaqueQueue.render(context, PipelineStage.DepthOnly);
      cullingResults.alphaTestQueue.render(context, PipelineStage.DepthOnly);
    } finally {
      if (depthNeedsUIStencil) {
        // Forward uses a different attachment and may use a different projection for the same mask writer.
        masks.resetUIMasks();
        engine._renderCount++;
      }
    }

    camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, renderTarget.depthTexture);
  }

  release(): void {
    this.engine._renderTargetPool.freeRenderTarget(this.renderTarget);
    this.renderTarget = null;
  }
}
