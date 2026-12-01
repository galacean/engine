import { Color } from "@galacean/engine-math";
import { RenderStateElementMap } from "../BasicResources";
import { Camera } from "../Camera";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { IHardwareRenderer } from "../renderingHardwareInterface";
import { ShaderMacro } from "../shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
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
  private static readonly _packedNormalMacro = ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8");
  private static readonly _clearColor = new Color(0, 0, 0, 0);
  private static readonly _depthOnlyFallbackStates: RenderStateElementMap = <RenderStateElementMap>{
    [RenderStateElementKey.BlendStateColorWriteMask0]: ColorWriteMask.None
  };

  /**
   * Resolve the `DepthNormals` color attachment format for the current hardware capabilities.
   */
  static resolveNormalRoughnessFormat(rhi: IHardwareRenderer): TextureFormat {
    return rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)
      ? TextureFormat.R16G16B16A16_SFloat
      : TextureFormat.R8G8B8A8_UNorm;
  }

  /**
   * Sync `CAMERA_DEPTH_NORMALS_PACKED_OCT8` on `camera.shaderData` from hardware capability
   * and return the resolved `DepthNormals` color format.
   */
  static syncNormalPackingMacro(camera: Camera): TextureFormat {
    const format = DepthPrepass.resolveNormalRoughnessFormat(camera.engine._hardwareRenderer);
    const packNormals = format === TextureFormat.R8G8B8A8_UNorm;
    const cameraShaderData = camera.shaderData;
    const packedNormalMacro = DepthPrepass._packedNormalMacro;
    if (cameraShaderData._macroCollection.isEnable(packedNormalMacro) !== packNormals) {
      if (packNormals) {
        cameraShaderData.enableMacro(packedNormalMacro);
      } else {
        cameraShaderData.disableMacro(packedNormalMacro);
      }
      // Refresh `camera._globalShaderMacro` before culling so prepass, SSR, and Forward/PostProcess share the same macro state.
      ShaderMacroCollection.unionCollection(
        camera.scene!.shaderData._macroCollection,
        cameraShaderData._macroCollection,
        camera._globalShaderMacro
      );
    }
    return format;
  }

  /**
   * Bind safe fallback textures for `camera_DepthTexture` and `camera_DepthNormalsTexture` when not already bound.
   */
  static clearCameraBindings(camera: Camera): void {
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

  onConfig(camera: Camera, normalRoughnessFormat: TextureFormat | null): void {
    const { width, height } = camera.pixelViewport;
    this.renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      this.engine,
      this.renderTarget,
      width,
      height,
      normalRoughnessFormat,
      TextureFormat.Depth24,
      true,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );
  }

  override onRender(context: RenderContext, cullingResults: CullingResults): void {
    const { engine, renderTarget } = this;
    const camera = context.camera;
    const cameraShaderData = camera.shaderData;
    const normalTexture = renderTarget!.getColorTexture(0);
    const hasNormals = normalTexture !== null;

    // Reset to fallback textures before binding the FBO to prevent WebGL feedback loops
    // when custom prepass shaders declare camera depth or normal samplers.
    DepthPrepass.clearCameraBindings(camera);

    context.setRenderTarget(renderTarget, PipelineUtils.defaultViewport, 0);
    engine._hardwareRenderer.clearRenderTarget(
      engine,
      hasNormals ? CameraClearFlags.ColorDepth : CameraClearFlags.Depth,
      hasNormals ? DepthPrepass._clearColor : null
    );
    engine._renderCount++;

    if (hasNormals) {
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
      cameraShaderData.setTexture(Camera._cameraDepthNormalsTextureProperty, normalTexture);
    } else {
      cullingResults.opaqueQueue.render(context, PipelineStage.DepthOnly);
      cullingResults.alphaTestQueue.render(context, PipelineStage.DepthOnly);
    }

    cameraShaderData.setTexture(Camera._cameraDepthTextureProperty, renderTarget!.depthTexture);
  }

  release(camera?: Camera): void {
    if (camera) {
      DepthPrepass.clearCameraBindings(camera);
    }
    const renderTarget = this.renderTarget;
    if (renderTarget) {
      this.engine._renderTargetPool.freeRenderTarget(renderTarget);
      this.renderTarget = null;
    }
  }
}
