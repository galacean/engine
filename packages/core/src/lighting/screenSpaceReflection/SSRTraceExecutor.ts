import { Vector3, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { Engine } from "../../Engine";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { Material } from "../../material/Material";
import { ShaderMacro, ShaderProperty } from "../../shader";
import { type RenderTarget, type Texture2D, TextureFilterMode, TextureWrapMode } from "../../texture";
import type { SSRHistoryState } from "./SSRHistoryState";
import type { SSRResourceManager } from "./SSRResourceManager";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import { SSR_PACKED_DEPTH_MACRO, SSRRuntimeState, SSRShaderPass } from "./SSRConfig";

/**
 * Executes Hi-Z / linear ray tracing, temporal resolve, optional full-resolution bilateral upsample,
 * and forward camera texture binding with zero per-frame allocations.
 * @internal
 */
export class SSRTraceExecutor {
  private static readonly _cameraSSRTextureProp = ShaderProperty.getByName("camera_SSRTexture");

  private static readonly _matInvProjMatProp = ShaderProperty.getByName("material_SSRInvProjMat");
  private static readonly _matPrevVPMatProp = ShaderProperty.getByName("material_SSRPrevVPMat");
  private static readonly _matPrevInvProjMatProp = ShaderProperty.getByName("material_SSRPrevInvProjMat");
  private static readonly _matPrevInvViewMatProp = ShaderProperty.getByName("material_SSRPrevInvViewMat");
  private static readonly _matPrevViewZRowProp = ShaderProperty.getByName("material_SSRPrevViewZRow");
  private static readonly _matHiZTextureProp = ShaderProperty.getByName("material_SSRHiZTexture");
  private static readonly _matPrevHiZTextureProp = ShaderProperty.getByName("material_SSRPrevHiZTexture");
  private static readonly _matPrevColorPyramidProp = ShaderProperty.getByName("material_SSRPrevColorPyramidTexture");
  private static readonly _matPrevSSRProp = ShaderProperty.getByName("material_SSRPrevSSRTexture");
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

  private static readonly _outputHitDistMacro = ShaderMacro.getByName("SSR_OUTPUT_HIT_DIST");
  private static readonly _highVirtualReprojMacro = ShaderMacro.getByName("SSR_HIGH_VIRTUAL_REPROJECTION");
  private static readonly _linearTraceMacro = ShaderMacro.getByName("SSR_LINEAR_TRACE");
  private static readonly _temporal5TapMacro = ShaderMacro.getByName("SSR_TEMPORAL_5TAP_CLAMP");

  private static readonly _materialTextures: readonly ShaderProperty[] = [
    SSRTraceExecutor._matPrevColorPyramidProp,
    SSRTraceExecutor._matPrevHiZTextureProp,
    SSRTraceExecutor._matHiZTextureProp,
    SSRTraceExecutor._matPrevSSRProp,
    SSRTraceExecutor._matHitDistProp,
    SSRTraceExecutor._matPrevNormalRoughnessProp
  ];

  private readonly _engine: Engine;
  private readonly _material: Material;
  private readonly _history: SSRHistoryState;
  private readonly _resources: SSRResourceManager;

  private readonly _traceTexelSize = new Vector4();
  private readonly _colorPyramidInfo = new Vector3();
  private readonly _traceSettings = new Vector4();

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
    fullNormalRoughnessTex: Texture2D,
    caps: SSRCapabilities,
    frame: SSRFrameConfig
  ): void {
    const history = this._history;
    const resources = this._resources;
    const materialData = this._material.shaderData;
    const {
      preset: { useTemporal, useBilateral, useHighVirtual }
    } = frame;
    const currHiZIdx = history.hiZPingPongIndex;
    const prevHiZIdx: 0 | 1 = currHiZIdx === 0 ? 1 : 0;
    const currHiZTex = resources.hiZRT[currHiZIdx]!.getColorTexture(0) as Texture2D;
    const prevHiZTex = resources.hiZRT[prevHiZIdx]!.getColorTexture(0) as Texture2D;
    const currIdx = useTemporal ? history.temporalPingPongIndex : 0;
    const prevIdx: 0 | 1 = currIdx === 0 ? 1 : 0;
    const packedDepth = caps.usesPackedDepthRG8;
    const runTemporalResolve = useTemporal && state !== SSRRuntimeState.FirstTrace;
    if (packedDepth) {
      materialData.enableMacro(SSR_PACKED_DEPTH_MACRO);
    }
    this._executeTracePass(frame, currHiZTex, prevHiZTex, fullNormalRoughnessTex);
    const traceRawTex = resources.traceOutRT!.getColorTexture(0) as Texture2D;
    let finalSSRTex = runTemporalResolve
      ? this._executeTemporalResolve(frame, traceRawTex, currIdx, prevIdx)
      : traceRawTex;
    if (packedDepth) {
      materialData.disableMacro(SSR_PACKED_DEPTH_MACRO);
    }

    if (useTemporal && state === SSRRuntimeState.FirstTrace) {
      const dstSSRRT = resources.ssrPingPongRT[currIdx]!;
      Blitter.blitTexture(
        this._engine,
        traceRawTex,
        dstSSRRT,
        0,
        PipelineUtils.defaultViewport,
        this._material,
        SSRShaderPass.CopyTexture,
        undefined,
        0
      );
      history.hasTemporalHistory = true;
      finalSSRTex = dstSSRRT.getColorTexture(0) as Texture2D;
    }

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
    const fullW = fullNormalRoughnessTex.width;
    const fullH = fullNormalRoughnessTex.height;
    if (useBilateral && (frame.traceWidth !== fullW || frame.traceHeight !== fullH)) {
      outputSSRTex = this._executeBilateralUpsample(finalSSRTex, fullW, fullH);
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
   * Clear persistent texture bindings on the shared SSR material before resources are rebuilt or destroyed.
   */
  clearMaterialBindings(): void {
    const materialData = this._material.shaderData;
    const props = SSRTraceExecutor._materialTextures;
    for (let i = 0; i < props.length; i++) {
      materialData.setTexture(props[i], null);
    }
  }

  /**
   * Bind the fallback SSR texture on `camera.shaderData` so `CAMERA_ENABLE_SSR` samples `(0,0,0,0)` cleanly.
   */
  static clearCameraBindings(camera: Camera, fallbackTex: Texture2D): void {
    camera.shaderData.setTexture(SSRTraceExecutor._cameraSSRTextureProp, fallbackTex);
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
      preset: { maxSteps: traceSteps, useLinearTrace, useHighVirtual },
      invProjMat,
      traceWidth: traceW,
      traceHeight: traceH,
      colorHeight: colorH,
      maxHiZMip,
      maxColorMip
    } = frame;

    this._traceTexelSize.set(1 / traceW, 1 / traceH, traceW, traceH);
    this._colorPyramidInfo.set(maxColorMip, colorH, engine.time.frameCount & 63);
    this._traceSettings.set(settings.maxDistance, settings.thickness, settings.maxRoughness, settings.edgeFade);

    materialData.setMatrix(SSRTraceExecutor._matInvProjMatProp, invProjMat);
    materialData.setMatrix(SSRTraceExecutor._matPrevVPMatProp, history.prevVPMat);
    materialData.setVector4(SSRTraceExecutor._matPrevViewZRowProp, history.prevViewZRow);

    materialData.setTexture(SSRTraceExecutor._matHiZTextureProp, currHiZTex);
    materialData.setTexture(SSRTraceExecutor._matPrevHiZTextureProp, prevHiZTex);
    materialData.setTexture(
      SSRTraceExecutor._matPrevColorPyramidProp,
      resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D
    );
    materialData.setVector4(SSRTraceExecutor._matTraceTexelSizeProp, this._traceTexelSize);
    materialData.setVector3(SSRTraceExecutor._matColorPyramidInfoProp, this._colorPyramidInfo);
    materialData.setVector4(SSRTraceExecutor._matTraceSettingsProp, this._traceSettings);
    materialData.setFloat(SSRTraceExecutor._matIntensityProp, settings.intensity);
    materialData.setFloat(SSRTraceExecutor._matMaxStepsProp, traceSteps);
    if (!useLinearTrace) {
      materialData.setFloat(SSRTraceExecutor._matHiZMaxMipProp, maxHiZMip);
    }
    if (useHighVirtual) {
      materialData.enableMacro(SSRTraceExecutor._outputHitDistMacro);
    }
    if (useLinearTrace) {
      materialData.enableMacro(SSRTraceExecutor._linearTraceMacro);
    }

    Blitter.blitTexture(
      engine,
      fullNormalRoughnessTex,
      resources.traceOutRT!,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.HiZTrace
    );
    if (useHighVirtual) {
      materialData.disableMacro(SSRTraceExecutor._outputHitDistMacro);
    }
    if (useLinearTrace) {
      materialData.disableMacro(SSRTraceExecutor._linearTraceMacro);
    }
  }

  private _executeTemporalResolve(
    frame: SSRFrameConfig,
    traceRawTex: Texture2D,
    currIdx: 0 | 1,
    prevIdx: 0 | 1
  ): Texture2D {
    const engine = this._engine;
    const history = this._history;
    const resources = this._resources;
    const material = this._material;
    const materialData = material.shaderData;
    const dstSSRRT = resources.ssrPingPongRT[currIdx]!;
    const dstSSRTex = dstSSRRT.getColorTexture(0) as Texture2D;
    const { useHighVirtual } = frame.preset;
    const reprojMacro = useHighVirtual ? SSRTraceExecutor._highVirtualReprojMacro : SSRTraceExecutor._temporal5TapMacro;

    materialData.enableMacro(reprojMacro);
    materialData.setTexture(
      SSRTraceExecutor._matPrevSSRProp,
      resources.ssrPingPongRT[prevIdx]!.getColorTexture(0) as Texture2D
    );
    if (useHighVirtual) {
      materialData.setMatrix(SSRTraceExecutor._matPrevInvProjMatProp, history.prevInvProjMat);
      materialData.setMatrix(SSRTraceExecutor._matPrevInvViewMatProp, history.prevInvViewMat);
      materialData.setTexture(SSRTraceExecutor._matHitDistProp, resources.traceOutRT!.getColorTexture(1) as Texture2D);
      materialData.setTexture(
        SSRTraceExecutor._matPrevNormalRoughnessProp,
        resources.prevNormalRoughnessRT!.getColorTexture(0) as Texture2D
      );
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
    materialData.disableMacro(reprojMacro);

    return dstSSRTex;
  }

  private _executeBilateralUpsample(srcSSRTex: Texture2D, fullW: number, fullH: number): Texture2D {
    const engine = this._engine;
    const upsampleRT = engine._renderTargetPool.allocateRenderTarget(
      fullW,
      fullH,
      srcSSRTex.format,
      null,
      false,
      false,
      srcSSRTex.isSRGBColorSpace,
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
}
