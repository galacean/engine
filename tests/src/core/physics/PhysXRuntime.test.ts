import { PhysXRuntimeMode } from "@galacean/engine-physics-physx";
import { expect, it } from "vitest";

it.each([
  ["standard", PhysXRuntimeMode.WebAssembly],
  ["SIMD", PhysXRuntimeMode.WebAssemblySIMD]
] as const)("steps and restarts %s PhysX in a module Worker", async (_, mode) => {
  const worker = new Worker(new URL("./fixtures/physxModuleWorker.ts", import.meta.url), { type: "module" });
  try {
    const result = await new Promise<{ before: boolean; after: boolean; afterRestart: boolean; y: number }>(
      (resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = ({ message }) => reject(new Error(message));
        worker.postMessage(mode);
      }
    );
    expect(result).toMatchObject({ before: true, after: false, afterRestart: true });
    expect(result.y).toBeLessThan(5);
  } finally {
    worker.terminate();
  }
});
