import { type MeshRenderer, SystemInfo } from "@galacean/engine";
import * as AbiLayout from "./ClothAbiLayout";
import type { IClothBackend } from "./ClothBackend";
import type { ClothSession } from "./ClothSession";
import { WasmClothBackend, WasmClothKernel } from "./WasmClothBackend";

export const liveSessions = new Map<MeshRenderer, ClothSession>();

/** Self-hosted binaries must come from the same package version as the cloth runtime. */
export type ClothRuntimeOptions =
  | { wasmBinary: BufferSource; wasmUrl?: never; wasmSIMDUrl?: never }
  | { wasmUrl: string; wasmSIMDUrl?: string; wasmBinary?: never };

const wasmUrl = (simd: boolean) =>
  (simd ? new URL("../libs/cloth.simd.wasm", import.meta.url) : new URL("../libs/cloth.wasm", import.meta.url)).href;
const capturedUrls =
  typeof document !== "undefined" && document.currentScript?.getAttribute("src")
    ? [wasmUrl(false), wasmUrl(true)]
    : undefined;

async function loadWasmFromUrl(url: string, active: () => boolean) {
  const getBuiltin = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    ?.getBuiltinModule;
  let bytes: BufferSource;
  if (url.startsWith("file:") && getBuiltin) {
    const fs = getBuiltin("node:fs") as { promises: { readFile(p: string): Promise<Uint8Array> } };
    const nodeUrl = getBuiltin("node:url") as { fileURLToPath(u: string): string };
    bytes = await fs.promises.readFile(nodeUrl.fileURLToPath(url));
  } else {
    const res = await fetch(url);
    if (!active()) return;
    if (!res.ok) throw new Error(`Failed to load cloth WASM (${res.status}): ${res.url || url}`);
    if (
      typeof WebAssembly.instantiateStreaming === "function" &&
      res.headers?.get("content-type")?.includes("application/wasm")
    )
      return WebAssembly.instantiateStreaming(res);
    bytes = await res.arrayBuffer();
  }
  if (active()) return WebAssembly.instantiate(bytes);
}

/** Shared cloth simulation backend lifecycle manager. */
export class ClothRuntime {
  private static _initialization: { promise: Promise<void>; reject: (error: unknown) => void } | null = null;
  private static _backend: IClothBackend | null = null;

  /** Currently active cloth backend, or `null` if not initialized. */
  static get backend(): IClothBackend | null {
    return this._backend;
  }

  /**
   * @internal
   */
  static get _requireBackend(): IClothBackend {
    if (!this._backend) throw new Error("Await ClothRuntime.initialize() or call ClothRuntime.setBackend() first.");
    return this._backend;
  }

  /**
   * Load the default WebAssembly backend once, using SIMD when supported.
   * The pending promise rejects if dispose() or setBackend() interrupts initialization.
   */
  static initialize(options?: ClothRuntimeOptions): Promise<void> {
    if (this._backend) return Promise.resolve();
    if (this._initialization) return this._initialization.promise;

    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((onReady, onError) => {
      resolve = onReady;
      reject = onError;
    });
    // Loader hooks may synchronously call initialize() or dispose().
    const task = (this._initialization = { promise, reject });
    this._load(options, () => this._initialization === task).then(
      (kernel) => {
        if (!kernel || this._initialization !== task) return;
        this._initialization = null;
        this._backend = new WasmClothBackend(kernel);
        resolve();
      },
      (error) => {
        if (this._initialization === task) this._initialization = null;
        reject(error);
      }
    );
    return promise;
  }

  /** Install a custom `IClothBackend`, tearing down any previously active backend and live cloth sessions. */
  static setBackend(backend: IClothBackend): void {
    if (this._backend === backend) return;
    this._replaceBackend(backend);
  }

  /** Tear down the active backend and cached runtime resources so it can be re-initialized or swapped. */
  static dispose(): void {
    this._replaceBackend(null);
  }

  private static _replaceBackend(next: IClothBackend | null): void {
    const backend = this._backend;
    this._initialization?.reject(new Error("Cloth runtime initialization cancelled."));
    this._initialization = null;
    this._backend = next;
    if (!backend) return;
    liveSessions.forEach((session) => {
      if (session.backend === backend) session.owner._invalidateSession();
    });
    backend.dispose();
  }

  private static async _load(opt: ClothRuntimeOptions | undefined, active: () => boolean) {
    const simd = SystemInfo._detectSIMDSupported();
    const source =
      opt?.wasmBinary !== undefined
        ? await WebAssembly.instantiate(opt.wasmBinary)
        : await loadWasmFromUrl(
            opt ? (simd && opt.wasmSIMDUrl) || opt.wasmUrl! : (capturedUrls?.[simd ? 1 : 0] ?? wasmUrl(simd)),
            active
          );
    if (!source || !active()) return;
    const exports = source.instance.exports;
    if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error("Expected cloth WASM memory.");
    const names = AbiLayout.CLOTH_WASM_EXPORTS;
    for (let i = 0, n = names.length; i < n; i++) {
      const name = names[i];
      if (name !== "memory" && typeof exports[name] !== "function")
        throw new Error(`Missing cloth WASM export: ${name}`);
    }
    return exports as unknown as Pick<WasmClothKernel, (typeof names)[number]>;
  }

  private constructor() {}
}
