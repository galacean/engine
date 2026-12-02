import type { Engine } from "../../Engine";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../../texture";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import type { SSRHistoryState } from "./SSRHistoryState";

/**
 * Manages the 3 persistent SSR GPU RenderTargets (`prevColorPyramidRT` + `linearDepthRT[0/1]`)
 * with zero per-frame reallocation in steady state.
 * @internal
 */
export class SSRResourceManager {
  prevColorPyramidRT: RenderTarget | null = null;
  readonly linearDepthRT: [RenderTarget | null, RenderTarget | null] = [null, null];

  private readonly _engine: Engine;
  private readonly _history: SSRHistoryState;
  private readonly _beforeRebuild: () => void;

  constructor(engine: Engine, history: SSRHistoryState, beforeRebuild: () => void) {
    this._engine = engine;
    this._history = history;
    this._beforeRebuild = beforeRebuild;
  }

  /**
   * Ensure persistent render targets match the resolved camera capabilities and target size.
   */
  ensurePersistentResources(caps: SSRCapabilities, frame: SSRFrameConfig): void {
    const { width, height } = frame;
    const { depthColorFormat, colorPyramidFormat, colorPyramidSRGB } = caps;
    const colorMipmap = Math.max(width, height) > 1;

    const colorChanged = !SSRResourceManager._matchRT(
      this.prevColorPyramidRT,
      width,
      height,
      colorPyramidFormat,
      colorMipmap,
      colorPyramidSRGB
    );
    const depthChanged = !SSRResourceManager._matchRT(this.linearDepthRT[0], width, height, depthColorFormat, false);

    if (!colorChanged && !depthChanged) {
      return;
    }

    this._beforeRebuild();
    this._history.invalidateAll();

    if (colorChanged) {
      this.prevColorPyramidRT = SSRResourceManager._destroyRT(this.prevColorPyramidRT);
      this.prevColorPyramidRT = this._createSingleRT(
        width,
        height,
        colorPyramidFormat,
        TextureFilterMode.Trilinear,
        colorMipmap,
        colorPyramidSRGB
      );
    }

    if (depthChanged) {
      this.linearDepthRT[0] = SSRResourceManager._destroyRT(this.linearDepthRT[0]);
      this.linearDepthRT[1] = SSRResourceManager._destroyRT(this.linearDepthRT[1]);
      this.linearDepthRT[0] = this._createSingleRT(width, height, depthColorFormat, TextureFilterMode.Point);
      this.linearDepthRT[1] = this._createSingleRT(width, height, depthColorFormat, TextureFilterMode.Point);
    }
  }

  /**
   * Destroy all persistent render targets and their attached textures, and reset history metadata.
   */
  destroyPersistentResources(): void {
    this._history.invalidateAll();
    this.prevColorPyramidRT = SSRResourceManager._destroyRT(this.prevColorPyramidRT);
    this.linearDepthRT[0] = SSRResourceManager._destroyRT(this.linearDepthRT[0]);
    this.linearDepthRT[1] = SSRResourceManager._destroyRT(this.linearDepthRT[1]);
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
    const color = rt.getColorTexture(0);
    // Destroy FBO wrapper before underlying texture so RenderTarget releases its own refCount first.
    rt._addReferCount(-1);
    rt.destroy(true);
    if (color) {
      color._addReferCount(-1);
      color.destroy(true);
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
    const engine = this._engine;
    const texture = new Texture2D(engine, width, height, format, mipmap, isSRGB);
    texture.wrapModeU = TextureWrapMode.Clamp;
    texture.wrapModeV = TextureWrapMode.Clamp;
    texture.filterMode = filterMode;
    texture._addReferCount(1);
    texture.isGCIgnored = true;

    const rt = new RenderTarget(engine, width, height, texture, null, 1);
    rt.autoGenerateMipmaps = false;
    rt._addReferCount(1);
    rt.isGCIgnored = true;
    return rt;
  }
}
