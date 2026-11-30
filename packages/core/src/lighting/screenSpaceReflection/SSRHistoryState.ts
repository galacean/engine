import { Matrix, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../../Camera";
import type { SSRFrameConfig } from "./SSRConfig";

// Discard cached history after long unrendered gaps (e.g. paused/disabled camera) where the scene likely changed.
const MAX_HISTORY_FRAME_GAP = 30;

/**
 * Tracks cross-frame SSR temporal / Hi-Z / color-pyramid history validity,
 * discontinuity invalidation metadata, ping-pong indices, and reprojection matrices.
 * @internal
 */
export class SSRHistoryState {
  hasTemporalHistory: boolean = false;
  hasHiZHistory: boolean = false;
  hasColorHistory: boolean = false;

  /** Active write slot index (`0 | 1`) for temporal reflection ping-pong buffers. */
  temporalPingPongIndex: 0 | 1 = 0;
  /** Active write slot index (`0 | 1`) for cross-frame Hi-Z depth ping-pong buffers. */
  hiZPingPongIndex: 0 | 1 = 0;

  readonly prevVPMat = new Matrix();
  readonly prevInvProjMat = new Matrix();
  readonly prevInvViewMat = new Matrix();
  /** Previous-frame view matrix Z row `(m2, m6, m10, m14)` used for fast view-space depth reprojection. */
  readonly prevViewZRow = new Vector4();

  private _lastFrameCount: number = -1;
  private _lastIsOrthographic: boolean = false;
  private _lastFarClip: number = 0;
  private _lastIsHDR: boolean = false;
  private _lastIntensity: number = -1;
  private _lastMaxRoughness: number = -1;

  /**
   * Validate cross-frame history continuity and invalidate either all history or temporal reflection history only.
   * Size, quality-tier, and format invalidations are handled by `SSRResourceManager.ensurePersistentResources`.
   */
  validate(camera: Camera, frame: SSRFrameConfig, frameCount: number): void {
    if (this._lastFrameCount === -1) {
      return;
    }

    const isDiscontinuous =
      frameCount < this._lastFrameCount ||
      frameCount - this._lastFrameCount > MAX_HISTORY_FRAME_GAP ||
      this._lastIsOrthographic !== camera.isOrthographic ||
      this._lastFarClip !== camera.farClipPlane ||
      this._lastIsHDR !== frame.isHDR;

    if (isDiscontinuous) {
      this.invalidateAll();
      return;
    }

    const { settings } = frame;
    if (this._lastIntensity !== settings.intensity || this._lastMaxRoughness !== settings.maxRoughness) {
      this.hasTemporalHistory = false;
    }
  }

  /**
   * Commit current-frame matrices and configuration metadata after color pyramid capture.
   */
  commitFrame(camera: Camera, frame: SSRFrameConfig, frameCount: number): void {
    const { settings } = frame;
    this.prevVPMat.copyFrom(frame.currentVPMat);
    if (frame.preset.useHighVirtual) {
      // Only High/VeryHigh virtual-image temporal reprojection reads previous inverse view/projection matrices.
      this.prevInvProjMat.copyFrom(frame.invProjMat);
      this.prevInvViewMat.copyFrom(frame.invViewMat);
    }
    this.prevViewZRow.copyFrom(frame.currentViewZRow);
    this.hasColorHistory = true;
    this._lastFrameCount = frameCount;
    this._lastIsOrthographic = camera.isOrthographic;
    this._lastFarClip = camera.farClipPlane;
    this._lastIsHDR = frame.isHDR;
    this._lastIntensity = settings.intensity;
    this._lastMaxRoughness = settings.maxRoughness;
  }

  /**
   * Discard frame history and restart both ping-pong sequences at slot zero.
   */
  invalidateAll(): void {
    this.hasColorHistory = false;
    this.hasTemporalHistory = false;
    this.hasHiZHistory = false;
    this.temporalPingPongIndex = 0;
    this.hiZPingPongIndex = 0;
    this._lastFrameCount = -1;
  }
}
