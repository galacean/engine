import { afterEach, expect, it, vi } from "vitest";
import { BinomialLLCTranscoder } from "../src/ktx2/transcoder/BinomialLLCTranscoder";
import { _init } from "../src/ktx2/transcoder/BinomialLLCWorkerCode";

afterEach(() => vi.unstubAllGlobals());

it("shares an initialization attempt but retries after Basis rejects", async () => {
  const init = _init();
  const failure = new Error("invalid WASM");
  const basis = vi
    .fn()
    .mockRejectedValueOnce(failure)
    .mockResolvedValue({ initializeBasis() {}, KTX2File: Object });
  vi.stubGlobal("self", { BASIS: basis });
  const first = init(new ArrayBuffer(1));
  expect(init()).toBe(first);
  await expect(first).rejects.toBe(failure);
  await expect(init(new ArrayBuffer(2))).resolves.toBe(Object);
  expect(basis).toHaveBeenCalledTimes(2);
});

it("allows a main-thread transcoder to fail, retry and release without a pool", async () => {
  const transcoder = new BinomialLLCTranscoder(0);
  const failure = new Error("Basis startup failed");
  vi.stubGlobal("self", {
    BASIS: vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ initializeBasis() {}, KTX2File: Object })
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(""))
  );
  vi.stubGlobal("document", {
    createElement: () => ({ remove() {} }),
    body: { appendChild: (script) => queueMicrotask(() => script.onload()) }
  });
  const first = transcoder.init();
  expect(transcoder.init()).toBe(first);
  await expect(first).rejects.toBe(failure);
  await transcoder.init();
  expect(() => transcoder.destroy()).not.toThrow();
});

it("skips worker creation when released while fetching Basis", async () => {
  vi.stubGlobal("fetch", async () => new Response(""));
  vi.stubGlobal("Worker", vi.fn());
  const transcoder = new BinomialLLCTranscoder(2);
  const pending = transcoder.init();
  transcoder.destroy();
  await expect(pending).rejects.toThrow("released during initialization");
  expect(Worker).not.toHaveBeenCalled();
});

it("terminates all workers on failed startup and creates a fresh pool on retry", async () => {
  const transcoder = new BinomialLLCTranscoder(2);
  const terminate = vi.fn();
  let failed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(""))
  );
  vi.stubGlobal(
    "Worker",
    class extends EventTarget {
      terminate = terminate;
      postMessage() {
        if (!failed) {
          failed = true;
          this.dispatchEvent(new MessageEvent("message", { data: { error: new Error("invalid WASM") } }));
        } else {
          this.dispatchEvent(new MessageEvent("message", { data: "init-completed" }));
        }
      }
    }
  );
  await expect(transcoder.init()).rejects.toThrow("invalid WASM");
  expect(terminate).toHaveBeenCalledTimes(2);
  await transcoder.init();
  transcoder.destroy();
  expect(terminate).toHaveBeenCalledTimes(4);
});
