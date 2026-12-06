import { describe, expect, it } from "vitest";
import { WaterCompileCache } from "../src/water/runtime/body/WaterCompileCache";
import type { WaterCompiledResource } from "../src/water/compiler/body/WaterCompiledResource";

function createStubResource(id: string, bytes = 1024): WaterCompiledResource & {
  refCount: number;
  disposeCalls: number;
} {
  let refCount = 0;
  let disposed = false;
  let disposeRequested = false;
  let disposeCalls = 0;
  return {
    id,
    memory: { totalBytes: bytes },
    get refCount() {
      return refCount;
    },
    get disposeCalls() {
      return disposeCalls;
    },
    get isDisposed() {
      return disposed;
    },
    get disposeRequested() {
      return disposeRequested;
    },
    retain() {
      refCount++;
    },
    release() {
      refCount = Math.max(0, refCount - 1);
      if (disposeRequested && refCount === 0) disposed = true;
    },
    dispose() {
      disposeCalls++;
      disposeRequested = true;
      if (refCount === 0) disposed = true;
    }
  } as unknown as WaterCompiledResource & { refCount: number; disposeCalls: number };
}

describe("WaterCompileCache idleEntryLimit and pruneUnused", () => {
  it("evicts and disposes unreferenced resources immediately when idleEntryLimit is 0 while keeping active ones", async () => {
    const cache = new WaterCompileCache({
      entryLimit: 8,
      budgetBytes: 1024 * 1024,
      idleEntryLimit: 0
    });
    const r1 = createStubResource("river-v1");
    const r2 = createStubResource("river-v2");

    const lease1 = await cache.acquire({
      key: "river-v1",
      compile: () => r1,
      validate: () => {},
      createBudgetExceededError: () => new Error("budget")
    });
    const lease2 = await cache.acquire({
      key: "river-v2",
      compile: () => r2,
      validate: () => {},
      createBudgetExceededError: () => new Error("budget")
    });

    expect(r1.isDisposed).toBe(false);
    expect(r2.isDisposed).toBe(false);

    // Retiring r1 drops its consumerCount to 0 -> evicted and disposed immediately.
    lease1.release();
    expect(r1.isDisposed).toBe(true);
    expect(r1.disposeCalls).toBeGreaterThanOrEqual(1);
    // Active r2 remains alive and cached.
    expect(r2.isDisposed).toBe(false);

    // Re-acquiring active r2 reuses the cached resource without recompiling.
    let recompiled = 0;
    const lease2b = await cache.acquire({
      key: "river-v2",
      compile: () => {
        recompiled++;
        return createStubResource("river-v2-dup");
      },
      validate: () => {},
      createBudgetExceededError: () => new Error("budget")
    });
    expect(recompiled).toBe(0);
    expect(lease2b.resource).toBe(r2);

    lease2.release();
    expect(r2.isDisposed).toBe(false);
    lease2b.release();
    expect(r2.isDisposed).toBe(true);
  });

  it("retains idle entries by default and evicts oldest idle entries on pruneUnused(maxIdle)", async () => {
    const cache = new WaterCompileCache({
      entryLimit: 8,
      budgetBytes: 1024 * 1024
    });
    const r1 = createStubResource("a");
    const r2 = createStubResource("b");
    const r3 = createStubResource("c");

    const l1 = await cache.acquire({
      key: "a",
      compile: () => r1,
      validate: () => {},
      createBudgetExceededError: () => new Error("budget")
    });
    const l2 = await cache.acquire({
      key: "b",
      compile: () => r2,
      validate: () => {},
      createBudgetExceededError: () => new Error("budget")
    });
    const l3 = await cache.acquire({
      key: "c",
      compile: () => r3,
      validate: () => {},
      createBudgetExceededError: () => new Error("budget")
    });

    l1.release();
    l2.release();
    expect(r1.isDisposed).toBe(false);
    expect(r2.isDisposed).toBe(false);

    cache.pruneUnused(1);
    expect(r1.isDisposed).toBe(true);
    expect(r2.isDisposed).toBe(false);
    expect(r3.isDisposed).toBe(false);

    cache.pruneUnused(0);
    expect(r2.isDisposed).toBe(true);
    expect(r3.isDisposed).toBe(false);

    l3.release();
    cache.clear();
    expect(r3.isDisposed).toBe(true);
  });
});
