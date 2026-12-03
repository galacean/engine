import { Color } from "@galacean/engine-math";
import { RenderStateElementMap } from "../BasicResources";
import { Camera } from "../Camera";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { ShaderProperty } from "../shader";
import { ColorWriteMask } from "../shader/enums/ColorWriteMask";
import { RenderStateElementKey } from "../shader/enums/RenderStateElementKey";
import { TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { RenderTarget } from "../texture/RenderTarget";
import { CullingResults } from "./CullingResults";
import { PipelinePass } from "./PipelinePass";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelineStage } from "./enums/PipelineStage";

/**
 * @internal
 * Shared prepass producing `DepthOnly` or `DepthNormals` attachments.
 */
export class DepthPrepass extends PipelinePass {
  static readonly normalTextureFormat = TextureFormat.R16G16B16A16_SFloat;

  private static readonly _depthNormalsRoughnessProp = ShaderProperty.getByName("camera_DepthNormalsRoughness");
  private static readonly _clearColor = new Color(0, 0, 0, 0);
  private static readonly _depthOnlyFallbackStates: RenderStateElementMap = <RenderStateElementMap>{
    [RenderStateElementKey.BlendStateColorWriteMask0]: ColorWriteMask.None
  };

  /**
   * Bind safe fallback textures for `camera_DepthTexture` and `camera_DepthNormalsTexture` when not already bound.
   */
  static resetCameraBindings(camera: Camera): void {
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

  override onRender(
    context: RenderContext,
    cullingResults: CullingResults,
    needNormals: boolean = false,
    needRoughness: boolean = false
  ): void {
    const { engine } = this;
    const camera = context.camera;
    const cameraShaderData = camera.shaderData;

    // Reset to fallback textures before recreating or binding the FBO to release old bindings
    // and prevent WebGL feedback loops when custom prepass shaders declare camera depth or normal samplers.
    DepthPrepass.resetCameraBindings(camera);

    const { width, height } = camera.pixelViewport;
    const renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      this.renderTarget,
      Math.trunc(width),
      Math.trunc(height),
      needNormals ? DepthPrepass.normalTextureFormat : null,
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
      cameraShaderData.setFloat(DepthPrepass._depthNormalsRoughnessProp, needRoughness ? 1.0 : 0.0);

      // Stage 1: render DepthOnly-only shaders with color writes disabled to populate depth
      // while preserving the cleared (0, 0, 0, 0) normal sentinel.
      const fallbackStates = DepthPrepass._depthOnlyFallbackStates;
      cullingResults.opaqueQueue._renderStageFallback(
        context,
        PipelineStage.DepthOnly,
        PipelineStage.DepthNormals,
        fallbackStates
      );
      cullingResults.alphaTestQueue._renderStageFallback(
        context,
        PipelineStage.DepthOnly,
        PipelineStage.DepthNormals,
        fallbackStates
      );

      // Stage 2: draw DepthNormals passes after fallback depth so front fallback occluders reject background normals.
      cullingResults.opaqueQueue.render(context, PipelineStage.DepthNormals);
      cullingResults.alphaTestQueue.render(context, PipelineStage.DepthNormals);
      cameraShaderData.setTexture(Camera._cameraDepthNormalsTextureProperty, renderTarget.getColorTexture(0));
    } else {
      cullingResults.opaqueQueue.render(context, PipelineStage.DepthOnly);
      cullingResults.alphaTestQueue.render(context, PipelineStage.DepthOnly);
    }

    cameraShaderData.setTexture(Camera._cameraDepthTextureProperty, renderTarget.depthTexture);
  }

  release(camera?: Camera): void {
    const renderTarget = this.renderTarget;
    if (renderTarget) {
      if (camera) {
        DepthPrepass.resetCameraBindings(camera);
      }
      this.engine._renderTargetPool.freeRenderTarget(renderTarget);
      this.renderTarget = null;
    }
  }
}
