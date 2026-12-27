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

async function startWorkers(count: number) {
  const workers: TestWorker[] = [];
  class TestWorker extends EventTarget {
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      super();
      workers.push(this);
    }
    reply(data: unknown = "init-completed") {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
  }
  vi.stubGlobal("fetch", async () => new Response(""));
  vi.stubGlobal("Worker", TestWorker);
  const transcoder = new BinomialLLCTranscoder(count);
  const pending = transcoder.init();
  await vi.waitFor(() => expect(workers).toHaveLength(count));
  return { transcoder, workers, pending };
}

it("terminates both ready and unresponsive workers immediately on release", async () => {
  const { transcoder, workers, pending } = await startWorkers(2);
  workers[0].reply();
  transcoder.destroy();
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(pending).rejects.toThrow("released");
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
});

it("terminates all workers on failed startup and creates a fresh pool on retry", async () => {
  const { transcoder, workers, pending } = await startWorkers(2);
  workers[0].reply({ error: new Error("invalid WASM") });
  await expect(pending).rejects.toThrow("invalid WASM");
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
  const retry = transcoder.init();
  await vi.waitFor(() => expect(workers).toHaveLength(4));
  workers[2].reply();
  workers[3].reply();
  await retry;
  transcoder.destroy();
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
});

it("rejects active and queued transcodes on release", async () => {
  const { transcoder, workers, pending } = await startWorkers(1);
  workers[0].reply();
  await pending;
  const active = transcoder.transcode(new Uint8Array(1), 0);
  const queued = transcoder.transcode(new Uint8Array(1), 0);
  await Promise.resolve();
  expect(workers[0].postMessage).toHaveBeenCalledTimes(2);
  transcoder.destroy();
  await expect(active).rejects.toThrow("released");
  await expect(queued).rejects.toThrow("released");
});
