import { Color } from "@galacean/engine-math";
import { RenderStateElementMap } from "../BasicResources";
import { Camera } from "../Camera";
import { PipelinePass } from "../RenderPipeline/PipelinePass";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { IHardwareRenderer } from "../renderingHardwareInterface";
import { ShaderMacro } from "../shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { ColorWriteMask } from "../shader/enums/ColorWriteMask";
import { RenderStateElementKey } from "../shader/enums/RenderStateElementKey";
import { TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { RenderTarget } from "../texture/RenderTarget";
import { CullingResults } from "./CullingResults";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelineStage } from "./enums/PipelineStage";

/**
 * @internal
 * Shared prepass producing `DepthOnly` or `DepthNormals` attachments.
 */
export class DepthPrepass extends PipelinePass {
  /** @internal */
  static readonly _packedNormalMacro = ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8");
  private static readonly _clearColorDepth = new Color(0, 0, 0, 0);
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
   * Resolve the active `DepthNormals` format and keep `CAMERA_DEPTH_NORMALS_PACKED_OCT8` synced on `camera.shaderData`.
   */
  static syncNormalPackingMacro(camera: Camera, needDepthNormals: boolean): TextureFormat | null {
    const format = needDepthNormals ? DepthPrepass.resolveNormalRoughnessFormat(camera.engine._hardwareRenderer) : null;
    const packNormals = format === TextureFormat.R8G8B8A8_UNorm;
    const cameraShaderData = camera.shaderData;
    const packedNormalMacro = DepthPrepass._packedNormalMacro;
    if (cameraShaderData._macroCollection.isEnable(packedNormalMacro) !== packNormals) {
      if (packNormals) {
        cameraShaderData.enableMacro(packedNormalMacro);
      } else {
        cameraShaderData.disableMacro(packedNormalMacro);
      }
      // Re-union camera global macros before culling/prepass so DepthNormals, SSR, and Forward/PostProcess
      // consumers all observe the same single-source packing macro on `camera.shaderData`.
      ShaderMacroCollection.unionCollection(
        camera.scene!.shaderData._macroCollection,
        cameraShaderData._macroCollection,
        camera._globalShaderMacro
      );
    }
    return format;
  }

  renderTarget: RenderTarget | null = null;
  private _normalRoughnessFormat: TextureFormat | null = null;

  onConfig(camera: Camera, normalRoughnessFormat: TextureFormat | null = null): void {
    const { width, height } = camera.pixelViewport;
    this._normalRoughnessFormat = normalRoughnessFormat;

    const renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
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

    this.renderTarget = renderTarget;
  }

  override onRender(context: RenderContext, cullingResults: CullingResults): void {
    const { engine, renderTarget, _normalRoughnessFormat: normalFormat } = this;
    const camera = context.camera;
    const hasNormals = normalFormat !== null;

    context.setRenderTarget(renderTarget, PipelineUtils.defaultViewport, 0);
    engine._hardwareRenderer.clearRenderTarget(
      engine,
      hasNormals ? CameraClearFlags.ColorDepth : CameraClearFlags.Depth,
      hasNormals ? DepthPrepass._clearColorDepth : null
    );
    engine._renderCount++;

    if (hasNormals) {
      // Stage 1: draw DepthOnly-only shaders with color writes disabled so hardware depth is populated
      // while the DepthNormals color attachment keeps its cleared (0, 0, 0, 0) sentinel.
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
    } else {
      cullingResults.opaqueQueue.render(context, PipelineStage.DepthOnly);
      cullingResults.alphaTestQueue.render(context, PipelineStage.DepthOnly);
    }

    camera.shaderData.setTexture(
      Camera._cameraDepthNormalsTextureProperty,
      hasNormals ? renderTarget!.getColorTexture(0) : engine._basicResources.transparentBlackTexture2D
    );
    camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, renderTarget!.depthTexture);
  }

  release(): void {
    this._normalRoughnessFormat = null;
    const renderTarget = this.renderTarget;
    if (renderTarget) {
      this.engine._renderTargetPool.freeRenderTarget(renderTarget);
      this.renderTarget = null;
    }
  }
}
