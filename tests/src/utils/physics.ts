import { PhysXPhysics, PhysXRuntimeMode } from "@galacean/engine-physics-physx";
import { expect, vi } from "vitest";

export function createPhysics(requestedRuntimeMode?: PhysXRuntimeMode): PhysXPhysics {
  const mode = import.meta.env.VITE_PHYSX_RUNTIME_MODE;
  const runtimeMode =
    requestedRuntimeMode ??
    (mode === "wasm"
      ? PhysXRuntimeMode.WebAssembly
      : mode === "simd"
        ? PhysXRuntimeMode.WebAssemblySIMD
        : PhysXRuntimeMode.Auto);
  return new PhysXPhysics(runtimeMode, {
    wasmModeUrl: new URL("../../../packages/physics-physx/libs/physx.release.js", import.meta.url).href,
    wasmSIMDModeUrl: new URL("../../../packages/physics-physx/libs/physx.release.simd.js", import.meta.url).href
  });
}

export function expectRejectedValues<K extends string>(target: Record<K, number>, key: K, values: number[]): void {
  const previous = target[key];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const value of values) {
      target[key] = value;
      expect(target[key]).toBe(previous);
      expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(key));
      error.mockClear();
    }
  } finally {
    error.mockRestore();
  }
}
