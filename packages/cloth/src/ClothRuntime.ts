import { SystemInfo } from "@galacean/engine";
import { ClothMemoryViews, ClothSlot } from "./ClothAbi";
import { batchV1, standard } from "./wasm.generated";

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

/** @internal The four members share a batch until it is released. */
export interface BatchKernel extends Kernel {
  cloth_batch4_create(a: number, b: number, c: number, d: number, targets: number): number;
  cloth_batch4_step(batch: number, dt: number, pins: number, colliders: number, targets: number, zones: number): void;
  cloth_batch4_consumed(batch: number): number;
  cloth_batch4_destroy(batch: number): void;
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

/** @internal Phase 4 & Phase 6 kernel extensions. */
export interface ExtendedKernel extends Kernel {
  cloth_reserve_planes(handle: number, planes: number): void;
  cloth_is_sleeping(handle: number): number;
  cloth_inter_collide(a: number, b: number, distance: number, stiffness: number): number;
  cloth_reserve_heightfields?(handle: number, floats: number): void;
  cloth_reserve_mesh_colliders?(handle: number, floats: number): void;
  cloth_reserve_coupling?(handle: number, colliders: number, pins: number): void;
  cloth_reserve_self_mask?(handle: number, particles: number): void;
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
export function getBatchKernel(kernel: Kernel | BatchKernel): BatchKernel | undefined {
  return "cloth_batch4_create" in kernel ? kernel : undefined;
}

/** @internal */
export function getFabricKernel(kernel: Kernel | FabricKernel): FabricKernel | undefined {
  return "cloth_fabric_create" in kernel ? kernel : undefined;
}

/** @internal */
export function getExtendedKernel(kernel: Kernel | ExtendedKernel): ExtendedKernel | undefined {
  return "cloth_reserve_planes" in kernel ? kernel : undefined;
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

  /** Load the kernel once, using the embedded SIMD or standard binary by default. */
  static initialize(options?: ClothRuntimeOptions): Promise<void> {
    return (this._initialization ||= this._load(options).catch((error) => {
      this._initialization = null;
      throw error;
    }));
  }

  private static async _load(options?: ClothRuntimeOptions): Promise<void> {
    let bytes: BufferSource;
    if (options?.wasmBinary !== undefined) {
      bytes = options.wasmBinary;
    } else {
      const supportsSIMD = SystemInfo._detectSIMDSupported();
      if (options) {
        const response = await fetch((supportsSIMD && options.wasmSIMDUrl) || options.wasmUrl);
        if (!response.ok) throw new Error(`Failed to load cloth WASM (${response.status}): ${response.url}`);
        bytes = await response.arrayBuffer();
      } else {
        bytes = Uint8Array.from(atob(supportsSIMD ? batchV1 : standard), (c) => c.charCodeAt(0));
      }
    }
    const { instance } = await WebAssembly.instantiate(bytes);
    const exports = instance.exports;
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
    if ("cloth_batch4_create" in exports) {
      for (const name of [
        "cloth_batch4_create",
        "cloth_batch4_step",
        "cloth_batch4_consumed",
        "cloth_batch4_destroy"
      ]) {
        if (typeof exports[name] !== "function") throw new Error(`Missing cloth batch v1 WASM export: ${name}`);
      }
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
    if ("cloth_reserve_planes" in exports) {
      for (const name of ["cloth_reserve_planes", "cloth_is_sleeping", "cloth_inter_collide"]) {
        if (typeof exports[name] !== "function") throw new Error(`Missing cloth extended WASM export: ${name}`);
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
