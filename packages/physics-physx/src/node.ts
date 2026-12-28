import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { _setWasmModuleLoader } from "./wasmLoader";

_setWasmModuleLoader(async (url: string): Promise<WebAssembly.Module> => {
  if (url.startsWith("file:")) {
    return WebAssembly.compile(await readFile(fileURLToPath(url)));
  }
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(url)) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch PhysX WebAssembly (${response.status}): ${url}`);
    }
    return WebAssembly.compile(await response.arrayBuffer());
  }
  return WebAssembly.compile(await readFile(url));
});

export * from "./index";
