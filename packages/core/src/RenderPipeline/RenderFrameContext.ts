import { Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { RenderTarget, TextureCubeFace } from "../texture";
import { PipelineUtils } from "./PipelineUtils";

/**
 * State handed from one pipeline step to the next inside a single frame.
 * @remarks
 * Steps never hold the frame state themselves: they read and write this object, so a step can be
 * reordered, disabled or replaced without touching the others.
 */
export class RenderFrameContext {
  /** Camera being rendered this frame. */
  readonly camera: Camera;

  /** Clear flags after `ignoreClear` was subtracted, so steps see the effective value. */
  finalClearFlags: CameraClearFlags = CameraClearFlags.All;

  /** Render surface / mip level when the camera renders into a cube texture. */
  cubeFace?: TextureCubeFace;
  mipLevel?: number;

  /** Color target the frame draws into; `null` means the canvas itself. */
  colorTarget: RenderTarget | null = null;

  /** Viewport of {@link colorTarget}; scratch targets use the default full-target viewport. */
  colorViewport: Vector4 = PipelineUtils.defaultViewport;

  /** Output of the post-process step, consumed by the final blit step. */
  outputTarget: RenderTarget | null = null;

  /** Whether the final blit step still has to run sRGB conversion / FXAA. */
  needFinalPass = false;

  /**
   * G-buffer leased by the deferred pipeline for this frame.
   * @remarks
   * Always `null` in the forward pipeline. The deferred lighting step frees it, so a frame that
   * returns early must not leave it leased.
   */
  gBufferTarget: RenderTarget | null = null;

  /**
   * Whether this frame actually went through the G-buffer.
   * @remarks
   * Stays `false` when the device cannot run the deferred path and the pipeline fell back to the
   * forward queues, which is what tells the forward-only step it has nothing left to do.
   */
  gBufferUsed = false;

  constructor(camera: Camera) {
    this.camera = camera;
  }
}
