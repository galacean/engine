import { Canvas } from "@galacean/engine-core";

type OffscreenCanvas = any;

/**
 * The canvas used on the web, which can support HTMLCanvasElement and OffscreenCanvas.
 */
export class WebCanvas extends Canvas {
  private static _devicePixelContentBoxSupported?: boolean;

  private static _supportsDevicePixelContentBox(): boolean {
    // Passing { box: "device-pixel-content-box" } to observe() throws on browsers whose
    // ResizeObserverBoxOptions enum lacks that value (Safari, Firefox < 93), so callers must gate on this
    return (this._devicePixelContentBoxSupported ??=
      typeof ResizeObserverEntry !== "undefined" && "devicePixelContentBoxSize" in ResizeObserverEntry.prototype);
  }

  /** @internal */
  _webCanvas: HTMLCanvasElement | OffscreenCanvas;

  private _resizeObserver?: ResizeObserver;
  private _autoResolutionScale: number = 1;
  private _resolutionDirty: boolean = false;
  private _pendingDevicePixelWidth: number = 0;
  private _pendingDevicePixelHeight: number = 0;

  /**
   * @inheritdoc
   *
   * @remarks
   * The canvas must have a CSS-constrained display size; otherwise auto-resolution disables itself.
   */
  override setAutoResolution(scale: number = 1): void {
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error(`WebCanvas.setAutoResolution: invalid scale ${scale}`);
    }

    // OffscreenCanvas has no display size to follow
    if (this._isOffscreenCanvas()) return;

    this._autoResolutionScale = scale;

    if (this._resizeObserver) {
      this._resolutionDirty = true;
    } else if (typeof ResizeObserver !== "undefined") {
      // observe() fires an initial entry asynchronously; mark dirty up front so initial sync can also size immediately
      this._resolutionDirty = true;
      this._resizeObserver = new ResizeObserver((entries) => {
        const box = entries[entries.length - 1].devicePixelContentBoxSize?.[0];
        this._pendingDevicePixelWidth = box ? box.inlineSize : 0;
        this._pendingDevicePixelHeight = box ? box.blockSize : 0;
        this._resolutionDirty = true;
      });
      // Observe exact device pixels where supported, otherwise the content-box and size from the client size
      if (WebCanvas._supportsDevicePixelContentBox()) {
        this._resizeObserver.observe(this._webCanvas, { box: "device-pixel-content-box" });
      } else {
        this._resizeObserver.observe(this._webCanvas);
      }
    } else {
      // ResizeObserver is unavailable (e.g. mini-programs, iOS Safari < 13.4): size once from the client size
      console.warn(
        "ResizeObserver is not supported in this environment. Falling back to one-time clientWidth × devicePixelRatio × scale sizing"
      );
      this._setResolutionByClientSizeFallback(scale);
    }
  }

  /**
   * Create a web canvas.
   * @param webCanvas - Web native canvas
   */
  constructor(webCanvas: HTMLCanvasElement | OffscreenCanvas) {
    super();
    this._webCanvas = webCanvas;
    this._setResolution(webCanvas.width, webCanvas.height);
  }

  /**
   * @internal
   */
  _isOffscreenCanvas(): boolean {
    return typeof OffscreenCanvas !== "undefined" && this._webCanvas instanceof OffscreenCanvas;
  }

  /**
   * @internal
   */
  _syncInitialResolution(): void {
    if (!this._resizeObserver || this._isOffscreenCanvas()) return;
    if (!this._webCanvas.isConnected) return;
    if (this._pendingDevicePixelWidth > 0 && this._pendingDevicePixelHeight > 0 && typeof window !== "undefined") {
      const webCanvas = this._webCanvas as HTMLCanvasElement;
      const dpr = window.devicePixelRatio || 1;
      const style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(webCanvas) : null;
      const padX = style ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) : 0;
      const padY = style ? (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) : 0;
      const contentWidth = Math.max(0, webCanvas.clientWidth - padX) * dpr;
      const contentHeight = Math.max(0, webCanvas.clientHeight - padY) * dpr;
      if (contentWidth > 0 && contentHeight > 0) {
        const tol = Math.max(2, Math.ceil(dpr));
        if (
          Math.abs(this._pendingDevicePixelWidth - contentWidth) > tol ||
          Math.abs(this._pendingDevicePixelHeight - contentHeight) > tol
        ) {
          this._pendingDevicePixelWidth = 0;
          this._pendingDevicePixelHeight = 0;
        }
      }
    }
    this._pumpPendingResolution();
  }

  /**
   * @internal
   */
  override _pumpPendingResolution(): void {
    if (!this._resolutionDirty) return;

    const webCanvas = this._webCanvas;
    if (webCanvas.clientWidth === 0 || webCanvas.clientHeight === 0) return;

    this._resolutionDirty = false;
    const scale = this._autoResolutionScale;
    // Snapshot the display size to detect a layout feedback loop after applying the buffer size below
    const prevClientWidth = webCanvas.clientWidth;
    const prevClientHeight = webCanvas.clientHeight;

    if (this._pendingDevicePixelWidth > 0 && this._pendingDevicePixelHeight > 0) {
      // Device pixels already fold in the device pixel ratio, so only the scale is applied
      this._setResolution(
        Math.round(this._pendingDevicePixelWidth * scale),
        Math.round(this._pendingDevicePixelHeight * scale)
      );
    } else {
      this._setResolutionByClientSizeFallback(scale);
    }

    // If setting the buffer moved the display size, the canvas has no CSS size constraint and would grow
    // unboundedly; exit auto-resolution instead
    if (webCanvas.clientWidth !== prevClientWidth || webCanvas.clientHeight !== prevClientHeight) {
      console.warn(
        "Auto-resolution disabled: the canvas has no CSS width/height, so sizing the buffer grows its display size. " +
          "Set a CSS width/height on the canvas, then call setResolution() or setAutoResolution()."
      );
      this._exitAutoResolution();
    }
  }

  private _setResolutionByClientSizeFallback(scale: number): void {
    const webCanvas = this._webCanvas;
    if (webCanvas.clientWidth <= 0 || webCanvas.clientHeight <= 0) return;
    const pixelRatio = window.devicePixelRatio * scale;
    this._setResolution(
      Math.round(webCanvas.clientWidth * pixelRatio),
      Math.round(webCanvas.clientHeight * pixelRatio)
    );
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._exitAutoResolution();
  }

  protected override _exitAutoResolution(): void {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = undefined;
    }
    this._resolutionDirty = false;
    this._pendingDevicePixelWidth = 0;
    this._pendingDevicePixelHeight = 0;
  }

  protected override _onResolutionChanged(width: number, height: number): void {
    const webCanvas = this._webCanvas;
    webCanvas.width = width;
    webCanvas.height = height;
  }
}
