import { DataObject } from "../../base/DataObject";
import { ShaderData, ShaderProperty } from "..";
import { RenderStateElementMap } from "../../BasicResources";
import { Engine } from "../../Engine";
import type { IHardwareRenderer } from "../../renderingHardwareInterface";
import { ColorWriteMask } from "../enums/ColorWriteMask";
import { RenderQueueType } from "../enums/RenderQueueType";
import { RenderStateElementKey } from "../enums/RenderStateElementKey";
import { BlendState } from "./BlendState";
import { DepthState } from "./DepthState";
import { RasterState } from "./RasterState";
import { StencilState } from "./StencilState";

/**
 * Render state.
 */
export class RenderState extends DataObject {
  /** Blend state. */
  readonly blendState: BlendState = new BlendState();
  /** Depth state. */
  readonly depthState: DepthState = new DepthState();
  /** Stencil state. */
  readonly stencilState: StencilState = new StencilState();
  /** Raster state. */
  readonly rasterState: RasterState = new RasterState();

  /** Render queue type. */
  renderQueueType: RenderQueueType = RenderQueueType.Opaque;

  /**
   * @internal
   */
  _applyStates(
    engine: Engine,
    frontFaceInvert: boolean,
    renderStateDataMap: Record<number, ShaderProperty>,
    shaderData: ShaderData,
    customRenderStates?: RenderStateElementMap | null,
    renderElementData?: ShaderData
  ): void {
    this.blendState._applyShaderDataValue(renderStateDataMap, shaderData, renderElementData);
    this.depthState._applyShaderDataValue(renderStateDataMap, shaderData);
    this.stencilState._applyShaderDataValue(renderStateDataMap, shaderData);
    this.rasterState._applyShaderDataValue(renderStateDataMap, shaderData);

    const hardwareRenderer = engine._hardwareRenderer;
    const lastRenderState = engine._lastRenderState;
    const context = engine._renderContext;
    this.blendState._apply(hardwareRenderer, lastRenderState, customRenderStates);
    this.depthState._apply(hardwareRenderer, lastRenderState, customRenderStates);
    this.stencilState._apply(hardwareRenderer, lastRenderState, customRenderStates);
    this.rasterState._apply(
      hardwareRenderer,
      lastRenderState,
      context.flipProjection ? !frontFaceInvert : frontFaceInvert,
      customRenderStates
    );
  }

  /**
   * @internal
   */
  _getRenderQueueByShaderData(
    renderStateDataMap: Record<number, ShaderProperty>,
    shaderData: ShaderData
  ): RenderQueueType {
    const renderQueueTypeProp = renderStateDataMap[RenderStateElementKey.RenderQueueType];
    if (renderQueueTypeProp !== undefined) {
      const renderQueueType = shaderData.getFloat(renderQueueTypeProp);
      if (renderQueueType !== undefined) return renderQueueType;
    }
    return this.renderQueueType;
  }

  /**
   * Disable depth, cull, blend, alpha-to-coverage, and stencil tests and enable full color writes
   * for offscreen compute/blit passes, keeping this cached state synchronized with hardware.
   * @internal
   */
  _applyOffscreenDefaults(hardwareRenderer: IHardwareRenderer): void {
    const gl = hardwareRenderer.gl;
    const { depthState, rasterState, blendState, stencilState } = this;
    const targetBlend = blendState.targetBlendState;
    if (depthState.enabled) {
      gl.disable(gl.DEPTH_TEST);
      depthState.enabled = false;
    }
    if (rasterState._cullFaceEnable) {
      gl.disable(gl.CULL_FACE);
      rasterState._cullFaceEnable = false;
    }
    if (targetBlend.enabled) {
      gl.disable(gl.BLEND);
      targetBlend.enabled = false;
    }
    if (blendState.alphaToCoverage) {
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      blendState.alphaToCoverage = false;
    }
    if (targetBlend.colorWriteMask !== ColorWriteMask.All) {
      gl.colorMask(true, true, true, true);
      targetBlend.colorWriteMask = ColorWriteMask.All;
    }
    if (stencilState.enabled) {
      gl.disable(gl.STENCIL_TEST);
      stencilState.enabled = false;
    }
  }
}
