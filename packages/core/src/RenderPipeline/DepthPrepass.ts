import { Color } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { ShaderMacro, ShaderProperty } from "../shader";
import { TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { RenderTarget } from "../texture/RenderTarget";
import { CullingResults } from "./CullingResults";
import { PipelinePass } from "./PipelinePass";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelineStage } from "./enums/PipelineStage";

/**
 * @internal
 */
export class DepthPrepass extends PipelinePass {
  private static readonly _octMacro = ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_OCT");
  private static readonly _depthNormalsRoughnessProp = ShaderProperty.getByName("camera_DepthNormalsRoughness");
  private static readonly _clearColor = new Color(0, 0, 0, 0);

  private static _resetCameraBindings(camera: Camera): void {
    const basicResources = camera.engine._basicResources;
    const cameraShaderData = camera.shaderData;
    const whiteTexture = basicResources.whiteTexture2D;
    const fallbackNormalsTexture = basicResources.transparentBlackTexture2D;
    if (cameraShaderData.getTexture(Camera._cameraDepthTextureProperty) !== whiteTexture) {
      cameraShaderData.setTexture(Camera._cameraDepthTextureProperty, whiteTexture);
    }
    if (cameraShaderData.getTexture(Camera._cameraDepthNormalsTextureProperty) !== fallbackNormalsTexture) {
      cameraShaderData.setTexture(Camera._cameraDepthNormalsTextureProperty, fallbackNormalsTexture);
    }
  }

  renderTarget: RenderTarget | null = null;

  private readonly _normalTextureFormat: TextureFormat;

  constructor(camera: Camera) {
    super(camera.engine);
    // Keep the attachment and its codec fixed across depth modes and roughness changes.
    if (this.engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      this._normalTextureFormat = TextureFormat.R16G16B16A16_SFloat;
    } else {
      this._normalTextureFormat = TextureFormat.R8G8B8A8_UNorm;
      camera.shaderData.enableMacro(DepthPrepass._octMacro);
    }
    DepthPrepass._resetCameraBindings(camera);
  }

  override onRender(context: RenderContext, cullingResults: CullingResults, needNormals = false): void {
    const { engine } = this;
    const camera = context.camera;
    const cameraShaderData = camera.shaderData;

    // Reset to fallback textures before recreating or binding the FBO to release old bindings
    // and prevent WebGL feedback loops when custom prepass shaders declare camera depth or normal samplers.
    DepthPrepass._resetCameraBindings(camera);

    const { width, height } = camera.pixelViewport;
    // The pool may reclaim the old target before allocating the replacement.
    const prevRenderTarget = this.renderTarget;
    this.renderTarget = null;
    const renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      prevRenderTarget,
      width,
      height,
      needNormals ? this._normalTextureFormat : null,
      TextureFormat.Depth24,
      true,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );
    this.renderTarget = renderTarget;

    context.setRenderTarget(renderTarget, PipelineUtils.defaultViewport, 0);
    engine._hardwareRenderer.clearRenderTarget(
      engine,
      needNormals ? CameraClearFlags.ColorDepth : CameraClearFlags.Depth,
      needNormals ? DepthPrepass._clearColor : null
    );
    engine._renderCount++;

    if (needNormals) {
      cameraShaderData.setFloat(
        DepthPrepass._depthNormalsRoughnessProp,
        camera._enableDepthNormalsRoughness ? 1.0 : 0.0
      );
    }

    const stage = needNormals ? PipelineStage.DepthNormals : PipelineStage.DepthOnly;
    cullingResults.opaqueQueue.render(context, stage);
    cullingResults.alphaTestQueue.render(context, stage);

    if (needNormals) {
      cameraShaderData.setTexture(Camera._cameraDepthNormalsTextureProperty, renderTarget.getColorTexture(0));
    }

    cameraShaderData.setTexture(Camera._cameraDepthTextureProperty, renderTarget.depthTexture);
  }

  release(camera?: Camera): void {
    if (camera) {
      DepthPrepass._resetCameraBindings(camera);
    }
    const renderTarget = this.renderTarget;
    if (renderTarget) {
      this.engine._renderTargetPool.freeRenderTarget(renderTarget);
      this.renderTarget = null;
    }
  }
}
