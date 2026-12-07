import { ModelMesh, SystemInfo } from "@galacean/engine";
import type { ClothMemoryViews } from "./ClothAbi";
import * as A from "./ClothAbiLayout";
import { buildModelMeshColliderBvh } from "./ClothBvh";

export type ClothRuntimeOptions =
  | { wasmBinary: BufferSource; wasmUrl?: never; wasmSIMDUrl?: never }
  | { wasmUrl: string; wasmSIMDUrl?: string; wasmBinary?: never };

/** @internal Unified 16-export WebAssembly contract generated from `abi-schema.json`. */
export interface ClothKernel {
  readonly memory: WebAssembly.Memory;
  cloth_create_v2(p: number, v: number, st: number, t: number, s: number, b: number, flags: number): number;
  cloth_reset(handle: number, winding: number): void;
  cloth_transport(
    handle: number,
    c0x: number,
    c0y: number,
    c0z: number,
    dpx: number,
    dpy: number,
    dpz: number,
    dqx: number,
    dqy: number,
    dqz: number,
    dqw: number,
    republish: number
  ): void;
  cloth_reserve_slot(handle: number, slot: number, count: number): void;
  cloth_step(h: number, dt: number, pins: number, colliders: number, targets: number, zones: number): number;
  cloth_destroy(handle: number): void;
  cloth_fabric_create(p: number, v: number, st: number, t: number, s: number, b: number, flags: number): number;
  cloth_fabric_cook(fabric: number, winding: number): void;
  cloth_create_from_fabric(fabric: number, pinCapacity: number): number;
  cloth_fabric_destroy(fabric: number): void;
  cloth_blob_create(len: number): number;
  cloth_blob_destroy(handle: number): void;
  cloth_inter_collide(a: number, b: number, distance: number, stiffness: number): number;
  cloth_apply_impulse(
    h: number,
    ix: number,
    iy: number,
    iz: number,
    px: number,
    py: number,
    pz: number,
    r: number
  ): void;
  cloth_set_particle(h: number, index: number, x: number, y: number, z: number, resetVelocity: number): number;
}

/** @internal Immutable shared static float buffer in WASM linear memory. */
export interface ClothBlobHandle {
  readonly handle: number;
  readonly id: number;
  readonly len: number;
  readonly ptr: number;
  readonly memory: WebAssembly.Memory;
}

interface CachedMeshBlob {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly blob: ClothBlobHandle;
  readonly boundingRadius: number;
}

const MAX_MESH_SCALE_BLOBS = 8;
const modelMeshBlobs = new WeakMap<WebAssembly.Memory, WeakMap<ModelMesh, CachedMeshBlob[]>>();
const trackedMeshBlobs = new WeakMap<WebAssembly.Memory, Set<ClothBlobHandle>>();
const meshCleanup =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<{ memory: WebAssembly.Memory; entries: CachedMeshBlob[] }>((ref) => {
        const api = ClothRuntime._currentApi;
        if (!api || api.memory !== ref.memory) return;
        const active = trackedMeshBlobs.get(ref.memory);
        for (let i = 0; i < ref.entries.length; i++) {
          const blob = ref.entries[i].blob;
          if (!active || active.delete(blob)) api.cloth_blob_destroy(blob.handle);
        }
      })
    : null;

/** @internal Upload an immutable `Float32Array` blob into WASM memory and return its handle/ID. */
export function uploadClothBlob(data: Float32Array): ClothBlobHandle {
  const api = ClothRuntime._api,
    handle = api.cloth_blob_create(data.length);
  if (!handle) throw new RangeError("Cloth collider blob exceeds WASM capacity.");
  const buf = api.memory.buffer,
    words = new Uint32Array(buf),
    base = handle >>> 2,
    ptr = words[base],
    len = words[base + 1],
    id = words[base + 2];
  if (data.length > 0 && ptr) new Float32Array(buf, ptr, len).set(data);
  return { handle, id, len, ptr, memory: api.memory };
}

/** @internal Release a `ClothBlobHandle` owned by the currently active WASM memory. */
export function releaseClothBlob(blob: ClothBlobHandle | null | undefined): void {
  if (!blob) return;
  const api = ClothRuntime._currentApi;
  if (api && api.memory === blob.memory) api.cloth_blob_destroy(blob.handle);
}

/** @internal Upload and reuse a bounded LRU cache of mesh collider BVH blobs per `(memory, mesh, scale)`. */
export function getModelMeshBlob(mesh: ModelMesh, sx: number, sy: number, sz: number): CachedMeshBlob | null {
  const api = ClothRuntime._api,
    memory = api.memory;
  let perMesh = modelMeshBlobs.get(memory);
  if (!perMesh) modelMeshBlobs.set(memory, (perMesh = new WeakMap()));
  let entries = perMesh.get(mesh);
  if (!entries) {
    perMesh.set(mesh, (entries = []));
    meshCleanup?.register(mesh, { memory, entries });
  }
  for (let i = 0; i < entries.length; i++) {
    const hit = entries[i];
    if (hit.sx === sx && hit.sy === sy && hit.sz === sz) {
      if (i > 0) {
        entries.splice(i, 1);
        entries.unshift(hit);
      }
      return hit;
    }
  }
  const bvh = buildModelMeshColliderBvh(mesh, sx, sy, sz);
  if (!bvh.data.length) return null;
  const blob = uploadClothBlob(bvh.data);
  const entry: CachedMeshBlob = { sx, sy, sz, blob, boundingRadius: bvh.boundingRadius };
  let set = trackedMeshBlobs.get(memory);
  if (!set) trackedMeshBlobs.set(memory, (set = new Set()));
  if (entries.length >= MAX_MESH_SCALE_BLOBS) {
    const evicted = entries.pop()!;
    set.delete(evicted.blob);
    api.cloth_blob_destroy(evicted.blob.handle);
  }
  entries.unshift(entry);
  set.add(blob);
  return entry;
}

function getPackagedWasmUrl(simd: boolean): string {
  return new URL(simd ? "../libs/cloth.simd.wasm" : "../libs/cloth.wasm", import.meta.url).href;
}

const capturedRuntimeUrls =
  typeof document !== "undefined" && document.currentScript?.getAttribute("src")
    ? [getPackagedWasmUrl(false), getPackagedWasmUrl(true)]
    : undefined;

function loadWasmFromUrl(url: string): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  if (url.startsWith("file:")) {
    const getBuiltin = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
      ?.getBuiltinModule;
    if (getBuiltin) {
      const fs = getBuiltin("node:fs") as { promises: { readFile(path: string): Promise<Uint8Array> } };
      const nodeUrl = getBuiltin("node:url") as { fileURLToPath(u: string): string };
      return fs.promises.readFile(nodeUrl.fileURLToPath(url)).then((bytes) => WebAssembly.instantiate(bytes));
    }
  }
  return fetch(url).then((res) => {
    if (!res.ok) throw new Error(`Failed to load cloth WASM (${res.status}): ${res.url || url}`);
    if (
      typeof WebAssembly.instantiateStreaming === "function" &&
      res.headers?.get("content-type")?.includes("application/wasm")
    ) {
      return WebAssembly.instantiateStreaming(res);
    }
    return res.arrayBuffer().then((buffer) => WebAssembly.instantiate(buffer));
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
    return (this._initialization ||= this._load(options, gen).catch((error) => {
      if (this._generation === gen) this._initialization = null;
      throw error;
    }));
  }

  /** Tear down the active WebAssembly kernel and cached runtime resources so it can be re-initialized. */
  static dispose(): void {
    const kernel = this._kernel;
    this._generation++;
    this._initialization = this._kernel = null;
    if (!kernel) return;
    for (let i = 0; i < this._disposers.length; i++) this._disposers[i](kernel);
    const blobs = trackedMeshBlobs.get(kernel.memory);
    if (blobs) {
      blobs.forEach((blob) => kernel.cloth_blob_destroy(blob.handle));
      blobs.clear();
      trackedMeshBlobs.delete(kernel.memory);
    }
    modelMeshBlobs.delete(kernel.memory);
  }

  private static _load(options: ClothRuntimeOptions | undefined, gen: number): Promise<void> {
    const loader =
      options?.wasmBinary !== undefined
        ? WebAssembly.instantiate(options.wasmBinary)
        : loadWasmFromUrl(
            (() => {
              const simd = SystemInfo._detectSIMDSupported();
              return options
                ? (simd && options.wasmSIMDUrl) || options.wasmUrl
                : (capturedRuntimeUrls?.[simd ? 1 : 0] ?? getPackagedWasmUrl(simd));
            })()
          );
    return loader.then((source) => {
      if (gen !== this._generation) return;
      const exports = source.instance.exports;
      if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error("Expected cloth v2 WASM memory.");
      for (let i = 0, n = A.CLOTH_WASM_EXPORTS.length; i < n; i++) {
        const name = A.CLOTH_WASM_EXPORTS[i];
        if (name !== "memory" && typeof exports[name] !== "function") {
          throw new Error(`Missing cloth v2 WASM export: ${name}`);
        }
      }
      this._kernel = exports as unknown as ClothKernel;
    });
  }

  private constructor() {}
}

/** A growth in *any* instance detaches all previous views into the shared memory. */
export class ClothMemory {
  readonly memory: WebAssembly.Memory;
  private _views?: ClothMemoryViews;

  get views(): ClothMemoryViews {
    const api = ClothRuntime._currentApi;
    if (!api || api.memory !== this.memory) {
      throw new Error("Cloth session was invalidated by ClothRuntime.dispose().");
    }
    const buffer = this.memory.buffer;
    if (this._views?.addresses.buffer !== buffer) {
      const addresses = new Uint32Array(buffer, this.handle, A.SLOT_COUNT);
      this._views = {
        addresses,
        bytes: new Uint8Array(buffer),
        floats: new Float32Array(buffer),
        words: new Uint32Array(buffer),
        doubles: new Float64Array(buffer),
        vertices: new Float32Array(buffer, addresses[A.SLOT_OUTPUT], this._vertexFloats),
        bounds: new Float32Array(buffer, addresses[A.SLOT_BOUNDS], 6)
      };
    }
    return this._views;
  }

  constructor(
    readonly handle: number,
    private readonly _vertexFloats: number
  ) {
    this.memory = ClothRuntime._api.memory;
  }
}
