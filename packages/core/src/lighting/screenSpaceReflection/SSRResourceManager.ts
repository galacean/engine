import type { Engine } from "../../Engine";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../../texture";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import type { SSRHistoryState } from "./SSRHistoryState";

/**
 * Manages all persistent SSR GPU RenderTargets (and their color attachments)
 * with zero per-frame reallocation in steady state.
 * @internal
 */
export class SSRResourceManager {
  prevColorPyramidRT: RenderTarget | null = null;
  readonly hiZRT: [RenderTarget | null, RenderTarget | null] = [null, null];
  readonly ssrPingPongRT: [RenderTarget | null, RenderTarget | null] = [null, null];
  traceOutRT: RenderTarget | null = null;
  prevNormalRoughnessRT: RenderTarget | null = null;

  private readonly _engine: Engine;
  private readonly _history: SSRHistoryState;
  private readonly _beforeRebuild: () => void;

  constructor(engine: Engine, history: SSRHistoryState, beforeRebuild: () => void) {
    this._engine = engine;
    this._history = history;
    this._beforeRebuild = beforeRebuild;
  }

  /**
   * Ensure all persistent render targets match the resolved camera capabilities and preset.
   */
  ensurePersistentResources(caps: SSRCapabilities, frame: SSRFrameConfig): void {
    const {
      traceWidth: traceW,
      traceHeight: traceH,
      colorWidth: colorW,
      colorHeight: colorH,
      preset: { useTemporal, useLinearTrace, useHighVirtual }
    } = frame;
    const {
      depthColorFormat,
      normalRoughnessFormat,
      ssrColorFormat,
      ssrColorSRGB,
      colorPyramidFormat,
      colorPyramidSRGB
    } = caps;
    const colorMipmap = Math.max(colorW, colorH) > 1;
    const hiZMipmap = !useLinearTrace && Math.max(traceW, traceH) > 1;

    const colorChanged = !SSRResourceManager._matchRT(
      this.prevColorPyramidRT,
      colorW,
      colorH,
      colorPyramidFormat,
      colorMipmap,
      colorPyramidSRGB
    );
    const traceChanged =
      !SSRResourceManager._matchRT(this.hiZRT[0], traceW, traceH, depthColorFormat, hiZMipmap) ||
      !SSRResourceManager._matchRT(this.traceOutRT, traceW, traceH, ssrColorFormat, false, ssrColorSRGB) ||
      (useTemporal
        ? !SSRResourceManager._matchRT(this.ssrPingPongRT[0], traceW, traceH, ssrColorFormat, false, ssrColorSRGB)
        : this.ssrPingPongRT[0] !== null) ||
      (useHighVirtual
        ? !SSRResourceManager._matchRT(this.prevNormalRoughnessRT, traceW, traceH, normalRoughnessFormat)
        : this.prevNormalRoughnessRT !== null);

    if (!colorChanged && !traceChanged) {
      return;
    }

    const history = this._history;
    this._beforeRebuild();
    if (colorChanged) {
      history.invalidateAll();
      SSRResourceManager._destroyRT(this.prevColorPyramidRT);
      this.prevColorPyramidRT = this._createSingleRT(
        colorW,
        colorH,
        colorPyramidFormat,
        TextureFilterMode.Trilinear,
        colorMipmap,
        colorPyramidSRGB
      );
    }

    if (traceChanged) {
      if (!colorChanged) {
        history.hasHiZHistory = false;
        history.hiZPingPongIndex = 0;
        history.hasTemporalHistory = false;
        history.temporalPingPongIndex = 0;
      }

      for (let i = 0; i < 2; i++) {
        SSRResourceManager._destroyRT(this.hiZRT[i]);
        this.hiZRT[i] = this._createSingleRT(traceW, traceH, depthColorFormat, TextureFilterMode.Point, hiZMipmap);

        this.ssrPingPongRT[i] = SSRResourceManager._destroyRT(this.ssrPingPongRT[i]);
        if (useTemporal) {
          this.ssrPingPongRT[i] = this._createSingleRT(
            traceW,
            traceH,
            ssrColorFormat,
            TextureFilterMode.Bilinear,
            false,
            ssrColorSRGB
          );
        }
      }

      SSRResourceManager._destroyRT(this.traceOutRT);
      const traceRaw = this._createTexture(
        traceW,
        traceH,
        ssrColorFormat,
        TextureFilterMode.Bilinear,
        false,
        ssrColorSRGB
      );
      this.traceOutRT = this._wrapRT(
        traceW,
        traceH,
        useHighVirtual
          ? [traceRaw, this._createTexture(traceW, traceH, depthColorFormat, TextureFilterMode.Point)]
          : traceRaw
      );

      this.prevNormalRoughnessRT = SSRResourceManager._destroyRT(this.prevNormalRoughnessRT);
      if (useHighVirtual) {
        this.prevNormalRoughnessRT = this._createSingleRT(
          traceW,
          traceH,
          normalRoughnessFormat,
          TextureFilterMode.Point
        );
      }
    }
  }

  /**
   * Destroy all persistent render targets and their attached textures, and reset history metadata.
   */
  destroyPersistentResources(): void {
    this._history.invalidateAll();
    this.prevColorPyramidRT = SSRResourceManager._destroyRT(this.prevColorPyramidRT);
    this.traceOutRT = SSRResourceManager._destroyRT(this.traceOutRT);
    this.prevNormalRoughnessRT = SSRResourceManager._destroyRT(this.prevNormalRoughnessRT);
    for (let i = 0; i < 2; i++) {
      this.hiZRT[i] = SSRResourceManager._destroyRT(this.hiZRT[i]);
      this.ssrPingPongRT[i] = SSRResourceManager._destroyRT(this.ssrPingPongRT[i]);
    }
  }

  private static _matchRT(
    rt: RenderTarget | null,
    width: number,
    height: number,
    format: TextureFormat,
    mipmap: boolean = false,
    isSRGB: boolean = false
  ): boolean {
    const tex = rt?.getColorTexture(0);
    return (
      tex != null &&
      tex.width === width &&
      tex.height === height &&
      tex.format === format &&
      tex._mipmap === mipmap &&
      tex.isSRGBColorSpace === isSRGB
    );
  }

  private static _destroyRT(rt: RenderTarget | null): null {
    if (!rt) {
      return null;
    }
    const color0 = rt.getColorTexture(0);
    const color1 = rt.getColorTexture(1);
    // Destroy FBO wrapper before underlying textures so RenderTarget releases its own refCount first.
    rt._addReferCount(-1);
    rt.destroy(true);
    if (color0) {
      color0._addReferCount(-1);
      color0.destroy(true);
    }
    if (color1) {
      color1._addReferCount(-1);
      color1.destroy(true);
    }
    return null;
  }

  private _createSingleRT(
    width: number,
    height: number,
    format: TextureFormat,
    filterMode: TextureFilterMode,
    mipmap: boolean = false,
    isSRGB: boolean = false
  ): RenderTarget {
    return this._wrapRT(width, height, this._createTexture(width, height, format, filterMode, mipmap, isSRGB));
  }

  private _createTexture(
    width: number,
    height: number,
    format: TextureFormat,
    filterMode: TextureFilterMode,
    mipmap: boolean = false,
    isSRGB: boolean = false
  ): Texture2D {
    const texture = new Texture2D(this._engine, width, height, format, mipmap, isSRGB);
    texture.wrapModeU = TextureWrapMode.Clamp;
    texture.wrapModeV = TextureWrapMode.Clamp;
    texture.filterMode = filterMode;
    texture._addReferCount(1);
    texture.isGCIgnored = true;
    return texture;
  }

  private _wrapRT(width: number, height: number, color: Texture2D | Texture2D[]): RenderTarget {
    const rt = Array.isArray(color)
      ? new RenderTarget(this._engine, width, height, color, null, 1)
      : new RenderTarget(this._engine, width, height, color, null, 1);
    rt.autoGenerateMipmaps = false;
    rt._addReferCount(1);
    rt.isGCIgnored = true;
    return rt;
  }
}
