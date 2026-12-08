import { ModelMesh, SystemInfo } from "@galacean/engine";
import * as AbiLayout from "./ClothAbiLayout";
import { buildModelMeshColliderBvh } from "./ClothBvh";

export type ClothRuntimeOptions =
  | { wasmBinary: BufferSource; wasmUrl?: never; wasmSIMDUrl?: never }
  | { wasmUrl: string; wasmSIMDUrl?: string; wasmBinary?: never };
/** @internal Unified 16-export WebAssembly contract matching `ClothAbiLayout.CLOTH_WASM_EXPORTS`. */
export interface ClothKernel {
  readonly memory: WebAssembly.Memory;
  cloth_create_v2(
    particleCount: number,
    vertexCount: number,
    simTriCount: number,
    renderTriCount: number,
    stretchEdgeCount: number,
    bendEdgeCount: number,
    flags: number
  ): number;
  cloth_reset(handle: number, winding: number): void;
  cloth_transport(
    handle: number,
    pivotX: number,
    pivotY: number,
    pivotZ: number,
    deltaX: number,
    deltaY: number,
    deltaZ: number,
    deltaQx: number,
    deltaQy: number,
    deltaQz: number,
    deltaQw: number,
    republish: number
  ): void;
  cloth_reserve_slot(handle: number, slot: number, count: number): void;
  cloth_step(handle: number, dt: number, pins: number, colliders: number, targets: number, zones: number): number;
  cloth_destroy(handle: number): void;
  cloth_fabric_create(
    particleCount: number,
    vertexCount: number,
    simTriCount: number,
    renderTriCount: number,
    stretchEdgeCount: number,
    bendEdgeCount: number,
    flags: number
  ): number;
  cloth_fabric_cook(fabric: number, winding: number): void;
  cloth_create_from_fabric(fabric: number, pinCapacity: number): number;
  cloth_fabric_destroy(fabric: number): void;
  cloth_blob_create(len: number): number;
  cloth_blob_destroy(handle: number): void;
  cloth_inter_collide(clothA: number, clothB: number, distance: number, stiffness: number): number;
  cloth_apply_impulse(
    handle: number,
    impulseX: number,
    impulseY: number,
    impulseZ: number,
    posX: number,
    posY: number,
    posZ: number,
    radius: number
  ): void;
  cloth_set_particle(
    handle: number,
    index: number,
    posX: number,
    posY: number,
    posZ: number,
    resetVelocity: number
  ): number;
}
/** @internal Immutable shared static float buffer in WASM linear memory. */
export interface ClothBlobHandle {
  readonly handle: number;
  readonly id: number;
  readonly memory: WebAssembly.Memory;
}
export type ClothMemoryViews = ClothMemory["views"];
type CachedBlob = { sx: number; sy: number; sz: number; blob: ClothBlobHandle; boundingRadius: number };

const modelMeshBlobs = new WeakMap<WebAssembly.Memory, WeakMap<ModelMesh, CachedBlob[]>>();
const trackedMeshBlobs = new WeakMap<WebAssembly.Memory, Set<ClothBlobHandle>>();
const meshCleanup =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<{ memory: WebAssembly.Memory; entries: CachedBlob[] }>((ref) => {
        const api = ClothRuntime._currentApi;
        if (!api || api.memory !== ref.memory) return;
        const active = trackedMeshBlobs.get(ref.memory);
        for (const e of ref.entries) if (!active || active.delete(e.blob)) api.cloth_blob_destroy(e.blob.handle);
      })
    : null;

/** @internal */
export function uploadClothBlob(data: Float32Array): ClothBlobHandle {
  const api = ClothRuntime._api;
  const handle = api.cloth_blob_create(data.length);
  if (!handle) throw new RangeError("Cloth collider blob exceeds WASM capacity.");
  const buf = api.memory.buffer;
  const words = new Uint32Array(buf);
  const base = handle >>> 2;
  if (data.length > 0 && words[base]) new Float32Array(buf, words[base], words[base + 1]).set(data);
  return { handle, id: words[base + 2], memory: api.memory };
}

/** @internal */
export function releaseClothBlob(blob: ClothBlobHandle | null | undefined): void {
  const api = blob && ClothRuntime._currentApi;
  if (api && api.memory === blob.memory) api.cloth_blob_destroy(blob.handle);
}

/** @internal */
export function getModelMeshBlob(mesh: ModelMesh, sx: number, sy: number, sz: number): CachedBlob | null {
  const api = ClothRuntime._api;
  const mem = api.memory;
  const perMesh = modelMeshBlobs.get(mem) ?? modelMeshBlobs.set(mem, new WeakMap()).get(mem)!;
  let entries = perMesh.get(mesh);
  if (!entries) {
    perMesh.set(mesh, (entries = []));
    meshCleanup?.register(mesh, { memory: mem, entries });
  }
  let hitIdx = -1;
  for (let i = 0, n = entries.length; i < n; i++) {
    const entry = entries[i];
    if (entry.sx === sx && entry.sy === sy && entry.sz === sz) {
      hitIdx = i;
      break;
    }
  }
  if (hitIdx >= 0) {
    const hit = entries[hitIdx];
    if (hitIdx > 0) {
      entries.splice(hitIdx, 1);
      entries.unshift(hit);
    }
    return hit;
  }
  const bvh = buildModelMeshColliderBvh(mesh, sx, sy, sz);
  if (!bvh.data.length) return null;
  const blob = uploadClothBlob(bvh.data);
  const entry: CachedBlob = { sx, sy, sz, blob, boundingRadius: bvh.boundingRadius };
  const set = trackedMeshBlobs.get(mem) ?? trackedMeshBlobs.set(mem, new Set()).get(mem)!;
  if (entries.length >= 8) {
    const evicted = entries.pop()!;
    set.delete(evicted.blob);
    api.cloth_blob_destroy(evicted.blob.handle);
  }
  entries.unshift(entry);
  set.add(blob);
  return entry;
}

const wasmUrl = (simd: boolean) =>
  new URL(simd ? "../libs/cloth.simd.wasm" : "../libs/cloth.wasm", import.meta.url).href;
const capturedUrls =
  typeof document !== "undefined" && document.currentScript?.getAttribute("src")
    ? [wasmUrl(false), wasmUrl(true)]
    : undefined;

function loadWasmFromUrl(url: string): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  const getBuiltin = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    ?.getBuiltinModule;
  if (url.startsWith("file:") && getBuiltin) {
    const fs = getBuiltin("node:fs") as { promises: { readFile(p: string): Promise<Uint8Array> } };
    const nodeUrl = getBuiltin("node:url") as { fileURLToPath(u: string): string };
    return fs.promises.readFile(nodeUrl.fileURLToPath(url)).then((b) => WebAssembly.instantiate(b));
  }
  return fetch(url).then((res) => {
    if (!res.ok) throw new Error(`Failed to load cloth WASM (${res.status}): ${res.url || url}`);
    if (
      typeof WebAssembly.instantiateStreaming === "function" &&
      res.headers?.get("content-type")?.includes("application/wasm")
    )
      return WebAssembly.instantiateStreaming(res);
    return res.arrayBuffer().then((b) => WebAssembly.instantiate(b));
  });
}

/** Shared WebAssembly instance. Each active Cloth owns a separate allocation in its linear memory. */
export class ClothRuntime {
  private static _initialization: Promise<void> | null = null;
  private static _kernel: ClothKernel | null = null;
  private static _generation = 0;
  private static readonly _disposers: ((kernel: ClothKernel) => void)[] = [];
  /** @internal */
  static get _currentApi(): ClothKernel | null {
    return this._kernel ? this._api : null;
  }
  /** @internal */
  static get _api(): ClothKernel {
    if (!this._kernel) throw new Error("Await ClothRuntime.initialize() before simulating cloth.");
    return this._kernel;
  }
  /** @internal */
  static _onDispose(disposer: (kernel: ClothKernel) => void): void {
    this._disposers.push(disposer);
  }
  /** Load the kernel once, using the packaged SIMD or standard WASM binary by default. */
  static initialize(options?: ClothRuntimeOptions): Promise<void> {
    const gen = this._generation;
    return (this._initialization ||= this._load(options, gen).catch((e) => {
      if (this._generation === gen) this._initialization = null;
      throw e;
    }));
  }
  /** Tear down the active WebAssembly kernel and cached runtime resources so it can be re-initialized. */
  static dispose(): void {
    const kernel = this._kernel;
    this._generation++;
    this._initialization = this._kernel = null;
    if (!kernel) return;
    for (const fn of this._disposers) fn(kernel);
    trackedMeshBlobs.get(kernel.memory)?.forEach((b) => kernel.cloth_blob_destroy(b.handle));
    trackedMeshBlobs.delete(kernel.memory);
    modelMeshBlobs.delete(kernel.memory);
  }
  private static _load(opt: ClothRuntimeOptions | undefined, gen: number): Promise<void> {
    const simd = SystemInfo._detectSIMDSupported();
    const loader =
      opt?.wasmBinary !== undefined
        ? WebAssembly.instantiate(opt.wasmBinary)
        : loadWasmFromUrl(
            opt ? (simd && opt.wasmSIMDUrl) || opt.wasmUrl! : (capturedUrls?.[simd ? 1 : 0] ?? wasmUrl(simd))
          );
    return loader.then((source) => {
      if (gen !== this._generation) return;
      const exports = source.instance.exports;
      if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error("Expected cloth v2 WASM memory.");
      for (const name of AbiLayout.CLOTH_WASM_EXPORTS)
        if (name !== "memory" && typeof exports[name] !== "function")
          throw new Error(`Missing cloth v2 WASM export: ${name}`);
      const kernel = exports as unknown as Pick<ClothKernel, (typeof AbiLayout.CLOTH_WASM_EXPORTS)[number]>;
      this._kernel = kernel;
    });
  }
  private constructor() {}
}

/** A growth in *any* instance detaches all previous views into the shared memory. */
export class ClothMemory {
  readonly memory = ClothRuntime._api.memory;
  private _views?: {
    addresses: Uint32Array;
    bytes: Uint8Array;
    floats: Float32Array;
    words: Uint32Array;
    doubles: Float64Array;
    vertices: Float32Array;
    bounds: Float32Array;
  };
  get views() {
    const api = ClothRuntime._currentApi;
    if (!api || api.memory !== this.memory) throw new Error("Cloth session was invalidated by ClothRuntime.dispose().");
    const buffer = this.memory.buffer;
    if (this._views?.addresses.buffer !== buffer) {
      const addresses = new Uint32Array(buffer, this.handle, AbiLayout.SLOT_COUNT);
      this._views = {
        addresses,
        bytes: new Uint8Array(buffer),
        floats: new Float32Array(buffer),
        words: new Uint32Array(buffer),
        doubles: new Float64Array(buffer),
        vertices: new Float32Array(buffer, addresses[AbiLayout.SLOT_OUTPUT], this._vertexFloats),
        bounds: new Float32Array(buffer, addresses[AbiLayout.SLOT_BOUNDS], 6)
      };
    }
    return this._views;
  }
  constructor(
    readonly handle: number,
    private readonly _vertexFloats: number
  ) {}
}
