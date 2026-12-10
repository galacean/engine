import { SystemInfo } from "@galacean/engine";
import * as AbiLayout from "./ClothAbiLayout";
import type { IClothBackend } from "./ClothBackend";
import { WasmClothBackend, WasmClothKernel } from "./WasmClothBackend";

export type ClothRuntimeOptions =
  | { wasmBinary: BufferSource; wasmUrl?: never; wasmSIMDUrl?: never }
  | { wasmUrl: string; wasmSIMDUrl?: string; wasmBinary?: never };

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

/** Shared cloth simulation backend lifecycle manager. */
export class ClothRuntime {
  private static _initialization: Promise<void> | null = null;
  private static _backend: IClothBackend | null = null;
  private static _generation = 0;
  private static readonly _disposers: ((backend: IClothBackend) => void)[] = [];

  /** Currently active cloth backend, or `null` if not initialized. */
  static get backend(): IClothBackend | null {
    return this._backend;
  }

  /** @internal */
  static get _requireBackend(): IClothBackend {
    if (!this._backend) throw new Error("Await ClothRuntime.initialize() or call ClothRuntime.setBackend() first.");
    return this._backend;
  }

  /** @internal */
  static _onDispose(disposer: (backend: IClothBackend) => void): void {
    this._disposers.push(disposer);
  }

  /** Load the default WebAssembly backend once (SIMD when supported, scalar fallback otherwise). */
  static initialize(options?: ClothRuntimeOptions): Promise<void> {
    if (this._backend && !this._initialization) return Promise.resolve();
    const gen = this._generation;
    return (this._initialization ||= this._load(options, gen).catch((e) => {
      if (this._generation === gen) this._initialization = null;
      throw e;
    }));
  }

  /** Install a custom `IClothBackend`, tearing down any previously active backend and live cloth sessions. */
  static setBackend(backend: IClothBackend): void {
    if (this._backend === backend) return;
    this.dispose();
    this._backend = backend;
    this._initialization = Promise.resolve();
  }

  /** Tear down the active backend and cached runtime resources so it can be re-initialized or swapped. */
  static dispose(): void {
    const backend = this._backend;
    this._generation++;
    this._initialization = this._backend = null;
    if (!backend) return;
    for (let i = this._disposers.length - 1; i >= 0; i--) this._disposers[i](backend);
    backend.dispose();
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
      if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error("Expected cloth WASM memory.");
      for (const name of AbiLayout.CLOTH_WASM_EXPORTS)
        if (name !== "memory" && typeof exports[name] !== "function")
          throw new Error(`Missing cloth WASM export: ${name}`);
      const kernel = exports as unknown as Pick<WasmClothKernel, (typeof AbiLayout.CLOTH_WASM_EXPORTS)[number]>;
      this._backend = new WasmClothBackend(kernel);
    });
  }

  private constructor() {}
}
