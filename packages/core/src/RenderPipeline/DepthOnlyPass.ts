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

  override onRender(context: RenderContext, cullingResults: CullingResults, needsStencil = false): void {
    const { engine } = this;
    const { camera } = context;
    const { width, height } = camera.pixelViewport;
    const renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      this.renderTarget,
      width,
      height,
      null,
      needsStencil ? TextureFormat.Depth24Stencil8 : TextureFormat.Depth24,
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
    rhi.clearRenderTarget(engine, needsStencil ? CameraClearFlags.DepthStencil : CameraClearFlags.Depth, null);
    context.canClearStencil = needsStencil;

    engine._renderCount++;
    try {
      cullingResults.opaqueQueue.render(context, PipelineStage.DepthOnly);
      cullingResults.alphaTestQueue.render(context, PipelineStage.DepthOnly);
    } finally {
      // The prepass target is separate from Forward. Its stencil contents are not reused.
      if (needsStencil) camera.scene!._maskManager.discardMasks();
      context.canClearStencil = false;
    }
    camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, renderTarget.depthTexture);
  }

  release(): void {
    this.engine._renderTargetPool.freeRenderTarget(this.renderTarget);
    this.renderTarget = null;
  }
}
