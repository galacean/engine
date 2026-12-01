import { Camera } from "../Camera";
import { Downsampling } from "../enums/Downsampling";
import { RenderPassLoadAction } from "../renderingHardwareInterface";
import { Texture2D, TextureFilterMode } from "../texture";
import { RenderTarget } from "../texture/RenderTarget";
import { TextureWrapMode } from "../texture/enums/TextureWrapMode";
import { Blitter } from "./Blitter";
import { PipelinePass } from "./PipelinePass";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";

/**
 * @internal
 * Opaque texture pass.
 */
export class OpaqueTexturePass extends PipelinePass<Texture2D> {
  private _renderTarget: RenderTarget | null = null;

  override onRender(context: RenderContext, cameraColorTexture: Texture2D): void {
    const camera = context.camera;
    const downsampling = camera.opaqueTextureDownsampling;
    const isNoDownsampling = downsampling === Downsampling.None;

    const viewport = camera.pixelViewport;
    const sizeScale = isNoDownsampling ? 1.0 : downsampling === Downsampling.TwoX ? 0.5 : 0.25;
    const opaqueRenderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      this.engine,
      this._renderTarget,
      viewport.width * sizeScale,
      viewport.height * sizeScale,
      camera._getInternalColorTextureFormat(),
      null,
      false,
      false,
      !camera._isInternalFormatHDR(),
      1,
      TextureWrapMode.Clamp,
      isNoDownsampling ? TextureFilterMode.Point : TextureFilterMode.Bilinear
    );

    this._renderTarget = opaqueRenderTarget;
    const passDescriptor = this._passDescriptor.reset(opaqueRenderTarget);
    passDescriptor.colorLoadAction = RenderPassLoadAction.DontCare;
    context.beginRenderPass(passDescriptor);
    Blitter.draw(this.engine, cameraColorTexture);
    context.endRenderPass();
    camera.shaderData.setTexture(Camera._cameraOpaqueTextureProperty, opaqueRenderTarget.getColorTexture(0));
  }

  release(): void {
    this.engine._renderTargetPool.freeRenderTarget(this._renderTarget);
    this._renderTarget = null;
  }
}
