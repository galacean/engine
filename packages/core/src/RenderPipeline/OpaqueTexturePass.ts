import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Downsampling } from "../enums/Downsampling";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { Texture, Texture2D, TextureFilterMode } from "../texture";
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
  private _cameraColorTexture: Texture | null = null;
  private _renderTarget: RenderTarget | null = null;

  constructor(engine: Engine) {
    super(engine);
  }

  override onConfig(camera: Camera, cameraColorTexture: Texture): void {
    this._cameraColorTexture = cameraColorTexture;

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
  }

  override onRender(context: RenderContext, cameraColorTexture?: Texture2D): void {
    const colorTexture = cameraColorTexture ?? <Texture2D>this._cameraColorTexture;
    const opaqueRenderTarget = this._renderTarget!;

    Blitter._blitTexture(
      this.engine,
      colorTexture,
      opaqueRenderTarget,
      0,
      PipelineUtils.defaultViewport,
      null,
      0,
      undefined,
      RenderBufferLoadAction.DontCare
    );
    context.camera.shaderData.setTexture(
      Camera._cameraOpaqueTextureProperty,
      opaqueRenderTarget.getColorTexture(0)
    );
  }

  override release(): void {
    const renderTarget = this._renderTarget;
    if (renderTarget) {
      this.engine._renderTargetPool.freeRenderTarget(renderTarget);
      this._renderTarget = null;
    }
  }
}