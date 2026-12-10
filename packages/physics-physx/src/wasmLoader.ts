export type WasmModuleLoader = (url: string) => Promise<WebAssembly.Module>;

const wasmModuleCache = new Map<string, Promise<WebAssembly.Module>>();
let loadWasmBytes: WasmModuleLoader = fetchAndCompile;

/**
 * @internal
 */
export function _setWasmModuleLoader(loader: WasmModuleLoader): void {
  loadWasmBytes = loader;
}

/**
 * @internal
 */
export function loadWasmModule(url: string): Promise<WebAssembly.Module> {
  let cached = wasmModuleCache.get(url);
  if (!cached) {
    cached = loadWasmBytes(url).catch((error) => {
      wasmModuleCache.delete(url);
      throw error;
    });
    wasmModuleCache.set(url, cached);
  }
  return cached;
}

async function fetchAndCompile(url: string): Promise<WebAssembly.Module> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch PhysX WebAssembly (${response.status}): ${url}`);
  }
  if (
    typeof WebAssembly.compileStreaming === "function" &&
    response.headers.get("content-type")?.includes("application/wasm")
  ) {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}
