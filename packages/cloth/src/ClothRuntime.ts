import { SystemInfo } from "@galacean/engine";
import { ClothMemoryViews, ClothSlot } from "./ClothAbi";

export type ClothRuntimeOptions =
  | { wasmBinary: BufferSource; wasmUrl?: never; wasmSIMDUrl?: never }
  | { wasmUrl: string; wasmSIMDUrl?: string; wasmBinary?: never };

interface Kernel {
  memory: WebAssembly.Memory;
  cloth_create_v2(
    particles: number,
    vertices: number,
    simTriangles: number,
    triangles: number,
    stretch: number,
    bend: number,
    flags: number
  ): number;
  cloth_reserve(handle: number, colliders: number, targets: number, zones: number): void;
  cloth_reset(handle: number, winding: number): void;
  cloth_clear_inertia(handle: number): void;
  cloth_transport(
    handle: number,
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number
  ): void;
  cloth_step(
    handle: number,
    deltaTime: number,
    pins: number,
    colliders: number,
    targets: number,
    zones: number
  ): number;
  cloth_destroy(handle: number): void;
}

/** @internal Immutable cooked mesh/topology shared across compatible Cloth instances. */
export interface FabricKernel extends Kernel {
  cloth_fabric_create(
    particles: number,
    vertices: number,
    simTriangles: number,
    triangles: number,
    stretch: number,
    bend: number,
    flags: number
  ): number;
  cloth_fabric_set_shear_split?(fabric: number, primaryStretchCount: number): void;
  cloth_fabric_cook(fabric: number, winding: number): void;
  cloth_create_from_fabric(fabric: number, pinCapacity: number): number;
  cloth_fabric_destroy(fabric: number): void;
}

/** @internal Phase 4 & Phase 6/7 kernel extensions. */
export interface ExtendedKernel extends Kernel {
  cloth_reserve_planes(handle: number, planes: number): void;
  cloth_reserve_slot?(handle: number, slot: number, count: number): void;
  cloth_is_sleeping(handle: number): number;
  cloth_inter_collide(a: number, b: number, distance: number, stiffness: number): number;
  cloth_set_shear_split?(handle: number, primaryStretchCount: number): void;
  cloth_apply_impulse?(
    handle: number,
    ix: number,
    iy: number,
    iz: number,
    px: number,
    py: number,
    pz: number,
    radius: number
  ): void;
  cloth_set_particle?(handle: number, index: number, x: number, y: number, z: number, resetVelocity: number): number;
  cloth_set_simulation_frame?(
    handle: number,
    localSpace: number,
    ox: number,
    oy: number,
    oz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    prevOx: number,
    prevOy: number,
    prevOz: number,
    prevQx: number,
    prevQy: number,
    prevQz: number,
    prevQw: number,
    republish: number
  ): void;
}

/** @internal */
export function getFabricKernel(kernel: Kernel | FabricKernel): FabricKernel | undefined {
  return "cloth_fabric_create" in kernel ? kernel : undefined;
}

/** @internal */
export function getExtendedKernel(kernel: Kernel | ExtendedKernel): ExtendedKernel | undefined {
  return "cloth_reserve_slot" in kernel || "cloth_reserve_planes" in kernel ? kernel : undefined;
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
  private static _kernel: Kernel;

  /**
   * @internal
   */
  static get _api(): Kernel {
    if (!this._kernel) throw new Error("Await ClothRuntime.initialize() before simulating cloth.");
    return this._kernel;
  }

  /** Load the kernel once, using the packaged SIMD or standard WASM binary by default. */
  static initialize(options?: ClothRuntimeOptions): Promise<void> {
    return (this._initialization ||= this._load(options).catch((error) => {
      this._initialization = null;
      throw error;
    }));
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
    const functions = [
      "cloth_create_v2",
      "cloth_reserve",
      "cloth_reset",
      "cloth_clear_inertia",
      "cloth_transport",
      "cloth_step",
      "cloth_destroy"
    ];
    if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error("Expected cloth v2 WASM memory.");
    for (let i = 0, n = functions.length; i < n; i++) {
      if (typeof exports[functions[i]] !== "function") throw new Error(`Missing cloth v2 WASM export: ${functions[i]}`);
    }
    if ("cloth_fabric_create" in exports) {
      for (const name of [
        "cloth_fabric_create",
        "cloth_fabric_cook",
        "cloth_create_from_fabric",
        "cloth_fabric_destroy"
      ]) {
        if (typeof exports[name] !== "function") throw new Error(`Missing cloth fabric WASM export: ${name}`);
      }
    }
    if ("cloth_reserve_slot" in exports || "cloth_reserve_planes" in exports) {
      for (const name of ["cloth_reserve_planes", "cloth_is_sleeping", "cloth_inter_collide"]) {
        if (typeof exports[name] !== "function") throw new Error(`Missing cloth extended WASM export: ${name}`);
      }
      if ("cloth_reserve_slot" in exports && typeof exports.cloth_reserve_slot !== "function") {
        throw new Error("Missing cloth extended WASM export: cloth_reserve_slot");
      }
    }
    this._kernel = exports as unknown as Kernel;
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
