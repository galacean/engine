import { ModelMesh, SystemInfo } from "@galacean/engine";
import type { ClothMemoryViews } from "./ClothAbi";
import { CLOTH_WASM_EXPORTS, ClothSlot } from "./ClothAbiLayout";
import { getModelMeshColliderBvh } from "./TopologyBaker";

export type ClothRuntimeOptions =
  | { wasmBinary: BufferSource; wasmUrl?: never; wasmSIMDUrl?: never }
  | { wasmUrl: string; wasmSIMDUrl?: string; wasmBinary?: never };

/** @internal Unified 16-export WebAssembly contract generated from `abi-schema.json`. */
export interface ClothKernel {
  readonly memory: WebAssembly.Memory;
  cloth_create_v2(
    particles: number,
    vertices: number,
    simTriangles: number,
    triangles: number,
    stretch: number,
    bend: number,
    flags: number
  ): number;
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
  cloth_step(
    handle: number,
    deltaTime: number,
    pins: number,
    colliders: number,
    targets: number,
    zones: number
  ): number;
  cloth_destroy(handle: number): void;
  cloth_fabric_create(
    particles: number,
    vertices: number,
    simTriangles: number,
    triangles: number,
    stretch: number,
    bend: number,
    flags: number
  ): number;
  cloth_fabric_cook(fabric: number, winding: number): void;
  cloth_create_from_fabric(fabric: number, pinCapacity: number): number;
  cloth_fabric_destroy(fabric: number): void;
  cloth_blob_create(len: number): number;
  cloth_blob_destroy(handle: number): void;
  cloth_inter_collide(a: number, b: number, distance: number, stiffness: number): number;
  cloth_apply_impulse(
    handle: number,
    ix: number,
    iy: number,
    iz: number,
    px: number,
    py: number,
    pz: number,
    radius: number
  ): void;
  cloth_set_particle(handle: number, index: number, x: number, y: number, z: number, resetVelocity: number): number;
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
  readonly blob: ClothBlobHandle;
  readonly boundingRadius: number;
}

type FinalizedBlobRef = { memory: WebAssembly.Memory; blobs: ClothBlobHandle[] };

const modelMeshBlobs = new WeakMap<WebAssembly.Memory, WeakMap<ModelMesh, Map<string, CachedMeshBlob>>>();
const trackedMeshBlobs = new WeakMap<WebAssembly.Memory, Set<ClothBlobHandle>>();
const meshCleanup =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<FinalizedBlobRef>((ref) => {
        const api = ClothRuntime._currentApi;
        if (!api || api.memory !== ref.memory) return;
        const active = trackedMeshBlobs.get(ref.memory);
        for (let i = 0; i < ref.blobs.length; i++) {
          const blob = ref.blobs[i];
          if (!active || active.delete(blob)) api.cloth_blob_destroy(blob.handle);
        }
      })
    : null;

/** @internal Upload an immutable `Float32Array` blob into WASM memory and return its handle/ID. */
export function uploadClothBlob(data: Float32Array): ClothBlobHandle {
  const api = ClothRuntime._api;
  const handle = api.cloth_blob_create(data.length);
  const buf = api.memory.buffer;
  const words = new Uint32Array(buf);
  const base = handle >>> 2;
  const ptr = words[base];
  const len = words[base + 1];
  const id = words[base + 2];
  if (data.length > 0 && ptr) new Float32Array(buf, ptr, len).set(data);
  return { handle, id, len, ptr, memory: api.memory };
}

/** @internal Release a `ClothBlobHandle` owned by the currently active WASM memory. */
export function releaseClothBlob(blob: ClothBlobHandle | null | undefined): void {
  if (!blob) return;
  const api = ClothRuntime._currentApi;
  if (api && api.memory === blob.memory) api.cloth_blob_destroy(blob.handle);
}

/** @internal Upload (once) and reuse an immutable mesh collider BVH blob per `(memory, mesh, scale)`. */
export function getModelMeshBlob(mesh: ModelMesh, sx: number, sy: number, sz: number): CachedMeshBlob | null {
  const api = ClothRuntime._api;
  const memory = api.memory;
  let perMesh = modelMeshBlobs.get(memory);
  if (!perMesh) {
    perMesh = new WeakMap();
    modelMeshBlobs.set(memory, perMesh);
  }
  let byScale = perMesh.get(mesh);
  if (!byScale) {
    byScale = new Map();
    perMesh.set(mesh, byScale);
  }
  const key = `${sx},${sy},${sz}`;
  let entry = byScale.get(key);
  if (!entry) {
    const bvh = getModelMeshColliderBvh(mesh, sx, sy, sz);
    if (!bvh.data.length) return null;
    const blob = uploadClothBlob(bvh.data);
    entry = { blob, boundingRadius: bvh.boundingRadius };
    byScale.set(key, entry);
    let set = trackedMeshBlobs.get(memory);
    if (!set) {
      set = new Set();
      trackedMeshBlobs.set(memory, set);
    }
    set.add(blob);
    meshCleanup?.register(mesh, { memory, blobs: [blob] });
  }
  return entry;
}

function getPackagedWasmUrl(simd: boolean): string {
  return simd
    ? new URL("../libs/cloth.simd.wasm", import.meta.url).href
    : new URL("../libs/cloth.wasm", import.meta.url).href;
}

// A classic script's URL is available only while its module is evaluating.
const capturedRuntimeUrls =
  typeof document !== "undefined" && document.currentScript?.getAttribute("src")
    ? [getPackagedWasmUrl(false), getPackagedWasmUrl(true)]
    : undefined;

async function loadWasmFromUrl(url: string): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  if (url.startsWith("file:")) {
    const getBuiltin = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
      ?.getBuiltinModule;
    if (getBuiltin) {
      const fs = getBuiltin("node:fs") as { promises: { readFile(path: string): Promise<Uint8Array> } };
      const nodeUrl = getBuiltin("node:url") as { fileURLToPath(u: string): string };
      return WebAssembly.instantiate(await fs.promises.readFile(nodeUrl.fileURLToPath(url)));
    }
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load cloth WASM (${response.status}): ${response.url || url}`);
  if (
    typeof WebAssembly.instantiateStreaming === "function" &&
    response.headers?.get("content-type")?.includes("application/wasm")
  ) {
    return WebAssembly.instantiateStreaming(response);
  }
  return WebAssembly.instantiate(await response.arrayBuffer());
}

/** Shared WebAssembly instance. Each active Cloth owns a separate allocation in its linear memory. */
export class ClothRuntime {
  private static _initialization: Promise<void> | null = null;
  private static _kernel: ClothKernel | null = null;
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
    return (this._initialization ||= this._load(options).catch((error) => {
      this._initialization = null;
      throw error;
    }));
  }

  /** Tear down the active WebAssembly kernel and cached runtime resources so it can be re-initialized. */
  static dispose(): void {
    const kernel = this._kernel;
    this._initialization = null;
    this._kernel = null;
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

  private static async _load(options?: ClothRuntimeOptions): Promise<void> {
    let source: WebAssembly.WebAssemblyInstantiatedSource;
    if (options?.wasmBinary !== undefined) {
      source = await WebAssembly.instantiate(options.wasmBinary);
    } else {
      const supportsSIMD = SystemInfo._detectSIMDSupported();
      const url = options
        ? (supportsSIMD && options.wasmSIMDUrl) || options.wasmUrl
        : (capturedRuntimeUrls?.[supportsSIMD ? 1 : 0] ?? getPackagedWasmUrl(supportsSIMD));
      source = await loadWasmFromUrl(url);
    }
    const exports = source.instance.exports;
    if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error("Expected cloth v2 WASM memory.");
    for (let i = 0, n = CLOTH_WASM_EXPORTS.length; i < n; i++) {
      const name = CLOTH_WASM_EXPORTS[i];
      if (name !== "memory" && typeof exports[name] !== "function") {
        throw new Error(`Missing cloth v2 WASM export: ${name}`);
      }
    }
    this._kernel = exports as unknown as ClothKernel;
  }

  private constructor() {}
}

/** A growth in *any* instance detaches all previous views into the shared memory. */
export class ClothMemory {
  private _views?: ClothMemoryViews;

  get views(): ClothMemoryViews {
    const buffer = ClothRuntime._api.memory.buffer;
    if (this._views?.addresses.buffer !== buffer) {
      const addresses = new Uint32Array(buffer, this.handle, ClothSlot.Count);
      this._views = {
        addresses,
        bytes: new Uint8Array(buffer),
        floats: new Float32Array(buffer),
        words: new Uint32Array(buffer),
        doubles: new Float64Array(buffer),
        vertices: new Float32Array(buffer, addresses[ClothSlot.Output], this._vertexFloats),
        bounds: new Float32Array(buffer, addresses[ClothSlot.Bounds], 6)
      };
    }
    return this._views;
  }

  constructor(
    readonly handle: number,
    private readonly _vertexFloats: number
  ) {}
}
