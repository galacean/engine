import { it, expect, vi } from "vitest";
import { createAsrClient } from "../src/ai-chat/asr";

type AsrHost = NonNullable<Parameters<typeof createAsrClient>[0]>;
type NativeAsr = NonNullable<NonNullable<AsrHost["lingguang"]>["asr"]>;

function createHost(url = "https://render.lingguangcontent.com/seed-world/") {
  const call = vi.fn();
  const start = vi.fn<NativeAsr["start"]>().mockResolvedValue(undefined);
  const stop = vi.fn<NativeAsr["stop"]>(async () => {
    start.mock.lastCall?.[0].onEnd?.("stop", "native");
  });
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

it("defers legacy cancellation until pending start resolves on permission grant, blocks overlap, and allows retry after cleanup", async () => {
  const { host, start, stop, abort } = createHost();
  const firstStart = createDeferred<void>();
  const firstAbort = createDeferred<void>();
  let firstCallbacks: Parameters<NativeAsr["start"]>[0] | undefined;

  start.mockImplementationOnce((options) => {
    firstCallbacks = options;
    return firstStart.promise;
  });
  stop.mockImplementationOnce(() => firstAbort.promise);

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
  expect(stop).not.toHaveBeenCalled();

  // Overlapping start must be rejected while session 1 is still awaiting startup + cleanup
  expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);
  expect(start).toHaveBeenCalledTimes(1);

  // User taps "Allow" on the OS permission dialog -> native start finally resolves
  firstStart.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Native abort is now invoked exactly once; late text before cleanup completes is discarded
  expect(stop).toHaveBeenCalledTimes(1);
  firstCallbacks?.onText({ text: "应被丢弃的文字", sessionId: "native-1", isFinal: true });
  expect(firstOnText).not.toHaveBeenCalled();

  // Still blocked until native abort actually completes
  expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);

  firstAbort.resolve();
  await Promise.resolve();
  expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);

  firstCallbacks?.onEnd?.("stop", "native-1");
  await expect(abortPromise).resolves.toMatchObject({ status: "aborted", text: "" });
  await session1.released;
  expect(stop).toHaveBeenCalledTimes(1);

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
  expect(stop).toHaveBeenCalledTimes(2);
  expect(abort).not.toHaveBeenCalled();
});

it("recovers immediately when permission is denied either during active hold or after pre-start cancel", async () => {
  const { host, start, stop } = createHost();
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
  expect(stop).toHaveBeenCalledTimes(0);

  // User cancels before denying permission -> still 0 native abort calls and settles as aborted (retryable)
  const deniedAfterCancel = createDeferred<void>();
  start.mockImplementationOnce(() => deniedAfterCancel.promise);
  const session2 = client.start({ onText: vi.fn() });
  await Promise.resolve();
  const abortPromise = session2.abort();
  await Promise.resolve();
  expect(stop).toHaveBeenCalledTimes(0);

  deniedAfterCancel.reject(Object.assign(new Error("permission denied"), { code: "PERMISSION_REQUIRED" }));
  await expect(abortPromise).resolves.toMatchObject({ status: "aborted", text: "" });
  await session2.released;
  expect(stop).toHaveBeenCalledTimes(0);

  // Retry succeeds immediately
  start.mockResolvedValueOnce(undefined);
  const session3 = client.start({ onText: vi.fn() });
  await session3.ready;
  await session3.abort();
  await session3.released;
  expect(stop).toHaveBeenCalledTimes(1);
});

it("starts abort cleanup timeout only when native abort is actually invoked, not while awaiting permission", async () => {
  vi.useFakeTimers();
  try {
    const { host, start, stop } = createHost();
    const pendingStart = createDeferred<void>();
    const hangingAbort = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart.promise);
    stop.mockImplementationOnce(() => hangingAbort.promise);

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
    expect(stop).toHaveBeenCalledTimes(0);

    // User clicks Allow -> native abort is now invoked and hangs
    pendingStart.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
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
    const { host, start, stop } = createHost();
    const pendingStart = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart.promise);
    const pendingAbort = createDeferred<void>();
    stop.mockImplementationOnce(() => pendingAbort.promise);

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
    expect(stop).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(1);
    await expect(abortPromise).resolves.toMatchObject({
      status: "failed",
      error: { code: "ASR_ABORT_TIMEOUT" }
    });
    expect(await stopPromise).toEqual(await abortPromise);
    expect(() => client.start({ onText: vi.fn() })).toThrow(/仍在清理/);

    pendingStart.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(() => client.start({ onText: vi.fn() })).toThrow(/仍在清理/);
    pendingAbort.resolve();
    start.mock.calls[0][0].onEnd?.("stop", "native");
    await session.released;
    expect(stop).toHaveBeenCalledTimes(1);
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
    const { host, start, stop } = createHost();
    const pendingStart = createDeferred<void>();
    const pendingAbort = createDeferred<void>();
    start.mockImplementationOnce(() => pendingStart.promise);
    stop.mockImplementationOnce(() => pendingAbort.promise);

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
    expect(stop).toHaveBeenCalledTimes(0);
    expect(() => client.start({ onText: vi.fn() })).toThrow(/已有语音识别正在进行|仍在清理/);

    // Late permission grant triggers exactly one native abort and unlocks once abort finishes
    pendingStart.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);

    pendingAbort.resolve();
    start.mock.calls[0][0].onEnd?.("stop", "native");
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
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("settles abort() immediately if native onEnd fires before a pending start() settles", async () => {
  const { host, start, stop } = createHost();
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
  expect(stop).toHaveBeenCalledTimes(0);

  // Subsequent session starts without being blocked
  start.mockResolvedValueOnce(undefined);
  const next = client.start({ onText: vi.fn() });
  await next.ready;
  await next.abort();
  await next.released;
});

it("does not re-enter listening or leak text when a synchronous session.ready diagnostics observer calls abort()", async () => {
  const { host, start, stop } = createHost();
  const pendingStart = createDeferred<void>();
  const pendingAbort = createDeferred<void>();
  let callbacks: Parameters<NativeAsr["start"]>[0] | undefined;
  start.mockImplementationOnce((options) => {
    callbacks = options;
    return pendingStart.promise;
  });
  stop.mockImplementationOnce(() => pendingAbort.promise);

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
  expect(stop).toHaveBeenCalledTimes(1);

  // Late text arriving before native abort completes must be ignored and excluded from aborted.text
  callbacks?.onText({ text: "late", sessionId: "native-reentrant", isFinal: true });
  expect(onText).not.toHaveBeenCalled();

  pendingAbort.resolve();
  start.mock.calls[0][0].onEnd?.("stop", "native");
  await expect(abortPromise!).resolves.toMatchObject({ status: "aborted", text: "" });
  await session.released;
  unsubscribe();
});

it.each(["rejected", "unconfirmed", "hanging"] as const)(
  "keeps the microphone reserved during %s recovery and retries the original session",
  async (recoveryResult) => {
    vi.useFakeTimers();
    try {
      const { host, start, stop: legacyStop, abort: legacyAbort } = createHost();
      const abort = vi.fn<() => Promise<boolean>>();
      abort.mockRejectedValueOnce(new Error("bridge unavailable"));
      switch (recoveryResult) {
        case "rejected":
          abort.mockRejectedValueOnce(new Error("still unavailable"));
          break;
        case "unconfirmed":
          abort.mockResolvedValueOnce(false);
          break;
        case "hanging":
          abort.mockReturnValueOnce(createDeferred<boolean>().promise);
          break;
      }
      abort.mockResolvedValueOnce(true);
      const startSession = vi.fn<NonNullable<NativeAsr["startSession"]>>((callbacks) => ({
        started: Promise.resolve(),
        stop: async () => {
          callbacks.onText({ text: "种三棵松树", sessionId: "native", isFinal: true });
          callbacks.onEnd?.("stop", "native");
        },
        abort: vi.fn().mockResolvedValue(true)
      }));
      startSession.mockReturnValueOnce({ started: Promise.resolve(), stop: vi.fn(), abort });
      host.lingguang!.asr!.startSession = startSession;
      const client = createAsrClient(host);

      const first = client.start({ onText: vi.fn() });
      await first.ready;
      const cleaning = first.abort();
      const released = vi.fn();
      void first.released.then(released);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(cleaning).resolves.toMatchObject({ status: "failed", error: { code: "ASR_ABORT_FAILED" } });
      const second = client.start({ onText: vi.fn() });
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(second.done).resolves.toMatchObject({
        status: "failed",
        error: { code: "ASR_CLEANUP_PENDING" }
      });
      await second.released;
      expect(released).not.toHaveBeenCalled();
      expect(startSession).toHaveBeenCalledOnce();

      const third = client.start({ onText: vi.fn() });
      await third.ready;
      await first.released;
      expect(abort).toHaveBeenCalledTimes(3);
      expect(startSession).toHaveBeenCalledTimes(2);
      expect(start).not.toHaveBeenCalled();
      expect(legacyStop).not.toHaveBeenCalled();
      expect(legacyAbort).not.toHaveBeenCalled();
      await expect(third.stop()).resolves.toMatchObject({ status: "completed", text: "种三棵松树" });
      client.destroy();
    } finally {
      vi.useRealTimers();
    }
  }
);

it("retries through legacy stop after native cancellation rejects and waits for onEnd", async () => {
  vi.useFakeTimers();
  try {
    const { host, start, stop, abort } = createHost();
    stop.mockRejectedValueOnce(new Error("failed to cancel"));
    stop.mockResolvedValueOnce(undefined);
    const client = createAsrClient(host);
    const first = client.start({ onText: vi.fn() });
    await first.ready;
    const cleaning = first.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(cleaning).resolves.toMatchObject({ status: "failed", error: { code: "ASR_ABORT_FAILED" } });
    expect(stop).toHaveBeenCalledOnce();

    const second = client.start({ onText: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledOnce();
    expect(abort).not.toHaveBeenCalled();

    start.mock.calls[0][0].onEnd?.("stop", "native-1");
    await first.released;
    await second.ready;
    expect(start).toHaveBeenCalledTimes(2);
    await expect(second.abort()).resolves.toMatchObject({ status: "aborted" });
    client.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["abort", "stop"] as const)("classifies terminal no-speech by the requested %s outcome", async (intent) => {
  const { host, start, stop } = createHost();
  const client = createAsrClient(host);
  const session = client.start({ onText: vi.fn() });
  await session.ready;
  stop.mockResolvedValueOnce(undefined);
  const ending = session[intent]();
  const [callbacks] = start.mock.calls[0];
  callbacks.onError?.({ error: "no-speech", code: "40", sessionId: "native" });
  callbacks.onEnd?.("error", "native");

  await expect(ending).resolves.toMatchObject(
    intent === "abort" ? { status: "aborted", text: "" } : { status: "failed", error: { code: "40" } }
  );
  await session.released;
  const second = client.start({ onText: vi.fn() });
  await second.ready;
  await second.abort();
  client.destroy();
});

it("uses text from a native recording to finish cancellation when the start reply is missing", async () => {
  const { host, start, stop } = createHost();
  const startReply = createDeferred();
  start.mockReturnValueOnce(startReply.promise);
  const client = createAsrClient(host);
  const onText = vi.fn();
  const session = client.start({ onText });
  await Promise.resolve();

  const ending = session.abort();
  expect(stop).not.toHaveBeenCalled();
  start.mock.calls[0][0].onText({ text: "灯光", sessionId: "native" });
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  await expect(ending).resolves.toMatchObject({ status: "aborted" });
  await session.released;
  expect(onText).not.toHaveBeenCalled();
  startReply.resolve();
  client.destroy();
});

it("keeps waiting for a pending native start across UI timeout before cancelling the same session", async () => {
  vi.useFakeTimers();
  try {
    const { host, abort: legacyAbort } = createHost();
    const started = createDeferred<void>();
    const confirmation = createDeferred<boolean>();
    const abort = vi.fn(() => confirmation.promise);
    const startSession = vi.fn<NonNullable<NativeAsr["startSession"]>>()
      .mockReturnValueOnce({ started: started.promise, stop: vi.fn(), abort })
      .mockReturnValue({ started: Promise.resolve(), stop: vi.fn(), abort: vi.fn().mockResolvedValue(true) });
    host.lingguang!.asr!.startSession = startSession;

    const client = createAsrClient(host);
    const first = client.start({ onText: vi.fn() });
    await Promise.resolve();
    const cleaning = first.abort();
    await vi.advanceTimersByTimeAsync(90_000);
    await expect(cleaning).resolves.toMatchObject({ status: "failed", error: { code: "ASR_ABORT_TIMEOUT" } });
    expect(() => client.start({ onText: vi.fn() })).toThrow(expect.objectContaining({ code: "ASR_CLEANUP_PENDING" }));
    expect(startSession).toHaveBeenCalledOnce();
    expect(abort).not.toHaveBeenCalled();

    started.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(abort).toHaveBeenCalledOnce();
    expect(legacyAbort).not.toHaveBeenCalled();
    expect(() => client.start({ onText: vi.fn() })).toThrow(expect.objectContaining({ code: "ASR_CLEANUP_PENDING" }));
    confirmation.resolve(true);
    await first.released;
    const second = client.start({ onText: vi.fn() });
    await second.ready;
    await second.abort();
    client.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a cancelled replacement from opening the microphone during recovery", async () => {
  vi.useFakeTimers();
  try {
    const { host } = createHost();
    const confirmation = createDeferred<boolean>();
    const retryAbort = vi.fn(() => confirmation.promise);
    const abort = vi.fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("failed to cancel"))
      .mockImplementation(retryAbort);
    const startSession = vi.fn<NonNullable<NativeAsr["startSession"]>>()
      .mockReturnValueOnce({ started: Promise.resolve(), stop: vi.fn(), abort })
      .mockReturnValue({ started: Promise.resolve(), stop: vi.fn(), abort: vi.fn().mockResolvedValue(true) });
    host.lingguang!.asr!.startSession = startSession;

    const client = createAsrClient(host);
    const first = client.start({ onText: vi.fn() });
    await first.ready;
    const cleaning = first.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await cleaning;
    const second = client.start({ onText: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(retryAbort).toHaveBeenCalledOnce();
    await expect(second.abort()).resolves.toMatchObject({ status: "aborted" });
    expect(() => client.start({ onText: vi.fn() })).toThrow(expect.objectContaining({ code: "ASR_CLEANUP_PENDING" }));
    confirmation.resolve(true);
    await first.released;
    await second.released;
    expect(startSession).toHaveBeenCalledOnce();

    const third = client.start({ onText: vi.fn() });
    await third.ready;
    await third.abort();
    client.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it("never lets a late pending start abort a subsequent active session after onEnd releases it", async () => {
  vi.useFakeTimers();
  try {
    const { host, start, stop, abort } = createHost();
    const callbacksBySession = new Map<string, Parameters<NativeAsr["start"]>[0]>();
    let nextNativeId = 0;
    const zombieStart = createDeferred<void>();
    start.mockImplementationOnce((options) => {
      callbacksBySession.set(`native-${++nextNativeId}`, options);
      return zombieStart.promise;
    });
    start.mockImplementation(async (options) => {
      callbacksBySession.set(`native-${++nextNativeId}`, options);
    });
    stop.mockImplementation(async () => {
      const head = callbacksBySession.entries().next().value;
      if (!head) return;
      const [id, callbacks] = head;
      callbacksBySession.delete(id);
      callbacks.onText({ text: "保持活跃", sessionId: id, isFinal: true });
      callbacks.onEnd?.("stop", id);
    });

    const client = createAsrClient(host);
    const s1 = client.start({ onText: vi.fn() });
    await Promise.resolve();
    const abort1 = s1.abort();
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(abort1).resolves.toMatchObject({ status: "failed", error: { code: "ASR_ABORT_TIMEOUT" } });

    // Native finishes s1 with onEnd; s2 starts normally (not via quarantine recovery).
    const s1Callbacks = callbacksBySession.get("native-1")!;
    callbacksBySession.delete("native-1");
    s1Callbacks.onEnd?.("error", "native-1");
    await s1.released;

    const s2 = client.start({ onText: vi.fn() });
    await s2.ready;
    expect([...callbacksBySession.keys()]).toEqual(["native-2"]);

    // Late start resolve of s1 MUST NOT call global abort() on s2.
    zombieStart.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(stop).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
    expect([...callbacksBySession.keys()]).toEqual(["native-2"]);
    await expect(s2.stop()).resolves.toMatchObject({ status: "completed", text: "保持活跃" });
    await s2.released;
    client.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it("waits strictly for onEnd during recovery on stop-only hosts without native abort()", async () => {
  vi.useFakeTimers();
  try {
    const start = vi.fn<NativeAsr["start"]>();
    const stop = vi.fn<NativeAsr["stop"]>();
    const host = {
      isSecureContext: true,
      location: { hostname: "app.example.com", port: "" },
      lingguang: { asr: { start, stop } }
    } as unknown as Window;

    let currentCallbacks: Parameters<NativeAsr["start"]>[0] | undefined;
    start.mockImplementation(async (options) => {
      currentCallbacks = options;
    });
    // stop() resolves immediately as a command ACK without emitting onEnd yet.
    stop.mockResolvedValue(undefined);

    const client = createAsrClient(host);
    const s1 = client.start({ onText: vi.fn() });
    await s1.ready;
    const abort1 = s1.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(abort1).resolves.toMatchObject({ status: "failed", error: { code: "ASR_ABORT_TIMEOUT" } });

    let s1Released = false;
    void s1.released.then(() => {
      s1Released = true;
    });

    // Next start() triggers recovery stop(), which resolves immediately without onEnd:
    // stop-only hosts must NOT treat stop() ACK as release; after 2s s2 fails with ASR_CLEANUP_PENDING without overlapping start().
    const s2 = client.start({ onText: vi.fn() });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(s2.done).resolves.toMatchObject({ status: "failed", error: { code: "ASR_CLEANUP_PENDING" } });
    await s2.released;
    expect(s1Released).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);

    // Once real onEnd arrives, s1 releases and s3 starts cleanly.
    currentCallbacks?.onEnd?.("stop", "native");
    await s1.released;
    expect(s1Released).toBe(true);

    stop.mockImplementationOnce(async () => {
      currentCallbacks?.onText({ text: "晚到结束后的新录音", sessionId: "native", isFinal: true });
      currentCallbacks?.onEnd?.("stop", "native");
    });
    const s3 = client.start({ onText: vi.fn() });
    await s3.ready;
    await expect(s3.stop()).resolves.toMatchObject({ status: "completed", text: "晚到结束后的新录音" });
    await s3.released;
    client.destroy();
  } finally {
    vi.useRealTimers();
  }
});
