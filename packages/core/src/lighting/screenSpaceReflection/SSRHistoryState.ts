import { Matrix, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { SSRFrameConfig } from "./SSRConfig";

// Discard cached history after long unrendered gaps (e.g. paused/disabled camera) where the scene likely changed.
const MAX_HISTORY_FRAME_GAP = 30;

/**
 * Tracks cross-frame SSR linear-depth and color-pyramid history validity,
 * discontinuity invalidation metadata, ping-pong slot index, and reprojection matrices.
 * @internal
 */
export class SSRHistoryState {
  readonly prevVPMat = new Matrix();
  /** Previous-frame view matrix Z row `(m2, m6, m10, m14)` used for fast view-space depth reprojection. */
  readonly prevViewZRow = new Vector4();

  /** Active write slot index (`0 | 1`) for cross-frame linear-depth ping-pong buffers. */
  linearDepthPingPongIndex: 0 | 1 = 0;

  private _lastFrameCount: number = -1;
  private _lastIsOrthographic: boolean = false;
  private _lastFarClip: number = 0;
  private _lastIsHDR: boolean = false;
  private _lastViewportWidth: number = 0;
  private _lastViewportHeight: number = 0;

  /** Whether valid previous-frame color and linear-depth history is available for tracing. */
  get hasHistory(): boolean {
    return this._lastFrameCount !== -1;
  }

  /**
   * Validate cross-frame history continuity and invalidate cached history on discontinuities.
   */
  validate(camera: Camera, frame: SSRFrameConfig, frameCount: number): void {
    if (this._lastFrameCount === -1) {
      return;
    }

    const { width, height } = camera.pixelViewport;
    const isDiscontinuous =
      frameCount < this._lastFrameCount ||
      frameCount - this._lastFrameCount > MAX_HISTORY_FRAME_GAP ||
      this._lastIsOrthographic !== camera.isOrthographic ||
      this._lastFarClip !== camera.farClipPlane ||
      this._lastIsHDR !== frame.isHDR ||
      this._lastViewportWidth !== width ||
      this._lastViewportHeight !== height;

    if (isDiscontinuous) {
      this.invalidateAll();
    }
  }

  /**
   * Commit current-frame matrices and configuration metadata after color pyramid capture.
   */
  commitFrame(camera: Camera, frame: SSRFrameConfig, frameCount: number): void {
    const { width, height } = camera.pixelViewport;
    this.prevVPMat.copyFrom(frame.currentVPMat);
    this.prevViewZRow.copyFrom(frame.currentViewZRow);
    this._lastFrameCount = frameCount;
    this._lastIsOrthographic = camera.isOrthographic;
    this._lastFarClip = camera.farClipPlane;
    this._lastIsHDR = frame.isHDR;
    this._lastViewportWidth = width;
    this._lastViewportHeight = height;
  }

  /**
   * Discard frame history and restart the linear-depth ping-pong sequence at slot zero.
   */
  invalidateAll(): void {
    this.linearDepthPingPongIndex = 0;
    this._lastFrameCount = -1;
  }
}
