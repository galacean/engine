import { describe, expect, it } from "vitest";
import { installAbortSignalCompat } from "../../demos/seed-world/src/installAbortSignalCompat";

describe("installAbortSignalCompat", () => {
  it("polyfills AbortSignal.any when missing, preserving reason and cleaning up listeners", () => {
    const fakeAbortSignal = {
      abort: (reason?: unknown) => {
        const c = new AbortController();
        c.abort(reason);
        return c.signal;
      }
    } as unknown as typeof AbortSignal;
    const fakeGlobal = {
      AbortSignal: fakeAbortSignal,
      AbortController
    } as unknown as typeof globalThis;

    installAbortSignalCompat(fakeGlobal);
    const anyFn = (fakeGlobal.AbortSignal as unknown as { any: (signals: Iterable<AbortSignal>) => AbortSignal }).any;
    expect(typeof anyFn).toBe("function");

    // Pre-aborted input short-circuits immediately with original reason.
    const pre = new AbortController();
    pre.abort("already-aborted");
    const s0 = anyFn([new AbortController().signal, pre.signal]);
    expect(s0.aborted).toBe(true);
    expect(s0.reason).toBe("already-aborted");

    // Live signals abort on first trigger and propagate reason.
    const a = new AbortController();
    const b = new AbortController();
    const combined = anyFn([a.signal, b.signal]);
    expect(combined.aborted).toBe(false);
    let fireCount = 0;
    combined.addEventListener("abort", () => {
      fireCount++;
    });
    b.abort("b-stopped");
    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe("b-stopped");
    a.abort("a-stopped");
    expect(fireCount).toBe(1);
  });
});
