import type { Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { Engine } from "../../Engine";
import { EngineEventType } from "../../EngineEventType";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import { Material } from "../../material/Material";
import type { Shader } from "../../shader";
import type { RenderTarget } from "../../texture";
import { Texture2D } from "../../texture";
import { SSRCapabilities, SSRConfig, SSRFrameConfig, SSRRuntimeState } from "./SSRConfig";
import { SSRHistoryState } from "./SSRHistoryState";
import { SSRPyramidBuilder } from "./SSRPyramidBuilder";
import { SSRResourceManager } from "./SSRResourceManager";
import { SSRTraceExecutor } from "./SSRTraceExecutor";

/**
 * @internal
 * Single-track 3-pass screen-space reflection pass consuming the shared `DepthNormalsRoughness` prepass.
 */
export class ScreenSpaceReflectionPass {
  private readonly _engine: Engine;
  private readonly _camera: Camera;
  private readonly _material: Material;
  private readonly _resources: SSRResourceManager;
  private readonly _pyramidBuilder: SSRPyramidBuilder;
  private readonly _traceExecutor: SSRTraceExecutor;

  private readonly _history = new SSRHistoryState();
  private readonly _caps = new SSRCapabilities();
  private readonly _frame = new SSRFrameConfig();
  private _state: SSRRuntimeState = SSRRuntimeState.Disabled;

  private readonly _onDeviceLost = (): void => {
    if (this._state !== SSRRuntimeState.Disabled) {
      this._deactivate(SSRRuntimeState.ContextLost);
    }
  };

  constructor(camera: Camera, shader: Shader) {
    const engine = camera.engine;
    this._engine = engine;
    this._camera = camera;

    const material = new Material(engine, shader);
    material._addReferCount(1);
    material.isGCIgnored = true;
    this._material = material;

    this._resources = new SSRResourceManager(engine, this._history, () => {
      this._traceExecutor.clearMaterialBindings();
    });
    this._pyramidBuilder = new SSRPyramidBuilder(engine, material, this._history, this._resources);
    this._traceExecutor = new SSRTraceExecutor(engine, material, this._history, this._resources);

    // Pre-bind fallback once so cameras with `CAMERA_ENABLE_SSR` sample `(0,0,0,0)` on warmup/skip frames.
    this._bindFallbackTexture();
    engine.on(EngineEventType.DeviceLost, this._onDeviceLost);
  }

  /**
   * Evaluate SSR eligibility, resolve per-frame config/resources, and advance the runtime state machine.
   * @param context - Current camera render context
   * @param isSubView - Whether this render targets a sub-view (cubemap face or non-zero mip level)
   * @param independentCanvasEnabled - Whether this frame renders into an internal color target rather than directly to `camera.renderTarget`
   * @param hasDepthNormalsRoughness - Whether the shared `DepthPrepass` is producing `RGBA16F` normals + PBR roughness this frame
   * @returns `true` if SSR is active this frame (`WarmupColor` or `Active`); `false` otherwise
   */
  onPrepare(
    context: RenderContext,
    isSubView: boolean,
    independentCanvasEnabled: boolean,
    hasDepthNormalsRoughness: boolean
  ): boolean {
    const camera = this._camera;
    if (!camera.enableScreenSpaceReflection) {
      this.onDisable();
      return false;
    }
    if (this._engine._isDeviceLost) {
      return false;
    }

    // Missing DepthNormalsRoughness prerequisite or zeroed parameters silently enter Skipped
    // while releasing persistent buffers, invalidating history, and keeping CAMERA_ENABLE_SSR stable.
    const settings = camera.scene!.screenSpaceReflection;
    if (!hasDepthNormalsRoughness || !settings._isValid()) {
      if (
        this._state !== SSRRuntimeState.Skipped ||
        this._resources.prevColorPyramidRT !== null ||
        this._resources.linearDepthRT[0] !== null
      ) {
        this._deactivate(SSRRuntimeState.Skipped);
      }
      return false;
    }

    // Skip without wiping main-view history for sub-views, replacement shaders, or non-2D render targets.
    const customRT = camera.renderTarget;
    if (isSubView || context.replacementShader || (customRT && !(customRT.getColorTexture(0) instanceof Texture2D))) {
      return this._skipFrame();
    }
    const { width, height } = camera.pixelViewport;
    if (width <= 0 || height <= 0) {
      this._history.invalidateAll();
      return this._skipFrame();
    }

    const engine = this._engine;
    const frame = this._frame;
    const caps = this._caps;
    const history = this._history;
    const isHDR = independentCanvasEnabled ? camera._isInternalFormatHDR() : camera._isTargetFormatHDR();
    frame.isHDR = isHDR;
    SSRConfig.applyResolution(width, height, settings, frame);
    SSRConfig.detectCapabilities(engine._hardwareRenderer, isHDR, caps);
    history.validate(camera, frame, engine.time.frameCount);
    this._resources.ensurePersistentResources(caps, frame);

    if (!history.hasHistory) {
      this._state = SSRRuntimeState.WarmupColor;
      this._bindFallbackTexture();
    } else {
      this._state = SSRRuntimeState.Active;
    }
    return true;
  }

  /**
   * Snapshot frame transforms, build single-level linear depth, run SSR ray trace, and flip ping-pong slot.
   * @param context - Current camera render context (with `DepthPrepass` projection already applied)
   * @param fullDepthTarget - Shared full-resolution `DepthNormals` render target produced by `DepthPrepass`
   */
  onPreForward(context: RenderContext, fullDepthTarget: RenderTarget): void {
    const frame = this._frame;
    const history = this._history;

    frame.currentVPMat.copyFrom(context.viewProjectionMatrix);
    const e = context.viewMatrix.elements;
    frame.currentViewZRow.set(e[2], e[6], e[10], e[14]);

    const fullDepthTex = fullDepthTarget.depthTexture as Texture2D;
    // WarmupColor still populates linearDepthRT[curr] for next frame's disocclusion check.
    this._pyramidBuilder.buildLinearDepth(fullDepthTex, frame, this._caps);
    if (this._state !== SSRRuntimeState.WarmupColor) {
      this._traceExecutor.executeFrame(context, this._caps, frame);
    }
    history.linearDepthPingPongIndex = history.linearDepthPingPongIndex === 0 ? 1 : 0;
  }

  /**
   * Capture prefiltered linear color history after transparent rendering and commit frame history.
   * @param resolvedColorTarget - Resolved scene color render target with a `Texture2D` color attachment
   * @param colorViewport - Normalized viewport rectangle of this camera within `resolvedColorTarget`
   */
  onPostTransparent(resolvedColorTarget: RenderTarget, colorViewport: Vector4): void {
    const srcColorTex = resolvedColorTarget.getColorTexture(0) as Texture2D;
    this._pyramidBuilder.buildColorPyramid(srcColorTex, this._frame, colorViewport);
    this._history.commitFrame(this._camera, this._frame, this._engine.time.frameCount);
  }

  /**
   * Restore the fallback `camera_SSRTexture` binding before freeing the per-frame pooled trace target.
   */
  onFrameEnd(): void {
    if (this._state === SSRRuntimeState.WarmupColor) {
      return;
    }
    this._bindFallbackTexture();
    this._traceExecutor.releaseFrameResources();
  }

  /**
   * Invalidate all cross-frame SSR history after a camera cut, teleport, or scene discontinuity.
   */
  onHistoryInvalidated(): void {
    this._history.invalidateAll();
  }

  /**
   * Restore the fallback `camera_SSRTexture` binding (e.g. after cloning `camera.shaderData`).
   */
  resetCameraBindings(): void {
    this._bindFallbackTexture();
  }

  /**
   * Disable SSR for this camera, release persistent resources, and restore the fallback texture.
   */
  onDisable(): void {
    if (this._state === SSRRuntimeState.Disabled) {
      return;
    }
    this._deactivate(SSRRuntimeState.Disabled);
  }

  /**
   * Unregister listeners and destroy all GPU resources owned by this pass.
   */
  onDestroy(): void {
    this._engine.off(EngineEventType.DeviceLost, this._onDeviceLost);
    this._deactivate(SSRRuntimeState.Disabled, null);
    this._material._addReferCount(-1);
    this._material.destroy(true);
  }

  private _skipFrame(): false {
    this._state = SSRRuntimeState.Skipped;
    this._bindFallbackTexture();
    return false;
  }

  private _deactivate(
    state: SSRRuntimeState,
    cameraBinding: Texture2D | null = this._engine._basicResources.transparentBlackTexture2D
  ): void {
    this._state = state;
    SSRTraceExecutor.clearCameraBindings(this._camera, cameraBinding);
    this._traceExecutor.releaseFrameResources();
    this._traceExecutor.clearMaterialBindings();
    this._resources.destroyPersistentResources();
  }

  private _bindFallbackTexture(): void {
    SSRTraceExecutor.clearCameraBindings(this._camera, this._engine._basicResources.transparentBlackTexture2D);
  }
}
