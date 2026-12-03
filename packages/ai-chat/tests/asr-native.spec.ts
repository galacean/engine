import { it, expect, vi } from "vitest";
import { createAsrClient } from "../src/ai-chat/asr";

type AsrHost = NonNullable<Parameters<typeof createAsrClient>[0]>;
type NativeAsr = NonNullable<NonNullable<AsrHost["lingguang"]>["asr"]>;

function createHost(url = "https://render.lingguangcontent.com/seed-world/") {
  const call = vi.fn();
  const start = vi.fn<NativeAsr["start"]>().mockResolvedValue(undefined);
  const stop = vi.fn<NativeAsr["stop"]>().mockResolvedValue(undefined);
  const abort = vi.fn<NonNullable<NativeAsr["abort"]>>().mockResolvedValue(undefined);
  const host = {
    location: new URL(url),
    CandyJar: { call },
    lingguang: { asr: { start, stop, abort } }
  } as unknown as AsrHost;
  return { host, call, start, stop, abort };
}

it("starts the public ASR directly and stops with the final text", async () => {
  const { host, call, start, stop, abort } = createHost();
  const client = createAsrClient(host);
  const onText = vi.fn();
  const session = client.start({ onText });

  await Promise.resolve();
  expect(call).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledOnce();
  await session.ready;

  const [callbacks] = start.mock.calls[0];
  stop.mockImplementation(async () => {
    callbacks.onText({ text: "把时间调到晚上", sessionId: "native-session", isFinal: true });
    callbacks.onEnd?.("stop", "native-session");
  });
  await expect(session.stop()).resolves.toMatchObject({ status: "completed", text: "把时间调到晚上" });
  await session.released;
  expect(onText).toHaveBeenCalledWith(expect.objectContaining({ text: "把时间调到晚上", isFinal: true }));
  expect(stop).toHaveBeenCalledOnce();
  expect(abort).not.toHaveBeenCalled();
});

it("does not open the microphone when cancelled before startup", async () => {
  const { host, call, start } = createHost();
  const client = createAsrClient(host);
  const session = client.start({ onText: vi.fn() });

  await expect(session.abort()).resolves.toMatchObject({ status: "aborted" });
  await session.released;
  expect(call).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it.each(["http://localhost/", "http://127.0.0.1:4173/", "http://192.168.1.20:4173/"])(
  "declares ASR unavailable before calling the SDK development mock at %s",
  async (url) => {
    const { host, call, start } = createHost(url);
    const client = createAsrClient(host);
    expect(client.getDiagnostics().availability).toMatchObject({
      available: false,
      reason: "sdk-dev-mock",
      message: "暂不支持语音"
    });

    const session = client.start({ onText: vi.fn() });
    await expect(session.ready).rejects.toMatchObject({ code: "ASR_NOT_SUPPORTED" });
    await expect(session.done).resolves.toMatchObject({ status: "failed", error: { error: "unsupported" } });
    await session.released;
    expect(call).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  }
);

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("defers native abort until pending start resolves on permission grant, blocks overlap, and allows retry after cleanup", async () => {
  const { host, start, stop, abort } = createHost();
  const firstStart = createDeferred<void>();
  const firstAbort = createDeferred<void>();
  let firstCallbacks: Parameters<NativeAsr["start"]>[0] | undefined;

  start.mockImplementationOnce((options) => {
    firstCallbacks = options;
    return firstStart.promise;
  });
  abort.mockImplementationOnce(() => firstAbort.promise);

  const client = createAsrClient(host);
  const firstOnText = vi.fn();
  const session1 = client.start({ onText: firstOnText });

  await Promise.resolve();
  expect(start).toHaveBeenCalledTimes(1);

  let readySettled: "resolved" | "rejected" | "pending" = "pending";
  void session1.ready.then(
    () => {
      readySettled = "resolved";
    },
    () => {
      readySettled = "rejected";
    }
  );
  await Promise.resolve();
  expect(readySettled).toBe("pending");

  // User releases / cancels while OS microphone permission dialog is still open
  const abortPromise = session1.abort();
  await Promise.resolve();

  expect(readySettled).toBe("rejected");
  expect(abort).toHaveBeenCalledTimes(0);

  // Overlapping start must be rejected while session 1 is still awaiting startup + cleanup
  expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);
  expect(start).toHaveBeenCalledTimes(1);

  // User taps "Allow" on the OS permission dialog -> native start finally resolves
  firstStart.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Native abort is now invoked exactly once; late text before cleanup completes is discarded
  expect(abort).toHaveBeenCalledTimes(1);
  firstCallbacks?.onText({ text: "应被丢弃的文字", sessionId: "native-1", isFinal: true });
  expect(firstOnText).not.toHaveBeenCalled();

  // Still blocked until native abort actually completes
  expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);

  // Native abort resolves -> session 1 settles cleanly and releases ownership
  firstAbort.resolve();
  await expect(abortPromise).resolves.toMatchObject({ status: "aborted", text: "" });
  await session1.released;
  expect(abort).toHaveBeenCalledTimes(1);

  // Second session on the same client starts cleanly and delivers recognized text
  start.mockResolvedValueOnce(undefined);
  const secondOnText = vi.fn();
  const session2 = client.start({ onText: secondOnText });
  await session2.ready;
  const [secondCallbacks] = start.mock.calls[1];
  stop.mockImplementationOnce(async () => {
    secondCallbacks.onText({ text: "把天色改成傍晚", sessionId: "native-2", isFinal: true });
    secondCallbacks.onEnd?.("stop", "native-2");
  });
  await expect(session2.stop()).resolves.toMatchObject({ status: "completed", text: "把天色改成傍晚" });
  await session2.released;
  expect(secondOnText).toHaveBeenCalledWith(expect.objectContaining({ text: "把天色改成傍晚", isFinal: true }));
  expect(abort).toHaveBeenCalledTimes(1);
});

it("recovers immediately when permission is denied either during active hold or after pre-start cancel", async () => {
  const { host, start, abort } = createHost();
  const deniedStart = createDeferred<void>();
  start.mockImplementationOnce(() => deniedStart.promise);

  const client = createAsrClient(host);
  const session1 = client.start({ onText: vi.fn() });
  await Promise.resolve();

  // User denies microphone permission while holding
  deniedStart.reject(Object.assign(new Error("permission denied"), { code: "PERMISSION_REQUIRED" }));
  await expect(session1.ready).rejects.toMatchObject({ error: "not-allowed", code: "PERMISSION_REQUIRED" });
  await expect(session1.done).resolves.toMatchObject({ status: "failed", error: { error: "not-allowed" } });
  await session1.released;
  expect(abort).toHaveBeenCalledTimes(0);

  // User cancels before denying permission -> still 0 native abort calls and settles as aborted (retryable)
  const deniedAfterCancel = createDeferred<void>();
  start.mockImplementationOnce(() => deniedAfterCancel.promise);
  const session2 = client.start({ onText: vi.fn() });
  await Promise.resolve();
  const abortPromise = session2.abort();
  await Promise.resolve();
  expect(abort).toHaveBeenCalledTimes(0);

  deniedAfterCancel.reject(Object.assign(new Error("permission denied"), { code: "PERMISSION_REQUIRED" }));
  await expect(abortPromise).resolves.toMatchObject({ status: "aborted", text: "" });
  await session2.released;
  expect(abort).toHaveBeenCalledTimes(0);

  // Retry succeeds immediately
  start.mockResolvedValueOnce(undefined);
  const session3 = client.start({ onText: vi.fn() });
  await session3.ready;
  await session3.abort();
  await session3.released;
  expect(abort).toHaveBeenCalledTimes(1);
});

it("starts abort cleanup timeout only when native abort is actually invoked, not while awaiting permission", async () => {
  vi.useFakeTimers();
  try {
    const { host, start, abort } = createHost();
    const pendingStart = createDeferred<void>();
    const hangingAbort = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart.promise);
    abort.mockImplementationOnce(() => hangingAbort.promise);

    const client = createAsrClient(host);
    const session = client.start({ onText: vi.fn() });
    await Promise.resolve();

    let abortSettled = false;
    const abortPromise = session.abort().then((outcome) => {
      abortSettled = true;
      return outcome;
    });

    // User reads permission prompt for 8s (> 5s abort timeout) before clicking Allow
    await vi.advanceTimersByTimeAsync(8_000);
    expect(abortSettled).toBe(false);
    expect(abort).toHaveBeenCalledTimes(0);

    // User clicks Allow -> native abort is now invoked and hangs
    pendingStart.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(abortSettled).toBe(false);

    // 4.9s after native abort: still waiting
    await vi.advanceTimersByTimeAsync(4_900);
    expect(abortSettled).toBe(false);

    // 5.0s after native abort: cleanup times out
    await vi.advanceTimersByTimeAsync(100);
    await expect(abortPromise).resolves.toMatchObject({
      status: "failed",
      error: { code: "ASR_ABORT_TIMEOUT" }
    });
    expect(
      client.getDiagnostics().events.some((event) => event.type === "session.abort_cleanup_started")
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("lets a later abort replace the stop deadline and cleans up a late native start once", async () => {
  vi.useFakeTimers();
  try {
    const { host, start, abort } = createHost();
    const pendingStart = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart.promise);
    const pendingAbort = createDeferred<void>();
    abort.mockImplementationOnce(() => pendingAbort.promise);

    const client = createAsrClient(host);
    const session = client.start({ onText: vi.fn() });
    await Promise.resolve();

    const stopPromise = session.stop();
    await vi.advanceTimersByTimeAsync(6_000);
    const abortPromise = session.abort();
    let settled = false;
    void abortPromise.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(settled).toBe(false);
    expect(abort).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(1);
    await expect(abortPromise).resolves.toMatchObject({
      status: "failed",
      error: { code: "ASR_ABORT_TIMEOUT" }
    });
    expect(await stopPromise).toEqual(await abortPromise);
    expect(() => client.start({ onText: vi.fn() })).toThrow(/仍在清理/);

    pendingStart.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(() => client.start({ onText: vi.fn() })).toThrow(/仍在清理/);
    pendingAbort.resolve();
    await session.released;
    expect(abort).toHaveBeenCalledTimes(1);
    const next = client.start({ onText: vi.fn() });
    await next.ready;
    await next.abort();
  } finally {
    vi.useRealTimers();
  }
});

it("settles done promptly on stop() 20s timeout while start is pending, quarantines released, and cleans up late start once", async () => {
  vi.useFakeTimers();
  try {
    const { host, start, abort } = createHost();
    const pendingStart = createDeferred<void>();
    const pendingAbort = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart.promise);
    abort.mockImplementationOnce(() => pendingAbort.promise);

    const client = createAsrClient(host);
    const session = client.start({ onText: vi.fn() });
    await Promise.resolve();

    const stopPromise = session.stop();
    await vi.advanceTimersByTimeAsync(20_000);

    // done settles promptly with ASR_FINALIZATION_TIMEOUT while released remains quarantined
    await expect(stopPromise).resolves.toMatchObject({
      status: "failed",
      error: { code: "ASR_FINALIZATION_TIMEOUT" }
    });
    expect(abort).toHaveBeenCalledTimes(0);
    expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);

    // Late permission grant triggers exactly one native abort and unlocks once abort finishes
    pendingStart.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(abort).toHaveBeenCalledTimes(1);

    pendingAbort.resolve();
    await session.released;

    // Next session starts cleanly; also check late start rejection releases without calling abort
    const pendingStart2 = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart2.promise);
    const session2 = client.start({ onText: vi.fn() });
    await Promise.resolve();
    const stop2 = session2.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(stop2).resolves.toMatchObject({
      status: "failed",
      error: { code: "ASR_FINALIZATION_TIMEOUT" }
    });
    pendingStart2.reject(new Error("permission denied"));
    await session2.released;
    expect(abort).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("settles abort() immediately if native onEnd fires before a pending start() settles", async () => {
  const { host, start, abort } = createHost();
  const neverSettlingStart = createDeferred<void>();
  let callbacks: Parameters<NativeAsr["start"]>[0] | undefined;
  start.mockImplementationOnce((options) => {
    callbacks = options;
    return neverSettlingStart.promise;
  });

  const client = createAsrClient(host);
  const session = client.start({ onText: vi.fn() });
  await Promise.resolve();

  const abortPromise = session.abort();
  callbacks?.onEnd?.("abort", "native-early-end");

  await expect(abortPromise).resolves.toMatchObject({ status: "aborted", text: "" });
  await session.released;
  expect(abort).toHaveBeenCalledTimes(0);

  // Subsequent session starts without being blocked
  start.mockResolvedValueOnce(undefined);
  const next = client.start({ onText: vi.fn() });
  await next.ready;
  await next.abort();
  await next.released;
});

it("does not re-enter listening or leak text when a synchronous session.ready diagnostics observer calls abort()", async () => {
  const { host, start, abort } = createHost();
  const pendingStart = createDeferred<void>();
  const pendingAbort = createDeferred<void>();
  let callbacks: Parameters<NativeAsr["start"]>[0] | undefined;
  start.mockImplementationOnce((options) => {
    callbacks = options;
    return pendingStart.promise;
  });
  abort.mockImplementationOnce(() => pendingAbort.promise);

  const client = createAsrClient(host);
  const onText = vi.fn();
  const session = client.start({ onText });
  let abortPromise: ReturnType<typeof session.abort> | undefined;
  const unsubscribe = client.subscribeDiagnostics((diagnostics) => {
    if (!abortPromise && diagnostics.events.some((event) => event.type === "session.ready")) {
      abortPromise = session.abort();
    }
  });

  await Promise.resolve();
  pendingStart.resolve();
  await Promise.resolve();
  await Promise.resolve();

  expect(abortPromise).toBeDefined();
  expect(abort).toHaveBeenCalledTimes(1);

  // Late text arriving before native abort completes must be ignored and excluded from aborted.text
  callbacks?.onText({ text: "late", sessionId: "native-reentrant", isFinal: true });
  expect(onText).not.toHaveBeenCalled();

  pendingAbort.resolve();
  await expect(abortPromise!).resolves.toMatchObject({ status: "aborted", text: "" });
  await session.released;
  unsubscribe();
});
