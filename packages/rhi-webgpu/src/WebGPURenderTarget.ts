import {
  CameraClearFlags,
  IPlatformRenderTarget,
  RenderTarget,
  Texture,
  TextureCube,
  TextureCubeFace,
  TextureFormat
} from "@galacean/engine-core";
import { Color } from "@galacean/engine-math";
import { WebGPUGraphicDevice } from "./WebGPUGraphicDevice";
import { WebGPUTexture } from "./WebGPUTexture";

/**
 * WebGPU render target attachments.
 * @internal
 */
export class WebGPURenderTarget implements IPlatformRenderTarget {
  private readonly _device: WebGPUGraphicDevice;
  private readonly _target: RenderTarget;
  private _multisampledColors: GPUTexture[] = [];
  private _ownedDepth?: GPUTexture;
  private readonly _transients = new Map<
    number,
    { colors: GPUTexture[]; colorViews: GPUTextureView[]; depth?: GPUTexture; depthView?: GPUTextureView }
  >();
  private _multisampledColorViews: GPUTextureView[] = [];
  private _ownedDepthView?: GPUTextureView;
  private readonly _resolveViewCache = new Map<number, GPUTextureView[]>();
  private readonly _depthViewCache = new Map<number, GPUTextureView>();
  private readonly _colorAttachments: GPURenderPassColorAttachment[] = [];
  private readonly _clearValues: { r: number; g: number; b: number; a: number }[] = [];
  private readonly _depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView
  };
  private readonly _passDescriptor: GPURenderPassDescriptor = {
    colorAttachments: this._colorAttachments
  };
  private _cachedColorFormats?: readonly GPUTextureFormat[];
  private _mipLevel = 0;
  private _faceIndex?: TextureCubeFace;

  constructor(device: WebGPUGraphicDevice, target: RenderTarget) {
    this._device = device;
    this._target = target;

    target._antiAliasing = target.antiAliasing > 1 ? 4 : 1;
    this._selectAttachments(0, 0);
  }

  private _selectAttachments(mip: number, face: number): void {
    const target = this._target,
      samples = target.antiAliasing;
    const depth = target._depth;
    if (samples === 1 && typeof depth !== "number") return;
    const key = mip * 6 + (samples > 1 ? face : 0);
    let set = this._transients.get(key);
    if (!set) {
      const size = { width: Math.max(1, target.width >> mip), height: Math.max(1, target.height >> mip) };
      const colors =
        samples === 1
          ? []
          : target.colorTextures.map((color) =>
              this._device.device.createTexture({
                label: "RenderTarget MSAA",
                size,
                sampleCount: samples,
                format: (color._platformTexture as WebGPUTexture)._format,
                usage: GPUTextureUsage.RENDER_ATTACHMENT
              })
            );
      const colorViews = colors.map((tex) => tex.createView());
      const format = this.depthStencilFormat;
      const attachment =
        format && (typeof depth === "number" || samples > 1)
          ? this._device.device.createTexture({
              label: "RenderTarget depth",
              size,
              sampleCount: samples,
              format,
              usage:
                GPUTextureUsage.RENDER_ATTACHMENT |
                GPUTextureUsage.TEXTURE_BINDING |
                (samples === 1 ? GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST : 0)
            })
          : undefined;
      set = { colors, colorViews, depth: attachment, depthView: attachment?.createView() };
      this._transients.set(key, set);
    }
    this._multisampledColors = set.colors;
    this._multisampledColorViews = set.colorViews;
    this._ownedDepth = set.depth;
    this._ownedDepthView = set.depthView;
  }

  _invalidatePixels(): void {
    for (const texture of this._target.colorTextures) (texture._platformTexture as WebGPUTexture)._invalidatePixels();
    const depth = this._target.depthTexture;
    if (depth) (depth._platformTexture as WebGPUTexture)._invalidatePixels();
  }

  activeRenderTarget(mipLevel: number = 0, faceIndex?: TextureCubeFace): void {
    this._mipLevel = mipLevel;
    this._faceIndex = faceIndex;
    this._selectAttachments(mipLevel, faceIndex ?? 0);
    this._device._setRenderTarget(this);
  }

  blitRenderTarget(): void {
    this._device._finishTarget(this);
    const depth = this._target.depthTexture;
    if (this._target.antiAliasing > 1 && depth) {
      this._device._resolveDepth(
        this._ownedDepth!,
        (depth._platformTexture as WebGPUTexture)._gpuTexture,
        this._mipLevel,
        this._faceIndex ?? 0
      );
    }
  }

  colorTexture(index = 0): GPUTexture {
    return (this._target.getColorTexture(index)!._platformTexture as WebGPUTexture)._gpuTexture;
  }

  colorAttachment(index = 0): GPUTexture {
    return this._multisampledColors[index] ?? this.colorTexture(index);
  }

  colorView(forAttachment = false): GPUTextureViewDescriptor | undefined {
    return forAttachment && this.sampleCount > 1 ? undefined : this._viewDescriptor(this._target.getColorTexture(0)!);
  }

  depthView(): GPUTextureViewDescriptor | undefined {
    const depth = this._target.depthTexture;
    return !this._ownedDepth && depth ? this._viewDescriptor(depth) : undefined;
  }

  depthTexture(): GPUTexture | undefined {
    const depth = this._target._depth;
    return (
      this._ownedDepth ?? (depth instanceof Texture ? (depth._platformTexture as WebGPUTexture)._gpuTexture : undefined)
    );
  }

  destroy(): void {
    for (const set of this._transients.values()) {
      for (const texture of set.colors) this._device._retireTexture(texture);
      if (set.depth) this._device._retireTexture(set.depth);
    }
    this._transients.clear();
    this._resolveViewCache.clear();
    this._depthViewCache.clear();
    this._multisampledColorViews = [];
    this._ownedDepthView = undefined;
    this._cachedColorFormats = undefined;
  }

  /** @internal */
  get colorFormats(): readonly GPUTextureFormat[] {
    return (this._cachedColorFormats ??= this._target.colorTextures.map(
      (texture) => ((texture as TextureInternal)._platformTexture as WebGPUTexture)._format
    ));
  }

  /** @internal */
  get depthStencilFormat(): GPUTextureFormat | undefined {
    const depthFormat = (this._target as RenderTargetInternal)._depthFormat;
    return depthFormat === null ? undefined : WebGPUTexture._getFormat(depthFormat, false);
  }

  /** @internal */
  get sampleCount(): number {
    return this._target.antiAliasing;
  }

  /** @internal */
  get width(): number {
    return Math.max(1, this._target.width >> this._mipLevel);
  }

  /** @internal */
  get height(): number {
    return Math.max(1, this._target.height >> this._mipLevel);
  }

  /** @internal */
  createDescriptor(clearFlags: CameraClearFlags, clearColor?: Color): GPURenderPassDescriptor {
    const target = this._target;
    const sampleCount = target.antiAliasing;
    const clearColorAttachment = (clearFlags & CameraClearFlags.Color) !== 0;
    const clearDepth = (clearFlags & CameraClearFlags.Depth) !== 0;
    const clearStencil = (clearFlags & CameraClearFlags.Stencil) !== 0;
    const viewKey = this._mipLevel * 6 + (this._faceIndex ?? 0);
    let resolveViews = this._resolveViewCache.get(viewKey);
    if (!resolveViews || resolveViews.length !== target.colorTextures.length) {
      resolveViews = target.colorTextures.map((texture) =>
        ((texture as TextureInternal)._platformTexture as WebGPUTexture)._gpuTexture.createView(
          this._viewDescriptor(texture)
        )
      );
      this._resolveViewCache.set(viewKey, resolveViews);
    }
    const colorAttachments = this._colorAttachments;
    colorAttachments.length = resolveViews.length;
    for (let index = 0; index < resolveViews.length; index++) {
      const resolveTarget = resolveViews[index];
      let clearDict: { r: number; g: number; b: number; a: number } | undefined;
      if (clearColorAttachment) {
        clearDict = this._clearValues[index];
        if (!clearDict) {
          clearDict = { r: 0, g: 0, b: 0, a: 0 };
          this._clearValues[index] = clearDict;
        }
        clearDict.r = clearColor?.r ?? 0;
        clearDict.g = clearColor?.g ?? 0;
        clearDict.b = clearColor?.b ?? 0;
        clearDict.a = clearColor?.a ?? 0;
      }
      let att = colorAttachments[index];
      if (!att) {
        att = {
          view: sampleCount > 1 ? this._multisampledColorViews[index] : resolveTarget,
          loadOp: "load",
          storeOp: "store"
        };
        colorAttachments[index] = att;
      }
      att.view = sampleCount > 1 ? this._multisampledColorViews[index] : resolveTarget;
      att.resolveTarget = sampleCount > 1 ? resolveTarget : undefined;
      att.clearValue = clearDict;
      att.loadOp = clearColorAttachment ? "clear" : "load";
      att.storeOp = "store";
    }

    const targetInternal = target as RenderTargetInternal;
    const depth = targetInternal._depth;
    let depthStencilAttachment: GPURenderPassDepthStencilAttachment | undefined;
    if (depth !== null) {
      let view = this._ownedDepthView;
      if (!view) {
        view = this._depthViewCache.get(viewKey);
        if (!view) {
          view = ((depth as TextureInternal)._platformTexture as WebGPUTexture)._gpuTexture.createView(
            this._viewDescriptor(depth as Texture)
          );
          this._depthViewCache.set(viewKey, view);
        }
      }
      const depthFormat = targetInternal._depthFormat;
      const hasStencil =
        depthFormat === TextureFormat.Stencil ||
        depthFormat === TextureFormat.DepthStencil ||
        depthFormat === TextureFormat.Depth24Stencil8 ||
        depthFormat === TextureFormat.Depth32Stencil8;
      const dAtt = this._depthAttachment;
      dAtt.view = view;
      dAtt.depthClearValue = clearDepth && depthFormat !== TextureFormat.Stencil ? 1 : undefined;
      dAtt.depthLoadOp = depthFormat === TextureFormat.Stencil ? undefined : clearDepth ? "clear" : "load";
      dAtt.depthStoreOp = depthFormat === TextureFormat.Stencil ? undefined : "store";
      dAtt.stencilClearValue = clearStencil ? 0 : undefined;
      dAtt.stencilLoadOp = hasStencil ? (clearStencil ? "clear" : "load") : undefined;
      dAtt.stencilStoreOp = hasStencil ? "store" : undefined;
      depthStencilAttachment = dAtt;
    }

    const desc = this._passDescriptor;
    desc.depthStencilAttachment = depthStencilAttachment;
    desc.timestampWrites = undefined;
    desc.label = undefined;
    return desc;
  }

  private _viewDescriptor(texture: Texture): GPUTextureViewDescriptor {
    const isCube = texture instanceof TextureCube;
    return {
      dimension: "2d",
      baseMipLevel: this._mipLevel,
      mipLevelCount: 1,
      baseArrayLayer: isCube ? (this._faceIndex ?? 0) : 0,
      arrayLayerCount: 1
    };
  }
}

type TextureInternal = Texture & {
  _platformTexture: WebGPUTexture;
};

type RenderTargetInternal = RenderTarget & {
  _depth: Texture | TextureFormat | null;
  _depthFormat: TextureFormat | null;
};
