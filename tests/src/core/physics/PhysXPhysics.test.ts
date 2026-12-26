import { PhysXPhysics, PhysXRuntimeMode } from "@galacean/engine-physics-physx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPhysics } from "../../utils/physics";

function createMockPhysics(script = "") {
  const factory = vi.fn().mockResolvedValue({ _pxInitV1: () => 0x50580001, _pxDestroy: vi.fn() });
  vi.stubGlobal("PHYSX", factory);
  const physics = new PhysXPhysics(PhysXRuntimeMode.WebAssembly, { wasmModeUrl: `data:text/javascript,${script}` });
  return { physics, factory };
}

describe("PhysXPhysics initialization", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("cancels a pending initialization without invalidating its replacement", async ({ onTestFinished }) => {
    // Predeclare the global so the real script's `var PHYSX` can be removed after the test.
    vi.stubGlobal("PHYSX", undefined);
    const physics = createPhysics();
    onTestFinished(() => physics.destroy());

    const first = physics.initialize();
    physics.destroy();
    const second = physics.initialize();
    expect(physics.initialize()).toBe(second);
    await expect(first).rejects.toThrow("destroyed");
    await second;
    expect(physics.initialize()).toBe(second);
  });

  it("skips the factory when destroyed while the script is loading", async () => {
    const { physics, factory } = createMockPhysics("cancelPhysics()");
    vi.stubGlobal("cancelPhysics", () => physics.destroy());

    await expect(physics.initialize()).rejects.toThrow("destroyed");
    expect(factory).not.toHaveBeenCalled();
  });

  it("ignores a runtime that finishes loading after a restart", async () => {
    const { physics, factory } = createMockPhysics();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const oldRuntime = { _pxInitV1: vi.fn() };
    factory.mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return oldRuntime;
    });

    const first = physics.initialize();
    await started.promise;
    physics.destroy();
    const second = physics.initialize();
    await second;

    finish.resolve();
    await expect(first).rejects.toThrow("destroyed");
    expect(oldRuntime._pxInitV1).not.toHaveBeenCalled();
    expect(physics.initialize()).toBe(second);
  });

  it("allows retry after a failed initialization", async () => {
    const { physics, factory } = createMockPhysics();
    factory.mockRejectedValueOnce(new Error("load failed"));
    await expect(physics.initialize()).rejects.toThrow("load failed");
    await physics.initialize();
  });
});
