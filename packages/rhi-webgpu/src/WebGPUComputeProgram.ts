import {
  Buffer,
  Engine,
  IPlatformComputeProgram,
  ShaderData,
  ShaderProperty,
  Std140FieldWriter,
  Texture
} from "@galacean/engine-core";
import type {
  IWebGPUComputeProgram,
  IWebGPUComputeReflection,
  IWebGPUShaderStorageBuffer,
  IWebGPUShaderStorageTexture,
  IWebGPUShaderTexture,
  IWebGPUShaderUniformBlock
} from "@galacean/engine-design";
import type { WebGPUBuffer } from "./WebGPUBuffer";
import type { WebGPUGraphicDevice } from "./WebGPUGraphicDevice";
import type { WebGPUTexture } from "./WebGPUTexture";

const COMPUTE_FRAMES_IN_FLIGHT = 3;
const INITIAL_UBO_RING_SLOTS = 16;
const MAX_BIND_GROUP_CACHE = 32;

interface ComputeUniformField {
  readonly propertyId: number;
  readonly writer: Std140FieldWriter;
  readonly view: Float32Array | Int32Array;
  readonly offset: number;
}

interface ComputeUniformBlockSlot {
  readonly layout: IWebGPUShaderUniformBlock;
  readonly staging: Uint32Array;
  readonly fields: ComputeUniformField[];
  readonly stride: number;
  readonly rings: GPUBuffer[];
  ringSlots: number;
  submission: number;
  cursor: number;
}

interface ComputeBindGroupCacheEntry {
  readonly resources: unknown[];
  readonly bindGroup: GPUBindGroup;
}

interface ComputeStorageBufferSlot {
  readonly layout: IWebGPUShaderStorageBuffer;
  readonly propertyId: number;
}

interface ComputeTextureSlot {
  readonly layout: IWebGPUShaderTexture;
  readonly propertyId: number;
  readonly fallback: Texture;
}

interface ComputeStorageTextureSlot {
  readonly layout: IWebGPUShaderStorageTexture;
  readonly propertyId: number;
}

/**
 * WebGPU compute shader program backed by a compiled WGSL module and `GPUComputePipeline`.
 * @internal
 */
export class WebGPUComputeProgram implements IPlatformComputeProgram {
  private _destroyed = false;
  get isValid(): boolean {
    return !this._destroyed && this._device === this._graphicDevice.device;
  }

  readonly reflection: IWebGPUComputeReflection;
  private readonly _device: GPUDevice;
  private readonly _pipeline: GPUComputePipeline;
  private readonly _bindGroupLayout: GPUBindGroupLayout;
  private readonly _uniformBlocks: ComputeUniformBlockSlot[] = [];
  private readonly _storageBuffers: ComputeStorageBufferSlot[] = [];
  private readonly _textures: ComputeTextureSlot[] = [];
  private readonly _storageTextures: ComputeStorageTextureSlot[] = [];
  private readonly _bindGroupCache: ComputeBindGroupCacheEntry[] = [];
  private readonly _dynamicOffsets: Uint32Array;
  private readonly _resourceScratch: unknown[] = [];

  constructor(
    private readonly _graphicDevice: WebGPUGraphicDevice,
    engine: Engine,
    program: IWebGPUComputeProgram
  ) {
    this.reflection = program.reflection;
    const { device } = _graphicDevice;
    this._device = device;
    const module = device.createShaderModule({ label: "Galacean compute", code: program.compute });

    const entries: GPUBindGroupLayoutEntry[] = [];
    const vis = GPUShaderStage.COMPUTE;
    const uboAlignment = _graphicDevice.uniformBufferOffsetAlignment;

    for (const layout of this.reflection.uniformBlocks) {
      entries.push({
        binding: layout.binding,
        visibility: vis,
        buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: layout.byteLength }
      });
      const raw = new ArrayBuffer(layout.byteLength);
      const floats = new Float32Array(raw);
      const ints = new Int32Array(raw);
      const staging = new Uint32Array(raw);
      const fields: ComputeUniformField[] = layout.members.map((m) => {
        const writer = new Std140FieldWriter(m.type, m.arrayLength, m.arrayStride, m.matrixStride);
        return {
          propertyId: ShaderProperty.getByName(m.name)._uniqueId,
          writer,
          view: writer.useIntView ? ints : floats,
          offset: m.offset / 4
        };
      });
      const stride = Math.ceil(layout.byteLength / uboAlignment) * uboAlignment;
      const rings: GPUBuffer[] = [];
      for (let r = 0; r < COMPUTE_FRAMES_IN_FLIGHT; r++) {
        rings.push(
          device.createBuffer({
            label: "Galacean compute uniform ring",
            size: stride * INITIAL_UBO_RING_SLOTS,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          })
        );
      }
      this._uniformBlocks.push({
        layout,
        staging,
        fields,
        stride,
        rings,
        ringSlots: INITIAL_UBO_RING_SLOTS,
        submission: -1,
        cursor: 0
      });
    }
    this._dynamicOffsets = new Uint32Array(this._uniformBlocks.length);

    for (const layout of this.reflection.storageBuffers) {
      entries.push({
        binding: layout.binding,
        visibility: vis,
        buffer: { type: layout.access === "read" ? "read-only-storage" : "storage" }
      });
      this._storageBuffers.push({
        layout,
        propertyId: ShaderProperty.getByName(layout.name)._uniqueId
      });
    }

    const res = engine._basicResources;
    for (const layout of this.reflection.textures) {
      const fallback =
        layout.viewDimension === "cube"
          ? res.whiteTextureCube
          : layout.viewDimension === "2d-array"
            ? res.whiteTexture2DArray
            : layout.sampleType === "uint"
              ? res.uintWhiteTexture2D
              : res.whiteTexture2D;
      entries.push({
        binding: layout.textureBinding,
        visibility: vis,
        texture: { sampleType: layout.sampleType, viewDimension: layout.viewDimension }
      });
      if (layout.samplerBinding !== undefined) {
        entries.push({
          binding: layout.samplerBinding,
          visibility: vis,
          sampler: { type: layout.samplerType ?? "filtering" }
        });
      }
      this._textures.push({
        layout,
        propertyId: ShaderProperty.getByName(layout.name)._uniqueId,
        fallback
      });
    }

    for (const layout of this.reflection.storageTextures) {
      entries.push({
        binding: layout.binding,
        visibility: vis,
        storageTexture: {
          access: layout.access,
          format: layout.format as GPUTextureFormat,
          viewDimension: layout.viewDimension
        }
      });
      this._storageTextures.push({
        layout,
        propertyId: ShaderProperty.getByName(layout.name)._uniqueId
      });
    }

    this._bindGroupLayout = device.createBindGroupLayout({ entries });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this._bindGroupLayout] });
    this._pipeline = device.createComputePipeline({
      label: "Galacean compute pipeline",
      layout: pipelineLayout,
      compute: { module, entryPoint: program.entryPoint }
    });
  }

  dispatch(workgroupCountX: number, workgroupCountY: number, workgroupCountZ: number, shaderData: ShaderData): void {
    if (this._destroyed) {
      throw new Error("Cannot dispatch a destroyed WebGPUComputeProgram.");
    }
    const values = shaderData._propertyValueMap;
    const device = this._graphicDevice.device;
    const serial = this._graphicDevice.submissionSerial;
    const ringIndex = serial % COMPUTE_FRAMES_IN_FLIGHT;
    const key = this._resourceScratch;
    key.length = 0;

    // 1. Pack & upload uniform blocks into 3-frame isolated dynamic-offset rings
    for (let i = 0; i < this._uniformBlocks.length; i++) {
      const slot = this._uniformBlocks[i];
      if (slot.submission !== serial) {
        slot.submission = serial;
        slot.cursor = 0;
      }
      if (slot.cursor >= slot.ringSlots) {
        slot.ringSlots *= 2;
      }
      let ringBuffer = slot.rings[ringIndex];
      const requiredBytes = slot.ringSlots * slot.stride;
      if (ringBuffer.size < requiredBytes) {
        this._graphicDevice._retireBuffer(ringBuffer);
        ringBuffer = device.createBuffer({
          label: "Galacean compute uniform ring",
          size: requiredBytes,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        slot.rings[ringIndex] = ringBuffer;
        this._bindGroupCache.length = 0;
      }
      slot.staging.fill(0);
      for (let j = 0; j < slot.fields.length; j++) {
        const f = slot.fields[j];
        const value = values[f.propertyId];
        if (value !== undefined) {
          f.writer.write(f.view, f.offset, value);
        }
      }
      const offset = slot.cursor * slot.stride;
      slot.cursor++;
      device.queue.writeBuffer(ringBuffer, offset, slot.staging);
      this._dynamicOffsets[i] = offset;
      key.push(ringBuffer);
    }

    // 2. Resolve storage buffers (SSBOs)
    for (let i = 0; i < this._storageBuffers.length; i++) {
      const slot = this._storageBuffers[i];
      const buffer = values[slot.propertyId] as Buffer | undefined;
      if (!buffer || !(buffer instanceof Buffer)) {
        throw new Error(
          `Missing storage buffer "${slot.layout.name}" for ComputeShader dispatch; bind it with shaderData.setBuffer("${slot.layout.name}", buffer).`
        );
      }
      const platform = buffer._platformBuffer as WebGPUBuffer;
      if (slot.layout.access === "read_write") {
        platform._markShaderWrite();
      }
      platform._markUsed();
      key.push(platform._gpuBuffer);
    }

    // 3. Resolve sampled textures & samplers
    for (let i = 0; i < this._textures.length; i++) {
      const slot = this._textures[i];
      const { layout } = slot;
      const raw = values[slot.propertyId];
      let tex: Texture | undefined;
      if (layout.arrayIndex !== undefined && Array.isArray(raw)) {
        tex = raw[layout.arrayIndex];
      } else if (raw instanceof Texture) {
        tex = raw;
      }
      const resolved = tex && !tex.destroyed ? tex : slot.fallback;
      const platformTex = resolved._platformTexture as WebGPUTexture | undefined;
      const view = platformTex?.sampleView(layout.sampleType) ?? this._graphicDevice._fallbackView(layout);
      key.push(view);
      if (layout.samplerBinding !== undefined) {
        const samplerType = layout.samplerType ?? "filtering";
        const sampler = platformTex?.getSampler(samplerType) ?? this._graphicDevice._fallbackSampler(samplerType);
        key.push(sampler);
      }
    }

    // 4. Resolve storage textures (`image2D`)
    for (let i = 0; i < this._storageTextures.length; i++) {
      const slot = this._storageTextures[i];
      const tex = values[slot.propertyId] as Texture | undefined;
      if (!tex || !(tex instanceof Texture) || tex.destroyed) {
        throw new Error(
          `Missing storage texture "${slot.layout.name}" for ComputeShader dispatch; bind it with shaderData.setTexture("${slot.layout.name}", texture).`
        );
      }
      const platformTex = tex._platformTexture as WebGPUTexture;
      if (slot.layout.access !== "read-only") {
        platformTex._invalidatePixels();
      }
      key.push(platformTex.storageView());
    }

    // 5. Lookup or create cached GPUBindGroup (0 per-dispatch allocations in steady state)
    let bindGroup: GPUBindGroup | undefined;
    const cache = this._bindGroupCache;
    const keyLen = key.length;
    for (let c = 0; c < cache.length; c++) {
      const res = cache[c].resources;
      let match = true;
      for (let k = 0; k < keyLen; k++) {
        if (res[k] !== key[k]) {
          match = false;
          break;
        }
      }
      if (match) {
        bindGroup = cache[c].bindGroup;
        break;
      }
    }
    if (!bindGroup) {
      const entries: GPUBindGroupEntry[] = [];
      let idx = 0;
      for (let i = 0; i < this._uniformBlocks.length; i++) {
        const slot = this._uniformBlocks[i];
        entries.push({
          binding: slot.layout.binding,
          resource: { buffer: key[idx++] as GPUBuffer, offset: 0, size: slot.layout.byteLength }
        });
      }
      for (let i = 0; i < this._storageBuffers.length; i++) {
        entries.push({
          binding: this._storageBuffers[i].layout.binding,
          resource: { buffer: key[idx++] as GPUBuffer }
        });
      }
      for (let i = 0; i < this._textures.length; i++) {
        const layout = this._textures[i].layout;
        entries.push({ binding: layout.textureBinding, resource: key[idx++] as GPUTextureView });
        if (layout.samplerBinding !== undefined) {
          entries.push({ binding: layout.samplerBinding, resource: key[idx++] as GPUSampler });
        }
      }
      for (let i = 0; i < this._storageTextures.length; i++) {
        entries.push({
          binding: this._storageTextures[i].layout.binding,
          resource: key[idx++] as GPUTextureView
        });
      }
      bindGroup = device.createBindGroup({
        layout: this._bindGroupLayout,
        entries
      });
      if (cache.length >= MAX_BIND_GROUP_CACHE) {
        cache.shift();
      }
      cache.push({ resources: key.slice(), bindGroup });
    }

    // Consecutive ComputeShader.dispatch() calls automatically share one native GPUComputePassEncoder;
    // the device closes it when switching to a RenderPass, encoder Copy, or flush().
    const pass = this._graphicDevice._beginComputePass();
    pass.setPipeline(this._pipeline);
    if (this._dynamicOffsets.length > 0) {
      pass.setBindGroup(0, bindGroup, this._dynamicOffsets, 0, this._dynamicOffsets.length);
    } else {
      pass.setBindGroup(0, bindGroup);
    }
    pass.dispatchWorkgroups(workgroupCountX, workgroupCountY, workgroupCountZ);
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    for (const slot of this._uniformBlocks) {
      for (const ring of slot.rings) {
        this._graphicDevice._retireBuffer(ring);
      }
      slot.rings.length = 0;
    }
    this._uniformBlocks.length = 0;
    this._storageBuffers.length = 0;
    this._textures.length = 0;
    this._storageTextures.length = 0;
    this._bindGroupCache.length = 0;
  }
}
