import { CameraClearFlags } from "@galacean/engine-core";
import { Color, Vector4 } from "@galacean/engine-math";
import type { WebGPURenderCommands } from "./WebGPUDeferredPass";
import type { WebGPUGraphicDevice } from "./WebGPUGraphicDevice";

const triangle = `
@vertex fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 1.0, 1.0);
}`;

const PARAM_SLOTS = 64;
const PARAM_FRAMES_IN_FLIGHT = 3;

/** Backend attachment operations that need a raster pass, including scissored clears. */
export class WebGPUAttachmentOps {
  private readonly _pipelines = new Map<string, GPURenderPipeline>();
  private readonly _clearColor = new Float32Array(4);
  private readonly _copyParams = new Float32Array(4);
  private readonly _dynOffset = new Uint32Array(1);
  private readonly _paramBuffers: (GPUBuffer | undefined)[] = [undefined, undefined, undefined];
  private _paramStride = 256;
  private _paramCapacity = PARAM_SLOTS;
  private _paramSlot = 0;
  private _paramSubmission = -1;
  private _clearBindGroupLayout?: GPUBindGroupLayout;
  private _clearPipelineLayout?: GPUPipelineLayout;
  private readonly _clearBindGroups: (GPUBindGroup | undefined)[] = [undefined, undefined, undefined];
  private readonly _copyBindGroupLayouts = new Map<string, GPUBindGroupLayout>();
  private readonly _copyPipelineLayouts = new Map<string, GPUPipelineLayout>();
  private _copyBindGroups = new WeakMap<GPUTexture, Map<string, GPUBindGroup>>();
  private _destViews = new WeakMap<GPUTexture, Map<string, GPUTextureView>>();

  constructor(public deviceOwner: WebGPUGraphicDevice) {}

  private _ensureParamSlot(data: Float32Array): { buffer: GPUBuffer; offset: number; frameIndex: number } {
    const device = this.deviceOwner.device;
    const serial = this.deviceOwner.submissionSerial;
    const frameIndex = serial % PARAM_FRAMES_IN_FLIGHT;
    if (this._paramSubmission !== serial) {
      this._paramSubmission = serial;
      this._paramSlot = 0;
    }
    this._paramStride = Math.max(16, this.deviceOwner.uniformBufferOffsetAlignment);
    if (this._paramSlot >= this._paramCapacity) {
      this._paramCapacity *= 2;
      this._paramSlot = 0;
    }
    const requiredBytes = this._paramCapacity * this._paramStride;
    let buf = this._paramBuffers[frameIndex];
    if (!buf || buf.size < requiredBytes) {
      if (buf) {
        this.deviceOwner._retireBuffer(buf);
      }
      buf = device.createBuffer({
        label: "Galacean attachment ops params",
        size: requiredBytes,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this._paramBuffers[frameIndex] = buf;
      this._clearBindGroups[frameIndex] = undefined;
      this._copyBindGroups = new WeakMap();
    }
    const offset = this._paramSlot * this._paramStride;
    this._paramSlot++;
    device.queue.writeBuffer(buf, offset, data);
    return { buffer: buf, offset, frameIndex };
  }

  private _getClearLayout(): { bindGroupLayout: GPUBindGroupLayout; pipelineLayout: GPUPipelineLayout } {
    const device = this.deviceOwner.device;
    if (!this._clearBindGroupLayout) {
      this._clearBindGroupLayout = device.createBindGroupLayout({
        label: "Galacean clear bind group layout",
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 16 }
          }
        ]
      });
      this._clearPipelineLayout = device.createPipelineLayout({
        label: "Galacean clear pipeline layout",
        bindGroupLayouts: [this._clearBindGroupLayout]
      });
    }
    return { bindGroupLayout: this._clearBindGroupLayout, pipelineLayout: this._clearPipelineLayout! };
  }

  private _getCopyLayout(
    sampleType: GPUTextureSampleType,
    multisampled: boolean
  ): { bindGroupLayout: GPUBindGroupLayout; pipelineLayout: GPUPipelineLayout } {
    const key = `${sampleType}/${multisampled ? 1 : 0}`;
    let bindGroupLayout = this._copyBindGroupLayouts.get(key);
    let pipelineLayout = this._copyPipelineLayouts.get(key);
    if (!bindGroupLayout || !pipelineLayout) {
      const device = this.deviceOwner.device;
      bindGroupLayout = device.createBindGroupLayout({
        label: `Galacean copy layout ${key}`,
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.FRAGMENT,
            texture: { sampleType, viewDimension: "2d", multisampled }
          },
          {
            binding: 1,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 16 }
          }
        ]
      });
      pipelineLayout = device.createPipelineLayout({
        label: `Galacean copy pipeline layout ${key}`,
        bindGroupLayouts: [bindGroupLayout]
      });
      this._copyBindGroupLayouts.set(key, bindGroupLayout);
      this._copyPipelineLayouts.set(key, pipelineLayout);
    }
    return { bindGroupLayout, pipelineLayout };
  }

  private _getDestView(texture: GPUTexture, mip: number, layer: number): GPUTextureView {
    let map = this._destViews.get(texture);
    if (!map) {
      map = new Map();
      this._destViews.set(texture, map);
    }
    const key = `${mip}/${layer}`;
    let view = map.get(key);
    if (!view) {
      view = texture.createView({
        dimension: "2d",
        baseMipLevel: mip,
        mipLevelCount: 1,
        baseArrayLayer: layer,
        arrayLayerCount: 1
      });
      map.set(key, view);
    }
    return view;
  }

  clear(
    pass: WebGPURenderCommands,
    target: ReturnType<WebGPUGraphicDevice["_getAttachmentState"]>,
    rect: Vector4,
    flags: CameraClearFlags,
    color: Color
  ): void {
    const device = this.deviceOwner.device;
    const key = "clear/" + target.key + "/" + flags;
    const hasColor = target.colorFormats.length > 0;
    let pipeline = this._pipelines.get(key);
    if (!pipeline) {
      const fields = target.colorFormats.map(
        (f, i) => "@location(" + i + ") c" + i + ": " + WebGPUAttachmentOps._colorType(f)
      );
      const body = fields.length
        ? "struct Output {" +
          fields.join(",") +
          "} @fragment fn fragmentMain() -> Output { return Output(" +
          target.colorFormats.map((f) => WebGPUAttachmentOps._colorType(f) + "(clearColor)").join(",") +
          "); }"
        : "@fragment fn fragmentMain() {}";
      const module = device.createShaderModule({
        code: triangle + (hasColor ? "\n@group(0) @binding(0) var<uniform> clearColor: vec4f;\n" : "\n") + body
      });
      const depth = target.depthStencilFormat;
      const stencil = depth?.includes("stencil") && !!(flags & CameraClearFlags.Stencil);
      const face: GPUStencilFaceState = stencil ? { compare: "always", passOp: "replace" } : {};
      const layout = hasColor ? this._getClearLayout().pipelineLayout : "auto";
      pipeline = device.createRenderPipeline({
        layout,
        vertex: { module, entryPoint: "vertexMain" },
        fragment: {
          module,
          entryPoint: "fragmentMain",
          targets: target.colorFormats.map((format) => ({
            format,
            writeMask: flags & CameraClearFlags.Color ? GPUColorWrite.ALL : 0
          }))
        },
        depthStencil: depth
          ? {
              format: depth,
              depthCompare: "always",
              depthWriteEnabled: depth !== "stencil8" && !!(flags & CameraClearFlags.Depth),
              stencilFront: face,
              stencilBack: face,
              stencilWriteMask: stencil ? 0xff : 0
            }
          : undefined,
        multisample: { count: target.sampleCount }
      });
      this._pipelines.set(key, pipeline);
    }
    pass.setScissorRect(rect.x, rect.y, rect.z, rect.w);
    pass.setViewport(rect.x, rect.y, rect.z, rect.w, 0, 1);
    pass.setStencilReference(0);
    pass.setPipeline(pipeline);
    if (hasColor) {
      this._clearColor[0] = color.r;
      this._clearColor[1] = color.g;
      this._clearColor[2] = color.b;
      this._clearColor[3] = color.a;
      const { buffer, offset, frameIndex } = this._ensureParamSlot(this._clearColor);
      let clearBG = this._clearBindGroups[frameIndex];
      if (!clearBG) {
        clearBG = device.createBindGroup({
          layout: this._getClearLayout().bindGroupLayout,
          entries: [{ binding: 0, resource: { buffer, size: 16 } }]
        });
        this._clearBindGroups[frameIndex] = clearBG;
      }
      this._dynOffset[0] = offset;
      pass.setBindGroup(0, clearBG, this._dynOffset, 0, 1);
    }
    pass.draw(3);
  }

  copyColor(
    source: GPUTexture,
    destination: GPUTexture,
    viewport: Vector4,
    sourceView?: GPUTextureViewDescriptor,
    destinationView?: GPUTextureViewDescriptor
  ): void {
    const mip = sourceView?.baseMipLevel ?? 0,
      layer = sourceView?.baseArrayLayer ?? 0;
    const destMip = destinationView?.baseMipLevel ?? 0,
      destLayer = destinationView?.baseArrayLayer ?? 0;
    const x = Math.floor(viewport.x * Math.max(1, source.width >> mip));
    const y = Math.floor(viewport.y * Math.max(1, source.height >> mip));
    if (
      source.format === destination.format &&
      source.sampleCount === 1 &&
      destination.sampleCount === 1 &&
      source.usage & GPUTextureUsage.COPY_SRC &&
      destination.usage & GPUTextureUsage.COPY_DST
    ) {
      this.deviceOwner
        ._getCommandEncoder()
        .copyTextureToTexture(
          { texture: source, origin: [x, y, layer], mipLevel: mip },
          { texture: destination, origin: [0, 0, destLayer], mipLevel: destMip },
          [Math.max(1, destination.width >> destMip), Math.max(1, destination.height >> destMip)]
        );
      return;
    }
    this._copyAspect(source, destination, x, y, "all", 0, destMip, destLayer, sourceView);
  }

  copyDepth(
    source: GPUTexture,
    destination: GPUTexture,
    viewport: Vector4,
    flags: CameraClearFlags,
    destinationMip = 0,
    destinationLayer = 0,
    sourceView?: GPUTextureViewDescriptor,
    destinationRect?: Vector4
  ): void {
    const mip = sourceView?.baseMipLevel ?? 0;
    const layer = sourceView?.baseArrayLayer ?? 0;
    const srcW = Math.max(1, source.width >> mip);
    const srcH = Math.max(1, source.height >> mip);
    const dstW = Math.max(1, destination.width >> destinationMip);
    const dstH = Math.max(1, destination.height >> destinationMip);
    const x = Math.floor(viewport.x * srcW);
    const y = Math.floor(viewport.y * srcH);

    // Fast path: full-mip single-sample matching depth/stencil format copies via native hardware DMA (0 RenderPasses).
    if (
      !destinationRect &&
      x === 0 &&
      y === 0 &&
      srcW === dstW &&
      srcH === dstH &&
      source.format === destination.format &&
      source.sampleCount === 1 &&
      destination.sampleCount === 1 &&
      (flags & CameraClearFlags.Depth) === 0 &&
      source.usage & GPUTextureUsage.COPY_SRC &&
      destination.usage & GPUTextureUsage.COPY_DST
    ) {
      this.deviceOwner
        ._getCommandEncoder()
        .copyTextureToTexture(
          { texture: source, origin: [0, 0, layer], mipLevel: mip },
          { texture: destination, origin: [0, 0, destinationLayer], mipLevel: destinationMip },
          [dstW, dstH, 1]
        );
      return;
    }

    if (
      !(flags & CameraClearFlags.Depth) &&
      source.format.startsWith("depth") &&
      destination.format.startsWith("depth")
    ) {
      this._copyAspect(
        source,
        destination,
        x,
        y,
        "depth-only",
        0,
        destinationMip,
        destinationLayer,
        sourceView,
        destinationRect
      );
    }
    if (
      !(flags & CameraClearFlags.Stencil) &&
      source.format.includes("stencil") &&
      destination.format.includes("stencil")
    ) {
      // Seed each destination stencil bit from the selected source sample.
      for (let bit = 1; bit <= 128; bit *= 2)
        this._copyAspect(
          source,
          destination,
          x,
          y,
          "stencil-only",
          bit,
          destinationMip,
          destinationLayer,
          sourceView,
          destinationRect
        );
    }
  }

  private _copyAspect(
    source: GPUTexture,
    destination: GPUTexture,
    x: number,
    y: number,
    aspect: GPUTextureAspect,
    bit = 0,
    destinationMip = 0,
    destinationLayer = 0,
    sourceView?: GPUTextureViewDescriptor,
    destinationRect?: Vector4
  ): void {
    const device = this.deviceOwner.device;
    const color = aspect === "all",
      stencil = aspect === "stencil-only";
    const sampleType: GPUTextureSampleType = color
      ? source.format.endsWith("uint")
        ? "uint"
        : source.format.endsWith("sint")
          ? "sint"
          : "unfilterable-float"
      : stencil
        ? "uint"
        : "depth";
    const multisampled = source.sampleCount > 1;
    const { bindGroupLayout, pipelineLayout } = this._getCopyLayout(sampleType, multisampled);
    const key = [
      "copy",
      source.format,
      destination.format,
      aspect,
      source.sampleCount,
      destination.sampleCount,
      bit
    ].join("/");
    let pipeline = this._pipelines.get(key);
    if (!pipeline) {
      const texType = color
        ? source.format.endsWith("uint")
          ? "u32"
          : source.format.endsWith("sint")
            ? "i32"
            : "f32"
        : stencil
          ? "u32"
          : undefined;
      const tex =
        (texType ? "texture_" : "texture_depth_") +
        (multisampled ? "multisampled_" : "") +
        "2d" +
        (texType ? "<" + texType + ">" : "");
      const result = color
        ? "@location(0) " + WebGPUAttachmentOps._colorType(destination.format)
        : "@builtin(frag_depth) f32";
      const frag = stencil
        ? "{ if ((textureLoad(image,vec2i(floor(p.xy*transform.xy+transform.zw)),0).r & " +
          bit +
          "u) == 0u) { discard; } }"
        : "-> " + result + " { return textureLoad(image,vec2i(floor(p.xy*transform.xy+transform.zw)),0); }";
      const module = device.createShaderModule({
        code:
          triangle +
          "\n@group(0) @binding(0) var image:" +
          tex +
          "; @group(0) @binding(1) var<uniform> transform: vec4f; @fragment fn frag(@builtin(position) p:vec4f) " +
          frag
      });
      const face: GPUStencilFaceState = stencil ? { compare: "always", passOp: "replace" } : {};
      pipeline = device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: { module, entryPoint: "vertexMain" },
        fragment: { module, entryPoint: "frag", targets: color ? [{ format: destination.format }] : [] },
        depthStencil: color
          ? undefined
          : {
              format: destination.format,
              depthCompare: "always",
              depthWriteEnabled: !stencil,
              stencilFront: face,
              stencilBack: face,
              stencilWriteMask: bit
            },
        multisample: { count: destination.sampleCount }
      });
      this._pipelines.set(key, pipeline);
    }
    const mip = sourceView?.baseMipLevel ?? 0;
    const layer = sourceView?.baseArrayLayer ?? 0;
    const sx = destinationRect ? Math.max(1, source.width >> mip) / destinationRect.z : 1;
    const sy = destinationRect ? Math.max(1, source.height >> mip) / destinationRect.w : 1;
    this._copyParams[0] = sx;
    this._copyParams[1] = sy;
    this._copyParams[2] = x - (destinationRect?.x ?? 0) * sx;
    this._copyParams[3] = y - (destinationRect?.y ?? 0) * sy;
    const { buffer: params, offset, frameIndex } = this._ensureParamSlot(this._copyParams);

    const view = this._getDestView(destination, destinationMip, destinationLayer);
    const fullOverwrite = !destinationRect;
    const ds: GPURenderPassDepthStencilAttachment = { view };
    if (destination.format.startsWith("depth")) {
      Object.assign(ds, {
        depthLoadOp: !stencil && fullOverwrite ? "clear" : "load",
        depthClearValue: 1,
        depthStoreOp: "store"
      });
    }
    if (destination.format.includes("stencil")) {
      Object.assign(ds, {
        stencilLoadOp: stencil && bit === 1 && fullOverwrite ? "clear" : "load",
        stencilClearValue: 0,
        stencilStoreOp: "store"
      });
    }
    const pass = this.deviceOwner._getCommandEncoder().beginRenderPass({
      label: color ? "Galacean copy color" : stencil ? "Galacean copy stencil" : "Galacean copy depth",
      colorAttachments: color
        ? [{ view, loadOp: fullOverwrite ? "clear" : "load", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }]
        : [],
      depthStencilAttachment: color ? undefined : ds
    });
    pass.setPipeline(pipeline);

    let bgMap = this._copyBindGroups.get(source);
    if (!bgMap) {
      bgMap = new Map();
      this._copyBindGroups.set(source, bgMap);
    }
    const bgKey = `${frameIndex}/${aspect}/${mip}/${layer}/${sampleType}/${multisampled ? 1 : 0}`;
    let bindGroup = bgMap.get(bgKey);
    if (!bindGroup) {
      bindGroup = device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          {
            binding: 0,
            resource: source.createView({
              aspect,
              dimension: "2d",
              baseMipLevel: mip,
              baseArrayLayer: layer,
              mipLevelCount: 1,
              arrayLayerCount: 1
            })
          },
          { binding: 1, resource: { buffer: params, size: 16 } }
        ]
      });
      bgMap.set(bgKey, bindGroup);
    }
    this._dynOffset[0] = offset;
    pass.setBindGroup(0, bindGroup, this._dynOffset, 0, 1);
    if (destinationRect) {
      pass.setViewport(destinationRect.x, destinationRect.y, destinationRect.z, destinationRect.w, 0, 1);
      pass.setScissorRect(destinationRect.x, destinationRect.y, destinationRect.z, destinationRect.w);
    }
    if (stencil) pass.setStencilReference(bit);
    pass.draw(3);
    pass.end();
  }

  private static _colorType(format: GPUTextureFormat): string {
    return format.endsWith("uint") ? "vec4u" : format.endsWith("sint") ? "vec4i" : "vec4f";
  }

  destroy(): void {
    this._pipelines.clear();
    this._copyBindGroupLayouts.clear();
    this._copyPipelineLayouts.clear();
    this._clearBindGroups.fill(undefined);
    this._clearBindGroupLayout = undefined;
    this._clearPipelineLayout = undefined;
    this._copyBindGroups = new WeakMap();
    this._destViews = new WeakMap();
    for (let i = 0; i < this._paramBuffers.length; i++) {
      this._paramBuffers[i]?.destroy();
      this._paramBuffers[i] = undefined;
    }
    this._paramCapacity = PARAM_SLOTS;
  }
}
