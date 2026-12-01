import {
  BlendFactor,
  BlendOperation,
  Buffer,
  CompareFunction,
  CullMode,
  Engine,
  IPlatformShaderProgram,
  IPlatformShaderSource,
  IPlatformUniform,
  RenderStateElementKey,
  ShaderProperty,
  StencilOperation,
  SubPrimitive,
  Texture
} from "@galacean/engine-core";
import type {
  IWebGPUShaderReflection,
  IWebGPUShaderStorageBuffer,
  IWebGPUShaderStorageTexture,
  IWebGPUShaderUniformBlock,
  IWebGPUShaderTexture
} from "@galacean/engine-design";
import type { WebGPUBuffer } from "./WebGPUBuffer";
import type { WebGPUGraphicDevice } from "./WebGPUGraphicDevice";
import type { RenderDrawCommands } from "./WebGPUDrawBundles";
import { WebGPUPrimitive } from "./WebGPUPrimitive";
import type { Primitive, RenderTarget, RenderState } from "@galacean/engine-core";
import type { WebGPURenderTarget } from "./WebGPURenderTarget";
import { WebGPUTextureArrayCache } from "./WebGPUTextureArrayCache";
import type { WebGPUTexture } from "./WebGPUTexture";

interface BlockBinding {
  layout: IWebGPUShaderUniformBlock;
  point: number;
  dynamic: boolean;
}
interface TextureBinding {
  layout: IWebGPUShaderTexture;
  value?: Texture;
}
interface SamplerBinding {
  binding: number;
  type: GPUSamplerBindingType;
  slots: TextureBinding[];
  layout: GPUBindGroupLayoutEntry;
}
interface ViewBinding {
  layout: IWebGPUShaderTexture;
  slots: TextureBinding[];
  entry: GPUBindGroupLayoutEntry;
  cache?: WebGPUTextureArrayCache;
  layers: WebGPUTexture[];
  view?: GPUTextureView;
}
interface StorageBufferBinding {
  layout: IWebGPUShaderStorageBuffer;
  value?: Buffer;
}
interface StorageTextureBinding {
  layout: IWebGPUShaderStorageTexture;
  value?: Texture;
}
interface RecentBindGroup {
  resources: (GPUBuffer | GPUTextureView | GPUSampler)[];
  bufferOffsets: number[];
  group: GPUBindGroup;
}
interface GroupBindings {
  views: ViewBinding[];
  index: number;
  lastBuffer?: GPUBuffer;
  samplers: SamplerBinding[];
  blocks: BlockBinding[];
  textures: TextureBinding[];
  storageBuffers: StorageBufferBinding[];
  storageTextures: StorageTextureBinding[];
  offsets: Uint32Array;
  entries: GPUBindGroupEntry[];
  bufferBindings: GPUBufferBinding[];
  resources: (GPUBuffer | GPUTextureView | GPUSampler | undefined)[];
  bufferOffsets: number[];
  cached?: GPUBindGroup;
  byBuffer?: WeakMap<GPUBuffer, GPUBindGroup>;
  recent?: RecentBindGroup[];
}

/** Device modules and bind group layouts for one selected shader variant. */
export class WebGPUShaderProgram implements IPlatformShaderProgram {
  private static _counter = 0;
  readonly id = WebGPUShaderProgram._counter++;
  readonly attributeLocation: Record<string, number> = Object.create(null);
  private _destroyed = false;
  get isValid(): boolean {
    return !this._destroyed;
  }
  readonly uniforms: IPlatformUniform[] = [];
  readonly uniformBlockIds: number[] = [];
  readonly _groupLayouts: (GPUBindGroupLayout | null)[] = [];
  readonly reflection: IWebGPUShaderReflection;
  private readonly _groups: GroupBindings[] = [];
  private readonly _packed: ViewBinding[] = [];
  private readonly _pipelines = new Map<string, GPURenderPipeline>();
  private readonly _states: {
    vertex: number;
    target: string;
    primitive: number;
    blend: number;
    front: number;
    back: number;
    masks: number;
    bias: number;
    slope: number;
    pipeline: GPURenderPipeline;
  }[] = [];
  private readonly _pendingPipelines = new Map<string, Promise<void>>();
  private readonly _pipelineLayout: GPUPipelineLayout;
  private readonly _vertexModule: GPUShaderModule;
  private readonly _fragmentModule: GPUShaderModule;

  constructor(
    private readonly _graphicDevice: WebGPUGraphicDevice,
    engine: Engine,
    readonly _source: IPlatformShaderSource
  ) {
    if (!_source.reflection) throw new Error("WebGPU shader requires compiled resource reflection.");
    this.reflection = _source.reflection;
    const { device } = _graphicDevice;
    this._vertexModule = device.createShaderModule({ label: "Galacean vertex", code: _source.vertexSource });
    this._fragmentModule = device.createShaderModule({ label: "Galacean fragment", code: _source.fragmentSource });
    for (const input of this.reflection.vertexInputs) this.attributeLocation[input.name] = input.location;
    const arrays = new Map<string, { slots: TextureBinding[]; defaults: Texture[] }>();
    let dynamicLeft =
      device.limits.maxDynamicUniformBuffersPerPipelineLayout - (_source.feedbackVaryings?.length ? 1 : 0);
    for (let group = 0; group < 4; group++) {
      const entries: GPUBindGroupLayoutEntry[] = [];
      const blocks: BlockBinding[] = [];
      const textures: TextureBinding[] = [];
      const storageBuffers: StorageBufferBinding[] = [];
      const storageTextures: StorageTextureBinding[] = [];
      const samplers = new Map<number, SamplerBinding>();
      const views = new Map<number, ViewBinding>();
      let dynamicCount = 0;
      for (const layout of this.reflection.uniformBlocks
        .filter((b) => b.group === group)
        .sort((a, b) => a.binding - b.binding)) {
        const dynamic = dynamicLeft > 0;
        if (dynamic) {
          dynamicLeft--;
          dynamicCount++;
        }
        blocks.push({ layout, point: layout.physicalBinding, dynamic });
        entries.push({
          binding: layout.binding,
          visibility: this._visibility(layout.visibility),
          buffer: { type: "uniform", hasDynamicOffset: dynamic, minBindingSize: layout.byteLength }
        });
      }
      for (const layout of this.reflection.textures) {
        if (layout.group !== group) continue;
        const res = engine._basicResources;
        const fallback =
          layout.viewDimension === "cube"
            ? res.whiteTextureCube
            : layout.viewDimension === "2d-array" && layout.arrayLayer === undefined
              ? res.whiteTexture2DArray
              : layout.sampleType === "uint"
                ? res.uintWhiteTexture2D
                : res.whiteTexture2D;
        const slot: TextureBinding = { layout, value: fallback };
        textures.push(slot);
        const index = layout.arrayIndex;
        if (index === undefined) {
          this.uniforms.push({
            name: layout.name,
            propertyId: ShaderProperty.getByName(layout.name)._uniqueId,
            isTexture: true,
            textureDefault: fallback,
            apply(value) {
              slot.value = value as Texture;
            }
          });
        } else {
          let array = arrays.get(layout.name);
          if (!array) {
            array = { slots: [], defaults: [] };
            arrays.set(layout.name, array);
            const { slots, defaults } = array;
            this.uniforms.push({
              name: layout.name,
              propertyId: ShaderProperty.getByName(layout.name)._uniqueId,
              isTexture: true,
              textureDefault: defaults,
              apply(value) {
                const input = value as Texture[];
                for (let i = 0; i < slots.length; i++)
                  if (slots[i]) slots[i].value = input?.[i] && !input[i].destroyed ? input[i] : defaults[i];
              }
            });
          }
          array.slots[index] = slot;
          array.defaults[index] = fallback;
        }
        const visibility = this._visibility(layout.visibility);
        let view = views.get(layout.textureBinding);
        if (!view) {
          const entry = {
            binding: layout.textureBinding,
            visibility,
            texture: { sampleType: layout.sampleType, viewDimension: layout.viewDimension }
          };
          view = { layout, slots: [], entry, layers: [] };
          if (layout.arrayLayer !== undefined) {
            view.cache = new WebGPUTextureArrayCache(_graphicDevice);
            this._packed.push(view);
          }
          entries.push(entry);
          views.set(layout.textureBinding, view);
        } else if (view.layout.sampleType !== layout.sampleType || view.layout.viewDimension !== layout.viewDimension) {
          throw new Error("Incompatible texture interfaces share binding " + layout.textureBinding);
        }
        view.entry.visibility |= visibility;
        view.slots.push(slot);
        if (layout.samplerBinding !== undefined) {
          const type = layout.samplerType ?? "filtering";
          const visibility = this._visibility(layout.samplerVisibility ?? layout.visibility);
          let sampler = samplers.get(layout.samplerBinding);
          if (!sampler) {
            const entry = { binding: layout.samplerBinding, visibility, sampler: { type } };
            sampler = { binding: layout.samplerBinding, type, slots: [], layout: entry };
            samplers.set(layout.samplerBinding, sampler);
            entries.push(entry);
          } else if (sampler.type !== type) {
            throw new Error("Incompatible shared shader sampler at binding " + layout.samplerBinding);
          }
          sampler.layout.visibility |= visibility;
          sampler.slots.push(slot);
        }
      }
      if (this.reflection.storageBuffers) {
        for (const layout of this.reflection.storageBuffers) {
          if (layout.group !== group) continue;
          const slot: StorageBufferBinding = { layout };
          storageBuffers.push(slot);
          this.uniforms.push({
            name: layout.name,
            propertyId: ShaderProperty.getByName(layout.name)._uniqueId,
            isTexture: false,
            apply(value) {
              slot.value = value as Buffer;
            }
          });
          entries.push({
            binding: layout.binding,
            visibility: this._visibility(layout.visibility),
            buffer: { type: layout.access === "read" ? "read-only-storage" : "storage" }
          });
        }
      }
      if (this.reflection.storageTextures) {
        for (const layout of this.reflection.storageTextures) {
          if (layout.group !== group) continue;
          const slot: StorageTextureBinding = { layout };
          storageTextures.push(slot);
          this.uniforms.push({
            name: layout.name,
            propertyId: ShaderProperty.getByName(layout.name)._uniqueId,
            isTexture: true,
            apply(value) {
              slot.value = value as Texture;
            }
          });
          entries.push({
            binding: layout.binding,
            visibility: this._visibility(layout.visibility),
            storageTexture: {
              access: layout.access,
              format: layout.format as GPUTextureFormat,
              viewDimension: layout.viewDimension
            }
          });
        }
      }
      if (!entries.length) {
        this._groupLayouts.push(null);
        continue;
      }
      const singleDynamic =
        dynamicCount === 1 &&
        blocks.length === 1 &&
        !textures.length &&
        !storageBuffers.length &&
        !storageTextures.length;
      const viewList = Array.from(views.values());
      const samplerList = Array.from(samplers.values());
      const totalEntries =
        blocks.length + viewList.length + samplerList.length + storageBuffers.length + storageTextures.length;
      const groupEntries: GPUBindGroupEntry[] = new Array(totalEntries);
      const bufferBindings: GPUBufferBinding[] = new Array(blocks.length + storageBuffers.length);
      let ei = 0;
      let bi = 0;
      for (let j = 0; j < blocks.length; j++) {
        const bb: GPUBufferBinding = {
          buffer: undefined as unknown as GPUBuffer,
          offset: 0,
          size: blocks[j].layout.byteLength
        };
        bufferBindings[bi++] = bb;
        groupEntries[ei++] = { binding: blocks[j].layout.binding, resource: bb };
      }
      for (let j = 0; j < viewList.length; j++) {
        groupEntries[ei++] = {
          binding: viewList[j].layout.textureBinding,
          resource: undefined as unknown as GPUTextureView
        };
      }
      for (let j = 0; j < samplerList.length; j++) {
        groupEntries[ei++] = { binding: samplerList[j].binding, resource: undefined as unknown as GPUSampler };
      }
      for (let j = 0; j < storageBuffers.length; j++) {
        const bb: GPUBufferBinding = { buffer: undefined as unknown as GPUBuffer };
        bufferBindings[bi++] = bb;
        groupEntries[ei++] = { binding: storageBuffers[j].layout.binding, resource: bb };
      }
      for (let j = 0; j < storageTextures.length; j++) {
        groupEntries[ei++] = {
          binding: storageTextures[j].layout.binding,
          resource: undefined as unknown as GPUTextureView
        };
      }
      this._groups.push({
        blocks,
        textures,
        storageBuffers,
        storageTextures,
        views: viewList,
        index: group,
        samplers: samplerList,
        offsets: new Uint32Array(dynamicCount),
        entries: groupEntries,
        bufferBindings,
        resources: new Array(totalEntries),
        bufferOffsets: new Array(blocks.length).fill(0),
        byBuffer: singleDynamic ? new WeakMap() : undefined,
        recent: singleDynamic ? undefined : []
      });
      this._groupLayouts.push(device.createBindGroupLayout({ entries }));
    }
    // Some WebKit drivers count trailing null slots when validating a draw.
    // Keep the full slot map for feedback kernels, which append storage resources at group 3.
    const lastGroup = this._groups[this._groups.length - 1];
    this._pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: this._groupLayouts.slice(0, lastGroup ? lastGroup.index + 1 : 0)
    });
  }

  bind(): boolean {
    if (this._graphicDevice._currentBindShaderProgram === this) return false;
    this._graphicDevice._currentBindShaderProgram = this;
    return true;
  }
  bindUniformBlock(name: string, binding: number): boolean {
    for (const group of this._groups)
      for (const block of group.blocks) {
        if (block.layout.bindingName === name) {
          block.point = binding;
          return true;
        }
      }
    return false;
  }
  destroy(): void {
    this._destroyed = true;
    if (this._graphicDevice._currentBindShaderProgram === this) this._graphicDevice._currentBindShaderProgram = null;
    this._pipelines.clear();
    this._states.length = 0;
    this._groups.length = 0;
    this._groupLayouts.length = 0;
    this.uniforms.length = 0;
    this._pendingPipelines.clear();
    for (const binding of this._packed) binding.cache!.destroy();
    this._packed.length = 0;
  }

  _prepareTextures(): void {
    const packed = this._packed;
    for (let i = 0; i < packed.length; i++) {
      const binding = packed[i],
        layers = binding.layers,
        slots = binding.slots;
      layers.length = 0;
      for (let j = 0; j < slots.length; j++) {
        const slot = slots[j],
          layer = slot.layout.arrayLayer!;
        const texture = slot.value?._platformTexture as WebGPUTexture | undefined;
        if (!texture) throw new Error("Missing texture array source " + slot.layout.name);
        if (layers[layer] && layers[layer] !== texture)
          throw new Error("Different textures assigned to the same physical array layer.");
        layers[layer] = texture;
      }
      binding.view = binding.cache!.get(layers);
    }
  }

  draw(primitive: WebGPUPrimitive, subPrimitive: SubPrimitive): void {
    const vertexState = primitive._getVertexState(this.reflection.vertexInputs);
    const pipeline = this._drawPipeline(primitive, subPrimitive, vertexState);
    const indexBuffer = primitive._prepareIndexBuffer(subPrimitive, vertexState);
    if (this._packed.length) this._prepareTextures();
    const pass = this._graphicDevice._getRenderPass();
    this._graphicDevice._applyDynamicState(pass);
    const commands = this._graphicDevice._drawCommands(pass);
    this._graphicDevice._setRenderPipeline(commands, pipeline);
    this._bindGroups(commands);
    primitive._encodeDraw(commands, subPrimitive, vertexState, indexBuffer);
  }

  _bindGroups(pass: GPUComputePassEncoder | RenderDrawCommands, count = 4): void {
    for (let slot = 0; slot < this._groups.length; slot++) {
      const group = this._groups[slot];
      const index = group.index;
      if (index >= count) break;
      if (group.byBuffer) {
        const { point, layout } = group.blocks[0];
        const range = this._graphicDevice.uniformRanges[point];
        if (!range || range.size < layout.byteLength)
          throw new Error("Missing uniform buffer range for " + layout.bindingName);
        if (range.buffer) range.buffer._markUsed(range.offset, layout.byteLength);
        const buffer = range.gpuBuffer;
        let native = group.lastBuffer === buffer ? group.cached : group.byBuffer.get(buffer);
        if (!native) {
          native = this._graphicDevice.device.createBindGroup({
            layout: this._groupLayouts[index]!,
            entries: [{ binding: layout.binding, resource: { buffer, size: layout.byteLength } }]
          });
          group.byBuffer.set(buffer, native);
        }
        group.lastBuffer = buffer;
        group.cached = native;
        group.offsets[0] = range.offset;
        this._graphicDevice._setBindGroup(pass, index, native, group.offsets);
        continue;
      }
      let dirty = !group.cached,
        i = 0,
        bi = 0,
        d = 0;
      const gEntries = group.entries;
      const gBuffers = group.bufferBindings;
      const gResources = group.resources;
      const gBufOffsets = group.bufferOffsets;
      const uniformRanges = this._graphicDevice.uniformRanges;
      for (let j = 0; j < group.blocks.length; j++) {
        const { layout, point, dynamic } = group.blocks[j];
        const range = uniformRanges[point];
        if (!range || range.size < layout.byteLength)
          throw new Error("Missing uniform buffer range for " + layout.bindingName);
        if (range.buffer) range.buffer._markUsed(range.offset, layout.byteLength);
        const offset = dynamic ? 0 : range.offset;
        if (dynamic) group.offsets[d++] = range.offset;
        const gpuBuf = range.gpuBuffer;
        if (gResources[i] !== gpuBuf || gBufOffsets[j] !== offset) {
          const bb = gBuffers[bi];
          bb.buffer = gpuBuf;
          bb.offset = offset;
          gResources[i] = gpuBuf;
          gBufOffsets[j] = offset;
          dirty = true;
        }
        i++;
        bi++;
      }
      for (let j = 0; j < group.views.length; j++) {
        const item = group.views[j],
          { layout, slots } = item;
        const texture = slots[0].value?._platformTexture as WebGPUTexture;
        const view = item.view ?? texture?.sampleView(layout.sampleType) ?? this._graphicDevice._fallbackView(layout);
        if (!item.cache && slots.length > 1) {
          for (let k = 1; k < slots.length; k++)
            if (slots[k].value?._platformTexture !== texture) {
              throw new Error("Aliased WebGPU texture bindings require identical texture resources.");
            }
        }
        if (gResources[i] !== view) {
          gEntries[i].resource = view;
          gResources[i] = view;
          dirty = true;
        }
        i++;
      }
      for (let j = 0; j < group.samplers.length; j++) {
        const shared = group.samplers[j];
        const type = shared.type,
          slots = shared.slots;
        const first = slots[0].value?._platformTexture as WebGPUTexture | undefined;
        const sampler =
          first?.getSampler(type, slots[0].layout.arrayMipOffset, slots[0].layout.arrayMipCount) ??
          this._graphicDevice._fallbackSampler(type);
        if (slots.length > 1) {
          for (let k = 1; k < slots.length; k++) {
            const texture = slots[k].value?._platformTexture as WebGPUTexture | undefined;
            const candidate =
              texture?.getSampler(type, slots[k].layout.arrayMipOffset, slots[k].layout.arrayMipCount) ??
              this._graphicDevice._fallbackSampler(type);
            if (candidate !== sampler)
              throw new Error(
                "Shared WebGPU sampler binding " + shared.binding + " requires matching texture sampling state."
              );
          }
        }
        if (gResources[i] !== sampler) {
          gEntries[i].resource = sampler;
          gResources[i] = sampler;
          dirty = true;
        }
        i++;
      }
      for (let j = 0; j < group.storageBuffers.length; j++) {
        const slot = group.storageBuffers[j];
        const platform = slot.value?._platformBuffer as WebGPUBuffer | undefined;
        if (!platform) {
          throw new Error(
            `Missing storage buffer "${slot.layout.name}" for shader draw; bind it with shaderData.setBuffer("${slot.layout.name}", buffer).`
          );
        }
        if (slot.layout.access === "read_write") platform._markShaderWrite();
        platform._markUsed();
        const gpuBuf = platform._gpuBuffer;
        if (gResources[i] !== gpuBuf) {
          gBuffers[bi].buffer = gpuBuf;
          gResources[i] = gpuBuf;
          dirty = true;
        }
        i++;
        bi++;
      }
      for (let j = 0; j < group.storageTextures.length; j++) {
        const slot = group.storageTextures[j];
        const platform = slot.value?._platformTexture as WebGPUTexture | undefined;
        if (!platform) {
          throw new Error(
            `Missing storage texture "${slot.layout.name}" for shader draw; bind it with shaderData.setTexture("${slot.layout.name}", texture).`
          );
        }
        if (slot.layout.access !== "read-only") platform._invalidatePixels();
        const view = platform.storageView();
        if (gResources[i] !== view) {
          gEntries[i].resource = view;
          gResources[i] = view;
          dirty = true;
        }
        i++;
      }
      if (dirty) group.cached = this._resolveGroup(index, group);
      this._graphicDevice._setBindGroup(pass, index, group.cached!, group.offsets);
    }
  }

  private _resolveGroup(index: number, group: GroupBindings): GPUBindGroup {
    const recent = group.recent;
    const resources = group.resources;
    const bufOffsets = group.bufferOffsets;
    const resLen = resources.length;
    const offLen = bufOffsets.length;
    if (recent) {
      for (let i = recent.length - 1; i >= 0; i--) {
        const entry = recent[i];
        const er = entry.resources;
        let same = true;
        for (let j = 0; j < resLen; j++) {
          if (er[j] !== resources[j]) {
            same = false;
            break;
          }
        }
        if (same && offLen > 0) {
          const eo = entry.bufferOffsets;
          for (let j = 0; j < offLen; j++) {
            if (eo[j] !== bufOffsets[j]) {
              same = false;
              break;
            }
          }
        }
        if (same) {
          // Promote hit to MRU slot so repeated draws match on the first check.
          const last = recent.length - 1;
          if (i !== last) {
            recent[i] = recent[last];
            recent[last] = entry;
          }
          return entry.group;
        }
      }
    }
    const native = this._graphicDevice.device.createBindGroup({
      layout: this._groupLayouts[index]!,
      entries: group.entries
    });
    if (recent) {
      if (recent.length === 64) recent.shift();
      recent.push({
        resources: resources.slice() as (GPUBuffer | GPUTextureView | GPUSampler)[],
        bufferOffsets: bufOffsets.slice(),
        group: native
      });
    }
    return native;
  }

  private _visibility(flags: number): number {
    return (
      flags | (this._source.feedbackVaryings?.length && flags & GPUShaderStage.VERTEX ? GPUShaderStage.COMPUTE : 0)
    );
  }

  /** Immutable pipeline fields fit into four small integer keys. Keep native descriptors off the draw path. */
  private _drawPipeline(
    mesh: WebGPUPrimitive,
    sub: SubPrimitive,
    vertex: ReturnType<WebGPUPrimitive["_getVertexState"]>
  ): GPURenderPipeline {
    const driver = this._graphicDevice,
      target = driver._getAttachmentState();
    const { state, customStates: c, frontFaceInvert } = driver._getRenderState();
    const raster = state.rasterState,
      depth = state.depthState,
      blend = state.blendState.targetBlendState,
      stencil = state.stencilState;
    const cull = c?.[RenderStateElementKey.RasterStateCullMode] ?? raster.cullMode;
    const depthOn = c?.[RenderStateElementKey.DepthStateEnabled] ?? depth.enabled;
    const mask = c?.[RenderStateElementKey.BlendStateColorWriteMask0] ?? blend.colorWriteMask;
    const primitive =
      sub.topology |
      (((mesh.primitive.indexBufferBinding?.format ?? -1) + 1) << 3) |
      (+frontFaceInvert << 5) |
      (cull << 6) |
      (mask << 8) |
      (+depthOn << 12) |
      (+depth.writeEnabled << 13) |
      (depth.compareFunction << 14) |
      (+state.blendState.alphaToCoverage << 17);
    const blendKey = blend.enabled
      ? 1 |
        (blend.sourceColorBlendFactor << 1) |
        (blend.destinationColorBlendFactor << 5) |
        (blend.sourceAlphaBlendFactor << 9) |
        (blend.destinationAlphaBlendFactor << 13) |
        (blend.colorBlendOperation << 17) |
        (blend.alphaBlendOperation << 20)
      : 0;
    let front = 0,
      back = 0,
      masks = 0;
    if (c?.[RenderStateElementKey.StencilStateEnabled] ?? stencil.enabled) {
      front =
        1 |
        ((c?.[RenderStateElementKey.StencilStateCompareFunctionFront] ?? stencil.compareFunctionFront) << 1) |
        ((c?.[RenderStateElementKey.StencilStatePassOperationFront] ?? stencil.passOperationFront) << 4) |
        ((c?.[RenderStateElementKey.StencilStateFailOperationFront] ?? stencil.failOperationFront) << 7) |
        ((c?.[RenderStateElementKey.StencilStateZFailOperationFront] ?? stencil.zFailOperationFront) << 10);
      back =
        (c?.[RenderStateElementKey.StencilStateCompareFunctionBack] ?? stencil.compareFunctionBack) |
        ((c?.[RenderStateElementKey.StencilStatePassOperationBack] ?? stencil.passOperationBack) << 3) |
        ((c?.[RenderStateElementKey.StencilStateFailOperationBack] ?? stencil.failOperationBack) << 6) |
        ((c?.[RenderStateElementKey.StencilStateZFailOperationBack] ?? stencil.zFailOperationBack) << 9);
      masks =
        ((c?.[RenderStateElementKey.StencilStateMask] ?? stencil.mask) & 255) |
        (((c?.[RenderStateElementKey.StencilStateWriteMask] ?? stencil.writeMask) & 255) << 8);
    }
    const bias = raster.depthBias,
      slope = raster.slopeScaledDepthBias;
    const states = this._states;
    const last = states.length - 1;
    for (let i = last; i >= 0; i--) {
      const s = states[i];
      if (
        s.primitive === primitive &&
        s.blend === blendKey &&
        s.front === front &&
        s.back === back &&
        s.masks === masks &&
        s.bias === bias &&
        s.slope === slope &&
        s.target === target.key &&
        s.vertex === vertex.key
      ) {
        if (i !== last) {
          states[i] = states[last];
          states[last] = s;
        }
        return s.pipeline;
      }
    }
    const { key, descriptor } = this._pipelineDescriptor(mesh, sub, vertex, target, driver._getRenderState());
    let pipeline = this._pipelines.get(key);
    if (!pipeline) {
      pipeline = driver.device.createRenderPipeline(descriptor);
      this._pipelines.set(key, pipeline);
    }
    states.push({
      vertex: vertex.key,
      target: target.key,
      primitive,
      blend: blendKey,
      front,
      back,
      masks,
      bias,
      slope,
      pipeline
    });
    return pipeline;
  }

  prewarm(
    primitive: Primitive,
    sub: SubPrimitive,
    target: RenderTarget | null,
    state: RenderState,
    frontFaceInvert: boolean
  ): Promise<void> {
    if (this._destroyed) return Promise.reject(new Error("Cannot prepare a destroyed WebGPU program."));
    const webPrimitive = new WebGPUPrimitive(this._graphicDevice, primitive);
    const vertex = webPrimitive._getVertexState(this.reflection.vertexInputs);
    const attachment = this._graphicDevice._getAttachmentState(
      target ? (target._platformRenderTarget as WebGPURenderTarget) : null
    );
    const { key, descriptor } = this._pipelineDescriptor(webPrimitive, sub, vertex, attachment, {
      state,
      frontFaceInvert
    });
    if (this._pipelines.has(key)) return Promise.resolve();
    let pending = this._pendingPipelines.get(key);
    if (!pending) {
      pending = this._graphicDevice.device
        .createRenderPipelineAsync(descriptor)
        .then((p) => {
          if (!this._destroyed) this._pipelines.set(key, p);
        })
        .finally(() => this._pendingPipelines.delete(key));
      this._pendingPipelines.set(key, pending);
    }
    return pending;
  }

  private _pipelineDescriptor(
    primitive: WebGPUPrimitive,
    subPrimitive: SubPrimitive,
    vertexState: { buffers: Array<GPUVertexBufferLayout | null>; key: number },
    attachmentState = this._graphicDevice._getAttachmentState(),
    renderState = this._graphicDevice._getRenderState()
  ): { key: string; descriptor: GPURenderPipelineDescriptor } {
    const primitiveState = {
      ...primitive._getPrimitiveState(subPrimitive.topology),
      frontFace: renderState.frontFaceInvert ? "cw" : "ccw",
      cullMode: WebGPUShaderProgram._cullMode(
        renderState.customStates?.[RenderStateElementKey.RasterStateCullMode] ?? renderState.state.rasterState.cullMode
      )
    } as GPUPrimitiveState;
    const targetBlendState = renderState.state.blendState.targetBlendState;
    const writeMask =
      renderState.customStates?.[RenderStateElementKey.BlendStateColorWriteMask0] ?? targetBlendState.colorWriteMask;
    const blend: GPUBlendState | undefined = targetBlendState.enabled
      ? {
          color: WebGPUShaderProgram._blendComponent(
            targetBlendState.colorBlendOperation,
            targetBlendState.sourceColorBlendFactor,
            targetBlendState.destinationColorBlendFactor
          ),
          alpha: WebGPUShaderProgram._blendComponent(
            targetBlendState.alphaBlendOperation,
            targetBlendState.sourceAlphaBlendFactor,
            targetBlendState.destinationAlphaBlendFactor
          )
        }
      : undefined;
    const targets: GPUColorTargetState[] = attachmentState.colorFormats.map((format) => ({
      format,
      blend,
      writeMask
    }));
    const depthStencil = this._createDepthStencilState(attachmentState.depthStencilFormat, renderState);
    const descriptor: GPURenderPipelineDescriptor = {
      label: `ShaderProgram ${this.id} pipeline`,
      layout: this._pipelineLayout,
      vertex: {
        module: this._vertexModule,
        entryPoint: this._source.vertexEntryPoint ?? "main",
        buffers: vertexState.buffers
      },
      fragment: {
        module: this._fragmentModule,
        entryPoint: this._source.fragmentEntryPoint ?? "main",
        targets
      },
      primitive: primitiveState,
      depthStencil,
      multisample: {
        count: attachmentState.sampleCount,
        alphaToCoverageEnabled: renderState.state.blendState.alphaToCoverage
      }
    };
    const key = [
      vertexState.key,
      JSON.stringify(primitiveState),
      attachmentState.key,
      JSON.stringify({
        blend,
        writeMask,
        depthStencil,
        alphaToCoverageEnabled: descriptor.multisample!.alphaToCoverageEnabled
      })
    ].join("|");
    return { key, descriptor };
  }

  private _createDepthStencilState(
    format: GPUTextureFormat | undefined,
    renderState: ReturnType<WebGPUGraphicDevice["_getRenderState"]>
  ): GPUDepthStencilState | undefined {
    if (!format) {
      return undefined;
    }
    const depth = renderState.state.depthState;
    const depthEnabled =
      format !== "stencil8" && (renderState.customStates?.[RenderStateElementKey.DepthStateEnabled] ?? depth.enabled);
    const stencil = renderState.state.stencilState;
    const stencilEnabled = renderState.customStates?.[RenderStateElementKey.StencilStateEnabled] ?? stencil.enabled;
    const hasStencil = format.includes("stencil");

    const descriptor: GPUDepthStencilState = {
      format,
      depthWriteEnabled: depthEnabled && depth.writeEnabled,
      depthCompare: depthEnabled ? WebGPUShaderProgram._compareFunction(depth.compareFunction) : "always",
      depthBias: Math.trunc(renderState.state.rasterState.depthBias),
      depthBiasSlopeScale: renderState.state.rasterState.slopeScaledDepthBias
    };
    if (hasStencil) {
      descriptor.stencilReadMask = renderState.customStates?.[RenderStateElementKey.StencilStateMask] ?? stencil.mask;
      descriptor.stencilWriteMask =
        renderState.customStates?.[RenderStateElementKey.StencilStateWriteMask] ?? stencil.writeMask;
      descriptor.stencilFront = stencilEnabled
        ? {
            compare: WebGPUShaderProgram._compareFunction(
              renderState.customStates?.[RenderStateElementKey.StencilStateCompareFunctionFront] ??
                stencil.compareFunctionFront
            ),
            failOp: WebGPUShaderProgram._stencilOperation(
              renderState.customStates?.[RenderStateElementKey.StencilStateFailOperationFront] ??
                stencil.failOperationFront
            ),
            depthFailOp: WebGPUShaderProgram._stencilOperation(
              renderState.customStates?.[RenderStateElementKey.StencilStateZFailOperationFront] ??
                stencil.zFailOperationFront
            ),
            passOp: WebGPUShaderProgram._stencilOperation(
              renderState.customStates?.[RenderStateElementKey.StencilStatePassOperationFront] ??
                stencil.passOperationFront
            )
          }
        : {};
      descriptor.stencilBack = stencilEnabled
        ? {
            compare: WebGPUShaderProgram._compareFunction(
              renderState.customStates?.[RenderStateElementKey.StencilStateCompareFunctionBack] ??
                stencil.compareFunctionBack
            ),
            failOp: WebGPUShaderProgram._stencilOperation(
              renderState.customStates?.[RenderStateElementKey.StencilStateFailOperationBack] ??
                stencil.failOperationBack
            ),
            depthFailOp: WebGPUShaderProgram._stencilOperation(
              renderState.customStates?.[RenderStateElementKey.StencilStateZFailOperationBack] ??
                stencil.zFailOperationBack
            ),
            passOp: WebGPUShaderProgram._stencilOperation(
              renderState.customStates?.[RenderStateElementKey.StencilStatePassOperationBack] ??
                stencil.passOperationBack
            )
          }
        : {};
    }
    return descriptor;
  }

  private static _blendComponent(operation: BlendOperation, src: BlendFactor, dst: BlendFactor): GPUBlendComponent {
    // Min and max ignore blend factors in WebGL. WebGPU requires both to be one.
    const useFactors = operation !== BlendOperation.Min && operation !== BlendOperation.Max;
    return {
      operation: this._blendOperation(operation),
      srcFactor: useFactors ? this._blendFactor(src) : "one",
      dstFactor: useFactors ? this._blendFactor(dst) : "one"
    };
  }

  private static readonly _BLEND_FACTORS: readonly GPUBlendFactor[] = [
    "zero",
    "one",
    "src",
    "one-minus-src",
    "dst",
    "one-minus-dst",
    "src-alpha",
    "one-minus-src-alpha",
    "dst-alpha",
    "one-minus-dst-alpha",
    "src-alpha-saturated",
    "constant",
    "one-minus-constant"
  ];

  private static readonly _BLEND_OPERATIONS: readonly GPUBlendOperation[] = [
    "add",
    "subtract",
    "reverse-subtract",
    "min",
    "max"
  ];

  private static readonly _COMPARE_FUNCTIONS: readonly GPUCompareFunction[] = [
    "never",
    "less",
    "equal",
    "less-equal",
    "greater",
    "not-equal",
    "greater-equal",
    "always"
  ];

  private static readonly _STENCIL_OPERATIONS: readonly GPUStencilOperation[] = [
    "keep",
    "zero",
    "replace",
    "increment-clamp",
    "decrement-clamp",
    "invert",
    "increment-wrap",
    "decrement-wrap"
  ];

  private static _blendFactor(factor: BlendFactor): GPUBlendFactor {
    return this._BLEND_FACTORS[factor];
  }

  private static _blendOperation(operation: BlendOperation): GPUBlendOperation {
    return this._BLEND_OPERATIONS[operation];
  }

  private static _compareFunction(compare: CompareFunction): GPUCompareFunction {
    return this._COMPARE_FUNCTIONS[compare];
  }

  private static _stencilOperation(operation: StencilOperation): GPUStencilOperation {
    return this._STENCIL_OPERATIONS[operation];
  }

  private static _cullMode(mode: CullMode): GPUCullMode {
    return mode === CullMode.Off ? "none" : mode === CullMode.Front ? "front" : "back";
  }
}
