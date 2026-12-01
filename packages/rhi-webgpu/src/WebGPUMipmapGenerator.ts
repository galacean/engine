/**
 * Generates mip chains for renderable, filterable WebGPU textures.
 * Uses a single ComputePass with workgroup shared-memory 2-level reduction for storage-capable
 * 2D textures (`rgba16float`, `rgba8unorm`, etc.), eliminating N separate raster RenderPasses.
 * Falls back to cached raster passes for non-storage formats (`rg11b10ufloat`, sRGB, etc.).
 * @internal
 */
export class WebGPUMipmapGenerator {
  private readonly _device: GPUDevice;
  private readonly _sampler: GPUSampler;
  private readonly _bindGroupLayout: GPUBindGroupLayout;
  private readonly _pipelineLayout: GPUPipelineLayout;
  private readonly _vertexModule: GPUShaderModule;
  private readonly _fragmentModule: GPUShaderModule;
  private readonly _pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly _pending = new Map<GPUTextureFormat, Promise<void>>();

  // Compute mipmap resources (1-level exact bilinear + 2-level workgroup shared-memory fused)
  private readonly _compute1Layouts = new Map<GPUTextureFormat, GPUBindGroupLayout>();
  private readonly _compute1Pipelines = new Map<GPUTextureFormat, GPUComputePipeline>();
  private readonly _compute2Layouts = new Map<GPUTextureFormat, GPUBindGroupLayout>();
  private readonly _compute2Pipelines = new Map<GPUTextureFormat, GPUComputePipeline>();

  private readonly _levels = new WeakMap<GPUTexture, { destination: GPUTextureView; source: GPUBindGroup }[]>();
  private readonly _computePlans = new WeakMap<
    GPUTexture,
    Array<{ fused: boolean; bindGroup: GPUBindGroup; wgX: number; wgY: number }>
  >();

  private static readonly _COMPUTE_STORAGE_FORMATS = new Set<GPUTextureFormat>(["rgba8unorm", "rgba16float"]);

  constructor(device: GPUDevice) {
    this._device = device;
    this._sampler = device.createSampler({
      minFilter: "linear",
      magFilter: "linear"
    });
    this._bindGroupLayout = device.createBindGroupLayout({
      label: "Galacean mipmap bind group layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float", viewDimension: "2d" }
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "filtering" }
        }
      ]
    });
    this._pipelineLayout = device.createPipelineLayout({
      label: "Galacean mipmap pipeline layout",
      bindGroupLayouts: [this._bindGroupLayout]
    });

    // This is a backend-private copy operation, not an alternate source for a
    // user shader. ShaderLab remains the only source for material shaders.
    this._vertexModule = device.createShaderModule({
      label: "Galacean mipmap vertex",
      code: `
        struct VertexOutput {
          @builtin(position) position: vec4f,
          @location(0) uv: vec2f
        }

        @vertex
        fn main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
          var output: VertexOutput;
          let uv = vec2f(
            f32((vertexIndex << 1u) & 2u),
            f32(vertexIndex & 2u)
          );
          output.position = vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
          output.uv = uv;
          return output;
        }
      `
    });
    this._fragmentModule = device.createShaderModule({
      label: "Galacean mipmap fragment",
      code: `
        @group(0) @binding(0) var sourceTexture: texture_2d<f32>;
        @group(0) @binding(1) var sourceSampler: sampler;

        @fragment
        fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
          return textureSample(sourceTexture, sourceSampler, uv);
        }
      `
    });
  }

  generate(encoder: GPUCommandEncoder, texture: GPUTexture): void {
    if (
      texture.dimension === "2d" &&
      (texture.usage & GPUTextureUsage.STORAGE_BINDING) !== 0 &&
      WebGPUMipmapGenerator._COMPUTE_STORAGE_FORMATS.has(texture.format)
    ) {
      this._generateCompute(encoder, texture);
      return;
    }

    const pipeline = this._getPipeline(texture.format);
    let levels = this._levels.get(texture);
    if (!levels) {
      levels = [];
      for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) {
        let previous: GPUTextureView | undefined;
        for (let mip = 0; mip < texture.mipLevelCount; mip++) {
          const view = texture.createView({
            dimension: "2d",
            baseMipLevel: mip,
            mipLevelCount: 1,
            baseArrayLayer: layer,
            arrayLayerCount: 1
          });
          if (previous) {
            const source = this._device.createBindGroup({
              layout: this._bindGroupLayout,
              entries: [
                { binding: 0, resource: previous },
                { binding: 1, resource: this._sampler }
              ]
            });
            levels.push({ destination: view, source });
          }
          previous = view;
        }
      }
      this._levels.set(texture, levels);
    }
    for (const level of levels) {
      const pass = encoder.beginRenderPass({
        label: "Galacean mipmap generation",
        colorAttachments: [{ view: level.destination, loadOp: "clear", storeOp: "store" }]
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, level.source);
      pass.draw(3);
      pass.end();
    }
  }

  private _generateCompute(encoder: GPUCommandEncoder, texture: GPUTexture): void {
    const format = texture.format;
    const pipe1 = this._getCompute1Pipeline(format);
    let pipe2: GPUComputePipeline | undefined;

    let plan = this._computePlans.get(texture);
    if (!plan) {
      plan = [];
      const layout1 = this._compute1Layouts.get(format)!;
      for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) {
        const views: GPUTextureView[] = [];
        for (let mip = 0; mip < texture.mipLevelCount; mip++) {
          views.push(
            texture.createView({
              dimension: "2d",
              baseMipLevel: mip,
              mipLevelCount: 1,
              baseArrayLayer: layer,
              arrayLayerCount: 1
            })
          );
        }
        let mip = 1;
        while (mip < texture.mipLevelCount) {
          const w1 = Math.max(1, texture.width >> mip);
          const h1 = Math.max(1, texture.height >> mip);
          // Fuse 2 consecutive mip levels on-chip via workgroup shared memory when mip1 has even dimensions >= 2
          const canFuse = mip + 1 < texture.mipLevelCount && w1 >= 2 && h1 >= 2 && (w1 & 1) === 0 && (h1 & 1) === 0;
          if (canFuse) {
            pipe2 ??= this._getCompute2Pipeline(format);
            const layout2 = this._compute2Layouts.get(format)!;
            const bindGroup = this._device.createBindGroup({
              layout: layout2,
              entries: [
                { binding: 0, resource: views[mip - 1] },
                { binding: 1, resource: this._sampler },
                { binding: 2, resource: views[mip] },
                { binding: 3, resource: views[mip + 1] }
              ]
            });
            plan.push({ fused: true, bindGroup, wgX: Math.ceil(w1 / 8), wgY: Math.ceil(h1 / 8) });
            mip += 2;
          } else {
            const bindGroup = this._device.createBindGroup({
              layout: layout1,
              entries: [
                { binding: 0, resource: views[mip - 1] },
                { binding: 1, resource: this._sampler },
                { binding: 2, resource: views[mip] }
              ]
            });
            plan.push({ fused: false, bindGroup, wgX: Math.ceil(w1 / 8), wgY: Math.ceil(h1 / 8) });
            mip += 1;
          }
        }
      }
      this._computePlans.set(texture, plan);
    }

    const pass = encoder.beginComputePass({ label: "Galacean compute mipmap" });
    let activeFused: boolean | undefined;
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      if (activeFused !== step.fused) {
        pass.setPipeline(step.fused ? (pipe2 ??= this._getCompute2Pipeline(format)) : pipe1);
        activeFused = step.fused;
      }
      pass.setBindGroup(0, step.bindGroup);
      pass.dispatchWorkgroups(step.wgX, step.wgY);
    }
    pass.end();
  }

  private _getCompute1Pipeline(format: GPUTextureFormat): GPUComputePipeline {
    let pipeline = this._compute1Pipelines.get(format);
    if (!pipeline) {
      const layout = this._device.createBindGroupLayout({
        label: `Galacean compute mipmap1 layout ${format}`,
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float", viewDimension: "2d" } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
          {
            binding: 2,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: "write-only", format, viewDimension: "2d" }
          }
        ]
      });
      this._compute1Layouts.set(format, layout);
      const module = this._device.createShaderModule({
        label: `Galacean compute mipmap1 ${format}`,
        code: `
          @group(0) @binding(0) var srcTex: texture_2d<f32>;
          @group(0) @binding(1) var srcSampler: sampler;
          @group(0) @binding(2) var dstTex: texture_storage_2d<${format}, write>;

          @compute @workgroup_size(8, 8)
          fn main(@builtin(global_invocation_id) gid: vec3u) {
            let dims = textureDimensions(dstTex);
            if (gid.x >= dims.x || gid.y >= dims.y) { return; }
            let uv = (vec2f(gid.xy) + 0.5) / vec2f(dims);
            textureStore(dstTex, vec2i(gid.xy), textureSampleLevel(srcTex, srcSampler, uv, 0.0));
          }
        `
      });
      pipeline = this._device.createComputePipeline({
        label: `Galacean compute mipmap1 ${format}`,
        layout: this._device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module, entryPoint: "main" }
      });
      this._compute1Pipelines.set(format, pipeline);
    }
    return pipeline;
  }

  private _getCompute2Pipeline(format: GPUTextureFormat): GPUComputePipeline {
    let pipeline = this._compute2Pipelines.get(format);
    if (!pipeline) {
      const layout = this._device.createBindGroupLayout({
        label: `Galacean compute mipmap2 layout ${format}`,
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "float", viewDimension: "2d" } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, sampler: { type: "filtering" } },
          {
            binding: 2,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: "write-only", format, viewDimension: "2d" }
          },
          {
            binding: 3,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: "write-only", format, viewDimension: "2d" }
          }
        ]
      });
      this._compute2Layouts.set(format, layout);
      const module = this._device.createShaderModule({
        label: `Galacean compute mipmap2 ${format}`,
        code: `
          @group(0) @binding(0) var srcTex: texture_2d<f32>;
          @group(0) @binding(1) var srcSampler: sampler;
          @group(0) @binding(2) var dstMip1: texture_storage_2d<${format}, write>;
          @group(0) @binding(3) var dstMip2: texture_storage_2d<${format}, write>;

          var<workgroup> tile: array<vec4f, 64>;

          @compute @workgroup_size(8, 8)
          fn main(
            @builtin(global_invocation_id) gid: vec3u,
            @builtin(local_invocation_id) lid: vec3u
          ) {
            let dims1 = textureDimensions(dstMip1);
            let clamped = min(gid.xy, dims1 - vec2u(1u));
            let uv = (vec2f(clamped) + 0.5) / vec2f(dims1);
            let c = textureSampleLevel(srcTex, srcSampler, uv, 0.0);
            let idx = lid.y * 8u + lid.x;
            tile[idx] = c;
            if (gid.x < dims1.x && gid.y < dims1.y) {
              textureStore(dstMip1, vec2i(gid.xy), c);
            }
            workgroupBarrier();
            if ((lid.x & 1u) == 0u && (lid.y & 1u) == 0u) {
              let dst2 = gid.xy >> vec2u(1u);
              let dims2 = textureDimensions(dstMip2);
              if (dst2.x < dims2.x && dst2.y < dims2.y) {
                let avg = (tile[idx] + tile[idx + 1u] + tile[idx + 8u] + tile[idx + 9u]) * 0.25;
                textureStore(dstMip2, vec2i(dst2), avg);
              }
            }
          }
        `
      });
      pipeline = this._device.createComputePipeline({
        label: `Galacean compute mipmap2 ${format}`,
        layout: this._device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module, entryPoint: "main" }
      });
      this._compute2Pipelines.set(format, pipeline);
    }
    return pipeline;
  }

  prewarm(formats: readonly GPUTextureFormat[]): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (let i = 0; i < formats.length; i++) {
      const format = formats[i]!;
      if (this._pipelines.has(format)) continue;
      let pending = this._pending.get(format);
      if (!pending) {
        pending = this._device
          .createRenderPipelineAsync(this._descriptor(format))
          .then(
            (pipeline) => {
              this._pipelines.set(format, pipeline);
            },
            () => {
              // Ignore unsupported optional renderable formats on constrained adapters.
            }
          )
          .finally(() => {
            this._pending.delete(format);
          });
        this._pending.set(format, pending);
      }
      tasks.push(pending);
    }
    return Promise.all(tasks).then(() => {});
  }

  private _descriptor(format: GPUTextureFormat): GPURenderPipelineDescriptor {
    return {
      label: `Galacean mipmap ${format}`,
      layout: this._pipelineLayout,
      vertex: {
        module: this._vertexModule,
        entryPoint: "main"
      },
      fragment: {
        module: this._fragmentModule,
        entryPoint: "main",
        targets: [{ format }]
      },
      primitive: { topology: "triangle-list" }
    };
  }

  private _getPipeline(format: GPUTextureFormat): GPURenderPipeline {
    let pipeline = this._pipelines.get(format);
    if (!pipeline) {
      pipeline = this._device.createRenderPipeline(this._descriptor(format));
      this._pipelines.set(format, pipeline);
    }
    return pipeline;
  }
}
