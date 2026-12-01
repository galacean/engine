import type { RenderDrawCommands } from "./WebGPUDrawBundles";

export interface WebGPURenderCommands extends RenderDrawCommands {
  executeBundles(bundles: GPURenderBundle[]): void;
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  setStencilReference(value: number): void;
  setBlendConstant(value: GPUColorDict): void;
}

const enum DeferredOp {
  Pipeline,
  Group,
  Vertex,
  Index,
  Draw,
  Indexed,
  Bundles,
  Viewport,
  Scissor,
  Stencil,
  Blend
}

interface DeferredCommand {
  op: DeferredOp;
  resource: GPURenderPipeline | GPUBindGroup | GPUBuffer | undefined;
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  offsets?: Uint32Array;
  bundles?: GPURenderBundle[];
}

/**
 * A pass with a final discard or resolve action may still be split by an upload or compute dispatch.
 * Record commands into a reusable flat command list until `end()` knows whether tile data must be stored,
 * avoiding per-frame throwaway `GPURenderBundle` / `MTLIndirectCommandBuffer` compilation on dynamic passes.
 */
export class WebGPUDeferredPass implements WebGPURenderCommands {
  private readonly _commands: DeferredCommand[] = [];
  private readonly _singleOffset = new Uint32Array(1);
  private readonly _blendColor: GPUColorDict = { r: 0, g: 0, b: 0, a: 0 };
  private _count = 0;
  private _descriptor!: GPURenderPassDescriptor;

  begin(descriptor: GPURenderPassDescriptor): void {
    this._descriptor = descriptor;
    this._count = 0;
  }

  end(encoder: GPUCommandEncoder, discardColor: boolean, discardDepth: boolean, resolveColor: boolean): void {
    const descriptor = this._descriptor;
    if (discardColor) {
      for (const color of descriptor.colorAttachments) {
        if (!color) continue;
        color.storeOp = "discard";
        if (!resolveColor) color.resolveTarget = undefined;
      }
    }
    const depth = descriptor.depthStencilAttachment;
    if (discardDepth && depth) {
      if (depth.depthStoreOp) depth.depthStoreOp = "discard";
      if (depth.stencilStoreOp) depth.stencilStoreOp = "discard";
    }
    const pass = encoder.beginRenderPass(descriptor);
    const commands = this._commands;
    const count = this._count;
    for (let i = 0; i < count; i++) {
      const cmd = commands[i];
      switch (cmd.op) {
        case DeferredOp.Pipeline:
          pass.setPipeline(cmd.resource as GPURenderPipeline);
          break;
        case DeferredOp.Group: {
          const len = cmd.b;
          if (len === 0) {
            pass.setBindGroup(cmd.a, cmd.resource as GPUBindGroup);
          } else if (len === 1) {
            this._singleOffset[0] = cmd.c;
            pass.setBindGroup(cmd.a, cmd.resource as GPUBindGroup, this._singleOffset, 0, 1);
          } else {
            pass.setBindGroup(cmd.a, cmd.resource as GPUBindGroup, cmd.offsets!, 0, len);
          }
          break;
        }
        case DeferredOp.Vertex:
          pass.setVertexBuffer(cmd.a, cmd.resource as GPUBuffer);
          break;
        case DeferredOp.Index:
          pass.setIndexBuffer(cmd.resource as GPUBuffer, cmd.a === 0 ? "uint16" : "uint32");
          break;
        case DeferredOp.Draw:
          pass.draw(cmd.a, cmd.b, cmd.c, cmd.d);
          break;
        case DeferredOp.Indexed:
          pass.drawIndexed(cmd.a, cmd.b, cmd.c, cmd.d, cmd.e);
          break;
        case DeferredOp.Bundles:
          pass.executeBundles(cmd.bundles!);
          cmd.bundles!.length = 0;
          break;
        case DeferredOp.Viewport:
          pass.setViewport(cmd.a, cmd.b, cmd.c, cmd.d, cmd.e, cmd.f);
          break;
        case DeferredOp.Scissor:
          pass.setScissorRect(cmd.a, cmd.b, cmd.c, cmd.d);
          break;
        case DeferredOp.Stencil:
          pass.setStencilReference(cmd.a);
          break;
        case DeferredOp.Blend:
          this._blendColor.r = cmd.a;
          this._blendColor.g = cmd.b;
          this._blendColor.b = cmd.c;
          this._blendColor.a = cmd.d;
          pass.setBlendConstant(this._blendColor);
          break;
      }
      cmd.resource = undefined;
    }
    this._count = 0;
    pass.end();
  }

  executeBundles(bundles: GPURenderBundle[]): void {
    if (!bundles.length) return;
    const cmd = this._alloc(DeferredOp.Bundles);
    const dst = (cmd.bundles ??= []);
    dst.length = 0;
    for (let i = 0; i < bundles.length; i++) dst.push(bundles[i]);
  }

  setViewport(x: number, y: number, width: number, height: number, min: number, max: number): void {
    const cmd = this._alloc(DeferredOp.Viewport);
    cmd.a = x;
    cmd.b = y;
    cmd.c = width;
    cmd.d = height;
    cmd.e = min;
    cmd.f = max;
  }

  setScissorRect(x: number, y: number, width: number, height: number): void {
    const cmd = this._alloc(DeferredOp.Scissor);
    cmd.a = x;
    cmd.b = y;
    cmd.c = width;
    cmd.d = height;
  }

  setStencilReference(value: number): void {
    this._alloc(DeferredOp.Stencil).a = value;
  }

  setBlendConstant(value: GPUColorDict): void {
    const cmd = this._alloc(DeferredOp.Blend);
    cmd.a = value.r;
    cmd.b = value.g;
    cmd.c = value.b;
    cmd.d = value.a;
  }

  setPipeline(pipeline: GPURenderPipeline): void {
    this._alloc(DeferredOp.Pipeline).resource = pipeline;
  }

  setBindGroup(index: number, group: GPUBindGroup, offsets?: Uint32Array, start = 0, length = 0): void {
    const cmd = this._alloc(DeferredOp.Group);
    cmd.resource = group;
    cmd.a = index;
    cmd.b = length;
    if (length === 1) {
      cmd.c = offsets![start];
    } else if (length > 1) {
      let dst = cmd.offsets;
      if (!dst || dst.length < length) {
        dst = cmd.offsets = new Uint32Array(length);
      }
      for (let i = 0; i < length; i++) {
        dst[i] = offsets![start + i];
      }
    }
  }

  setVertexBuffer(slot: number, buffer: GPUBuffer): void {
    const cmd = this._alloc(DeferredOp.Vertex);
    cmd.resource = buffer;
    cmd.a = slot;
  }

  setIndexBuffer(buffer: GPUBuffer, format: GPUIndexFormat): void {
    const cmd = this._alloc(DeferredOp.Index);
    cmd.resource = buffer;
    cmd.a = format === "uint16" ? 0 : 1;
  }

  draw(count: number, instances = 1, start = 0, firstInstance = 0): void {
    const cmd = this._alloc(DeferredOp.Draw);
    cmd.a = count;
    cmd.b = instances;
    cmd.c = start;
    cmd.d = firstInstance;
  }

  drawIndexed(count: number, instances = 1, start = 0, baseVertex = 0, firstInstance = 0): void {
    const cmd = this._alloc(DeferredOp.Indexed);
    cmd.a = count;
    cmd.b = instances;
    cmd.c = start;
    cmd.d = baseVertex;
    cmd.e = firstInstance;
  }

  private _alloc(op: DeferredOp): DeferredCommand {
    const index = this._count++;
    let cmd = this._commands[index];
    if (!cmd) {
      cmd = this._commands[index] = {
        op,
        resource: undefined,
        a: 0,
        b: 0,
        c: 0,
        d: 0,
        e: 0,
        f: 0
      };
    } else {
      cmd.op = op;
      cmd.resource = undefined;
    }
    return cmd;
  }
}
