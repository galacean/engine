import { Vector3, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { Engine } from "../../Engine";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { Material } from "../../material/Material";
import { type ShaderData, ShaderMacro, ShaderProperty } from "../../shader";
import { type RenderTarget, type Texture2D, TextureFilterMode, TextureWrapMode } from "../../texture";
import type { SSRHistoryState } from "./SSRHistoryState";
import type { SSRResourceManager } from "./SSRResourceManager";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import { SSRRuntimeState, SSRShaderPass } from "./SSRConfig";

/**
 * Executes Hi-Z / linear ray tracing, temporal resolve, optional full-resolution bilateral upsample,
 * and forward camera texture binding with zero per-frame allocations.
 * @internal
 */
export class SSRTraceExecutor {
  // Camera shader properties (Forward sampling)
  private static readonly _cameraSSRTextureProp = ShaderProperty.getByName("camera_SSRTexture");

  // Material shader properties (internal Trace / Temporal / Upsample passes)
  private static readonly _matInvProjMatProp = ShaderProperty.getByName("material_SSRInvProjMat");
  private static readonly _matPrevVPMatProp = ShaderProperty.getByName("material_SSRPrevVPMat");
  private static readonly _matPrevInvProjMatProp = ShaderProperty.getByName("material_SSRPrevInvProjMat");
  private static readonly _matPrevInvViewMatProp = ShaderProperty.getByName("material_SSRPrevInvViewMat");
  private static readonly _matPrevViewZRowProp = ShaderProperty.getByName("material_SSRPrevViewZRow");
  private static readonly _matHiZTextureProp = ShaderProperty.getByName("material_SSRHiZTexture");
  private static readonly _matPrevColorPyramidProp = ShaderProperty.getByName("material_SSRPrevColorPyramidTexture");
  private static readonly _matPrevTraceDepthProp = ShaderProperty.getByName("material_SSRPrevTraceDepthTexture");
  private static readonly _matTraceRawProp = ShaderProperty.getByName("material_SSRTraceRawTexture");
  private static readonly _matPrevSSRProp = ShaderProperty.getByName("material_SSRPrevSSRTexture");
  private static readonly _matPrevRecvDepthProp = ShaderProperty.getByName("material_SSRPrevReceiverDepthTexture");
  private static readonly _matHitDistProp = ShaderProperty.getByName("material_SSRHitDistTexture");
  private static readonly _matPrevNormalRoughnessProp = ShaderProperty.getByName(
    "material_SSRPrevNormalRoughnessTexture"
  );
  private static readonly _matTraceTexelSizeProp = ShaderProperty.getByName("material_SSRTraceTexelSize");
  private static readonly _matColorPyramidInfoProp = ShaderProperty.getByName("material_SSRColorPyramidInfo");
  private static readonly _matTraceSettingsProp = ShaderProperty.getByName("material_SSRTraceSettings");
  private static readonly _matIntensityProp = ShaderProperty.getByName("material_SSRIntensity");
  private static readonly _matMaxStepsProp = ShaderProperty.getByName("material_SSRMaxSteps");
  private static readonly _matHiZMaxMipProp = ShaderProperty.getByName("material_SSRHiZMaxMip");
  private static readonly _matTemporalBlendProp = ShaderProperty.getByName("material_SSRTemporalBlend");

  // Pass macros
  private static readonly _packedDepthMacro = ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8");
  private static readonly _outputHitDistMacro = ShaderMacro.getByName("SSR_OUTPUT_HIT_DIST");
  private static readonly _highVirtualReprojMacro = ShaderMacro.getByName("SSR_HIGH_VIRTUAL_REPROJECTION");
  private static readonly _linearTraceMacro = ShaderMacro.getByName("SSR_LINEAR_TRACE");
  private static readonly _temporal5TapMacro = ShaderMacro.getByName("SSR_TEMPORAL_5TAP_CLAMP");

  private static readonly _traceCleanupTextures: readonly ShaderProperty[] = [
    SSRTraceExecutor._matPrevColorPyramidProp,
    SSRTraceExecutor._matPrevTraceDepthProp,
    SSRTraceExecutor._matHiZTextureProp
  ];
  private static readonly _temporalCleanupTextures: readonly ShaderProperty[] = [
    SSRTraceExecutor._matTraceRawProp,
    SSRTraceExecutor._matPrevSSRProp,
    SSRTraceExecutor._matPrevRecvDepthProp,
    SSRTraceExecutor._matHitDistProp,
    SSRTraceExecutor._matPrevNormalRoughnessProp
  ];

  // Pre-allocated scratch uniform vectors
  private readonly _traceTexelSize = new Vector4();
  private readonly _colorPyramidInfo = new Vector3();
  private readonly _traceSettings = new Vector4();

  private readonly _engine: Engine;
  private readonly _material: Material;
  private readonly _history: SSRHistoryState;
  private readonly _resources: SSRResourceManager;

  private _upsampleRT: RenderTarget | null = null;

  constructor(engine: Engine, material: Material, history: SSRHistoryState, resources: SSRResourceManager) {
    this._engine = engine;
    this._material = material;
    this._history = history;
    this._resources = resources;
  }

  /**
   * Execute ray tracing, optional temporal resolve, previous normal capture,
   * optional full-resolution bilateral upsample, and forward binding.
   */
  executeFrame(
    context: RenderContext,
    state: SSRRuntimeState,
    fullDepthTex: Texture2D,
    fullNormalRoughnessTex: Texture2D,
    caps: SSRCapabilities,
    frame: SSRFrameConfig
  ): void {
    const history = this._history;
    const resources = this._resources;
    const {
      useHighVirtual,
      preset: { useTemporal, useBilateral }
    } = frame;
    const currHiZIdx = history.hiZPingPongIndex;
    const prevHiZIdx: 0 | 1 = currHiZIdx === 0 ? 1 : 0;
    const currHiZTex = resources.hiZTex[currHiZIdx]!;
    const prevHiZTex = history.hasHiZHistory ? resources.hiZTex[prevHiZIdx]! : currHiZTex;
    const currIdx = useTemporal ? history.temporalPingPongIndex : 0;
    const prevIdx: 0 | 1 = currIdx === 0 ? 1 : 0;

    this._executeTracePass(frame, currHiZTex, prevHiZTex, fullNormalRoughnessTex);

    const traceRawTex = resources.traceRawTex!;
    const finalSSRTex = useTemporal
      ? this._executeTemporalResolve(state, frame, traceRawTex, prevHiZTex, currIdx, prevIdx)
      : traceRawTex;

    // Clear encoding macros before CopyTexture / onPostTransparent color pyramid blits
    // so shared passes do not multiply unused shader variants.
    this.clearMaterialEncodingMacros();

    if (useHighVirtual) {
      // Snapshot current normal-roughness into trace-resolution history for next frame's virtual reprojection.
      Blitter.blitTexture(
        this._engine,
        fullNormalRoughnessTex,
        resources.prevNormalRoughnessRT!,
        0,
        PipelineUtils.defaultViewport,
        this._material,
        SSRShaderPass.CopyTexture,
        undefined,
        0
      );
    }

    let outputSSRTex = finalSSRTex;
    const fullW = fullDepthTex.width;
    const fullH = fullDepthTex.height;
    if (useBilateral && (frame.traceWidth !== fullW || frame.traceHeight !== fullH)) {
      outputSSRTex = this._executeBilateralUpsample(finalSSRTex, fullW, fullH, caps);
    }

    context.camera.shaderData.setTexture(SSRTraceExecutor._cameraSSRTextureProp, outputSSRTex);
  }

  /**
   * Release per-frame pooled resources leased during `executeFrame`.
   */
  releaseFrameResources(): void {
    const upsampleRT = this._upsampleRT;
    if (upsampleRT) {
      this._engine._renderTargetPool.freeRenderTarget(upsampleRT);
      this._upsampleRT = null;
    }
  }

  /**
   * Synchronize depth encoding macro for Hi-Z pyramid passes.
   */
  syncDepthEncodingMacro(caps: SSRCapabilities): void {
    SSRTraceExecutor._setMacro(this._material.shaderData, SSRTraceExecutor._packedDepthMacro, caps.usesPackedDepthRG8);
  }

  /**
   * Disable encoding macros on the shared SSR material so copy and color-pyramid passes share one minimal variant.
   */
  clearMaterialEncodingMacros(): void {
    this._material.shaderData.disableMacro(SSRTraceExecutor._packedDepthMacro);
  }

  private _executeTracePass(
    frame: SSRFrameConfig,
    currHiZTex: Texture2D,
    prevHiZTex: Texture2D,
    fullNormalRoughnessTex: Texture2D
  ): void {
    const engine = this._engine;
    const history = this._history;
    const resources = this._resources;
    const material = this._material;
    const materialData = material.shaderData;
    const {
      settings,
      preset: { maxSteps: traceSteps, useLinearTrace },
      invProjMat,
      traceWidth: traceW,
      traceHeight: traceH,
      colorHeight: colorH,
      maxHiZMip,
      useHighVirtual
    } = frame;

    this._traceTexelSize.set(1 / traceW, 1 / traceH, traceW, traceH);
    this._colorPyramidInfo.set(history.maxColorMip, colorH, engine.time.frameCount & 63);
    this._traceSettings.set(settings.maxDistance, settings.thickness, settings.maxRoughness, settings.edgeFade);

    materialData.setMatrix(SSRTraceExecutor._matInvProjMatProp, invProjMat);
    materialData.setMatrix(SSRTraceExecutor._matPrevVPMatProp, history.prevVPMat);
    if (useHighVirtual) {
      materialData.setMatrix(SSRTraceExecutor._matPrevInvProjMatProp, history.prevInvProjMat);
      materialData.setMatrix(SSRTraceExecutor._matPrevInvViewMatProp, history.prevInvViewMat);
    }
    materialData.setVector4(SSRTraceExecutor._matPrevViewZRowProp, history.prevViewZRow);

    materialData.setTexture(SSRTraceExecutor._matHiZTextureProp, currHiZTex);
    materialData.setTexture(SSRTraceExecutor._matPrevColorPyramidProp, resources.prevColorPyramidTex!);
    materialData.setTexture(SSRTraceExecutor._matPrevTraceDepthProp, prevHiZTex);
    materialData.setVector4(SSRTraceExecutor._matTraceTexelSizeProp, this._traceTexelSize);
    materialData.setVector3(SSRTraceExecutor._matColorPyramidInfoProp, this._colorPyramidInfo);
    materialData.setVector4(SSRTraceExecutor._matTraceSettingsProp, this._traceSettings);
    materialData.setFloat(SSRTraceExecutor._matIntensityProp, settings.intensity);
    materialData.setFloat(SSRTraceExecutor._matMaxStepsProp, traceSteps);
    if (!useLinearTrace) {
      materialData.setFloat(SSRTraceExecutor._matHiZMaxMipProp, maxHiZMip);
    }
    SSRTraceExecutor._setMacro(materialData, SSRTraceExecutor._outputHitDistMacro, useHighVirtual);
    SSRTraceExecutor._setMacro(materialData, SSRTraceExecutor._linearTraceMacro, useLinearTrace);

    Blitter.blitTexture(
      engine,
      fullNormalRoughnessTex,
      resources.traceOutRT!,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.HiZTrace
    );
    materialData.disableMacro(SSRTraceExecutor._outputHitDistMacro);
    materialData.disableMacro(SSRTraceExecutor._linearTraceMacro);
    SSRTraceExecutor._clearTextures(materialData, SSRTraceExecutor._traceCleanupTextures);
  }

  private _executeTemporalResolve(
    state: SSRRuntimeState,
    frame: SSRFrameConfig,
    traceRawTex: Texture2D,
    prevHiZTex: Texture2D,
    currIdx: 0 | 1,
    prevIdx: 0 | 1
  ): Texture2D {
    const engine = this._engine;
    const resources = this._resources;
    const material = this._material;
    const materialData = material.shaderData;
    const dstSSRRT = resources.ssrPingPongRT[currIdx]!;
    const dstSSRTex = resources.ssrPingPongTex[currIdx]!;
    const { settings, useHighVirtual } = frame;

    if (state === SSRRuntimeState.FirstTrace) {
      this.clearMaterialEncodingMacros();
      Blitter.blitTexture(
        engine,
        traceRawTex,
        dstSSRRT,
        0,
        PipelineUtils.defaultViewport,
        material,
        SSRShaderPass.CopyTexture,
        undefined,
        0
      );
      this._history.hasTemporalHistory = true;
      return dstSSRTex;
    }

    SSRTraceExecutor._setMacro(materialData, SSRTraceExecutor._highVirtualReprojMacro, useHighVirtual);
    SSRTraceExecutor._setMacro(materialData, SSRTraceExecutor._temporal5TapMacro, !useHighVirtual);
    materialData.setTexture(SSRTraceExecutor._matTraceRawProp, traceRawTex);
    materialData.setTexture(SSRTraceExecutor._matPrevSSRProp, resources.ssrPingPongTex[prevIdx]!);
    materialData.setTexture(SSRTraceExecutor._matPrevRecvDepthProp, prevHiZTex);
    materialData.setFloat(SSRTraceExecutor._matTemporalBlendProp, settings.temporalBlend);
    if (useHighVirtual) {
      materialData.setTexture(SSRTraceExecutor._matHitDistProp, resources.hitDistTex!);
      materialData.setTexture(SSRTraceExecutor._matPrevNormalRoughnessProp, resources.prevNormalRoughnessTex!);
    }

    Blitter.blitTexture(
      engine,
      traceRawTex,
      dstSSRRT,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.TemporalResolve
    );
    SSRTraceExecutor._clearTextures(materialData, SSRTraceExecutor._temporalCleanupTextures);
    materialData.disableMacro(SSRTraceExecutor._highVirtualReprojMacro);
    materialData.disableMacro(SSRTraceExecutor._temporal5TapMacro);

    return dstSSRTex;
  }

  private _executeBilateralUpsample(
    srcSSRTex: Texture2D,
    fullW: number,
    fullH: number,
    caps: SSRCapabilities
  ): Texture2D {
    this.releaseFrameResources();
    const engine = this._engine;
    const upsampleRT = engine._renderTargetPool.allocateRenderTarget(
      fullW,
      fullH,
      caps.ssrColorFormat,
      null,
      false,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
    upsampleRT.autoGenerateMipmaps = false;
    this._upsampleRT = upsampleRT;

    Blitter.blitTexture(
      engine,
      srcSSRTex,
      upsampleRT,
      0,
      PipelineUtils.defaultViewport,
      this._material,
      SSRShaderPass.BilateralUpsample
    );
    return upsampleRT.getColorTexture(0) as Texture2D;
  }

  private static _setMacro(shaderData: ShaderData, macro: ShaderMacro, enabled: boolean): void {
    if (enabled) {
      shaderData.enableMacro(macro);
    } else {
      shaderData.disableMacro(macro);
    }
  }

  private static _clearTextures(shaderData: ShaderData, properties: readonly ShaderProperty[]): void {
    for (let i = 0; i < properties.length; i++) {
      shaderData.setTexture(properties[i], null);
    }
  }

  /**
   * Bind the fallback SSR texture on `camera.shaderData` so `SCENE_ENABLE_SSR` samples `(0,0,0,0)` cleanly.
   */
  static clearCameraBindings(camera: Camera | null, fallbackTex: Texture2D): void {
    if (camera) {
      camera.shaderData.setTexture(SSRTraceExecutor._cameraSSRTextureProp, fallbackTex);
    }
  }
}
