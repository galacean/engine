import { Matrix, Vector3, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { Engine } from "../../Engine";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { Material } from "../../material/Material";
import { ShaderProperty } from "../../shader";
import { type RenderTarget, type Texture2D, TextureFilterMode, TextureWrapMode } from "../../texture";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import { SSR_PACKED_DEPTH_MACRO, SSRShaderPass } from "./SSRConfig";
import type { SSRHistoryState } from "./SSRHistoryState";
import type { SSRResourceManager } from "./SSRResourceManager";

/**
 * Executes single-track linear screen-space ray tracing into a per-frame pooled output target
 * and manages forward `camera_SSRTexture` binding with zero per-frame allocations.
 * @internal
 */
export class SSRTraceExecutor {
  private static readonly _cameraSSRTextureProp = ShaderProperty.getByName("camera_SSRTexture");

  private static readonly _matInvProjMatProp = ShaderProperty.getByName("material_SSRInvProjMat");
  private static readonly _matPrevVPMatProp = ShaderProperty.getByName("material_SSRPrevVPMat");
  private static readonly _matPrevViewZRowProp = ShaderProperty.getByName("material_SSRPrevViewZRow");
  private static readonly _matPrevLinearDepthTextureProp = ShaderProperty.getByName(
    "material_SSRPrevLinearDepthTexture"
  );
  private static readonly _matPrevColorPyramidProp = ShaderProperty.getByName("material_SSRPrevColorPyramidTexture");
  private static readonly _matTraceSettingsProp = ShaderProperty.getByName("material_SSRTraceSettings");
  private static readonly _matTraceParamsProp = ShaderProperty.getByName("material_SSRTraceParams");

  private readonly _engine: Engine;
  private readonly _material: Material;
  private readonly _history: SSRHistoryState;
  private readonly _resources: SSRResourceManager;

  private readonly _invProjMat = new Matrix();
  private readonly _traceSettings = new Vector4();
  private readonly _traceParams = new Vector3();

  private _traceOutRT: RenderTarget | null = null;

  constructor(engine: Engine, material: Material, history: SSRHistoryState, resources: SSRResourceManager) {
    this._engine = engine;
    this._material = material;
    this._history = history;
    this._resources = resources;

    // Bind pre-allocated math containers once and mutate them in place per frame.
    const materialData = material.shaderData;
    materialData.setMatrix(SSRTraceExecutor._matInvProjMatProp, this._invProjMat);
    materialData.setMatrix(SSRTraceExecutor._matPrevVPMatProp, history.prevVPMat);
    materialData.setVector4(SSRTraceExecutor._matPrevViewZRowProp, history.prevViewZRow);
    materialData.setVector4(SSRTraceExecutor._matTraceSettingsProp, this._traceSettings);
    materialData.setVector3(SSRTraceExecutor._matTraceParamsProp, this._traceParams);
  }

  /**
   * Lease a per-frame pooled `traceOutRT`, execute Pass 1 (`Trace`), and bind `camera_SSRTexture`.
   */
  executeFrame(context: RenderContext, caps: SSRCapabilities, frame: SSRFrameConfig): void {
    const engine = this._engine;
    const history = this._history;
    const resources = this._resources;
    const material = this._material;
    const materialData = material.shaderData;
    const { settings, width, height, maxSteps, maxColorMip } = frame;

    this._invProjMat.copyFrom(context.camera._getInverseProjectionMatrix());
    if (context.flipProjection) {
      // (flipY * P)^-1 = P^-1 * flipY, which negates column 1 (indices 4..7) in column-major layout.
      const pe = this._invProjMat.elements;
      pe[4] = -pe[4];
      pe[5] = -pe[5];
      pe[6] = -pe[6];
      pe[7] = -pe[7];
    }

    const currDepthIdx = history.linearDepthPingPongIndex;
    const prevDepthIdx: 0 | 1 = currDepthIdx === 0 ? 1 : 0;
    const currLinearDepthTex = resources.linearDepthRT[currDepthIdx]!.getColorTexture(0) as Texture2D;
    const prevLinearDepthTex = resources.linearDepthRT[prevDepthIdx]!.getColorTexture(0) as Texture2D;

    const traceOutRT = engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      caps.ssrColorFormat,
      null,
      false,
      false,
      caps.ssrColorSRGB,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
    this._traceOutRT = traceOutRT;

    this._traceSettings.set(settings.maxDistance, settings.thickness, settings.maxRoughness, settings.edgeFade);
    this._traceParams.set(settings.intensity, maxSteps, maxColorMip);

    materialData.setTexture(SSRTraceExecutor._matPrevLinearDepthTextureProp, prevLinearDepthTex);
    materialData.setTexture(
      SSRTraceExecutor._matPrevColorPyramidProp,
      resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D
    );

    const packedDepth = caps.usesPackedDepthRG8;
    if (packedDepth) {
      materialData.enableMacro(SSR_PACKED_DEPTH_MACRO);
    }
    // Pass `currLinearDepthTex` as Blitter source so `renderer_BlitTexture` and `renderer_texelSize` provide trace-resolution linear depth.
    Blitter.blitTexture(
      engine,
      currLinearDepthTex,
      traceOutRT,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.Trace
    );
    if (packedDepth) {
      materialData.disableMacro(SSR_PACKED_DEPTH_MACRO);
    }

    context.camera.shaderData.setTexture(
      SSRTraceExecutor._cameraSSRTextureProp,
      traceOutRT.getColorTexture(0) as Texture2D
    );
  }

  /**
   * Return the per-frame pooled `traceOutRT` leased during `executeFrame` back to `RenderTargetPool`.
   */
  releaseFrameResources(): void {
    const traceOutRT = this._traceOutRT;
    if (traceOutRT) {
      this._engine._renderTargetPool.freeRenderTarget(traceOutRT);
      this._traceOutRT = null;
    }
  }

  /**
   * Clear persistent texture bindings on the shared SSR material before resources are rebuilt or destroyed.
   */
  clearMaterialBindings(): void {
    const materialData = this._material.shaderData;
    materialData.setTexture(SSRTraceExecutor._matPrevColorPyramidProp, null);
    materialData.setTexture(SSRTraceExecutor._matPrevLinearDepthTextureProp, null);
  }

  /**
   * Bind the fallback SSR texture (or `null` on destroy) on `camera.shaderData`.
   */
  static clearCameraBindings(camera: Camera, fallbackTex: Texture2D | null): void {
    const cameraShaderData = camera.shaderData;
    if (cameraShaderData.getTexture(SSRTraceExecutor._cameraSSRTextureProp) !== fallbackTex) {
      cameraShaderData.setTexture(SSRTraceExecutor._cameraSSRTextureProp, fallbackTex);
    }
  }
}
