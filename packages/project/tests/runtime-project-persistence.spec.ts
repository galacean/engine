import { afterEach, expect, it, vi } from "vitest";
import { RuntimeProjectPersistence } from "../src/runtime-editor/project/runtime-project-persistence";

afterEach(() => vi.useRealTimers());
function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

it("coalesces quiet edits and bounds continuous edits by the original deadline", async () => {
  vi.useFakeTimers();
  const save = vi.fn(async () => {});
  const persistence = new RuntimeProjectPersistence(save, { debounceMs: 100, maxWaitMs: 300 });
  persistence.committed();
  for (let n = 0; n < 3; n++) {
    await vi.advanceTimersByTimeAsync(90);
    persistence.committed();
  }
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30);
  expect(save).toHaveBeenCalledTimes(1);
  expect(persistence.status).toMatchObject({ state: "saved", commitSeq: 4, savedSeq: 4 });
  persistence.committed();
  await vi.advanceTimersByTimeAsync(99);
  expect(save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledTimes(2);
  persistence.dispose();
});

it("retains only one in-flight save and checkpoints the latest of arbitrarily many pending edits", async () => {
  vi.useFakeTimers();
  const first = deferred(), writes: number[] = [];
  let current = 1;
  const persistence = new RuntimeProjectPersistence(async () => {
    writes.push(current);
    if (writes.length === 1) await first.promise;
  }, { debounceMs: 100, maxWaitMs: 300 });
  persistence.committed();
  const flushedFirst = persistence.flush();
  await Promise.resolve();
  for (current = 2; current <= 1000; current++) persistence.committed();
  current = 1000;
  await vi.advanceTimersByTimeAsync(2000);
  expect(writes).toEqual([1]);
  first.resolve();
  await flushedFirst;
  expect(persistence.status.savedSeq).toBe(1); // First flush does not chase later edits.
  await vi.advanceTimersByTimeAsync(0);
  expect(writes).toEqual([1, 1000]);
  expect(persistence.status).toMatchObject({ state: "saved", commitSeq: 1000, savedSeq: 1000 });
  persistence.dispose();
});

it("flush joins the in-flight attempt, then saves a newer requested revision without waiting for debounce", async () => {
  const first = deferred(), second = deferred();
  const save = vi.fn().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
  const p = new RuntimeProjectPersistence(save);
  p.committed(); const one = p.flush(); await Promise.resolve();
  p.committed(); const two = p.flush();
  first.resolve(); await one;
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  p.committed(); // This third revision must not be acknowledged by the second save.
  second.resolve(); await two;
  expect(p.status).toMatchObject({ commitSeq: 3, savedSeq: 2, state: "pending" });
  p.dispose();
});

it("failed autosave pauses, retains dirty state, and explicit flush retries the latest state once", async () => {
  vi.useFakeTimers();
  const error = Error("disk full");
  const save = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined);
  const p = new RuntimeProjectPersistence(save);
  const states: string[] = [];
  p.subscribe(s => states.push(s.state));
  p.committed();
  await vi.advanceTimersByTimeAsync(250);
  expect(p.status).toMatchObject({ state: "failed", commitSeq: 1, savedSeq: 0, error });
  for (let n = 0; n < 100; n++) p.committed();
  await vi.advanceTimersByTimeAsync(10000);
  expect(save).toHaveBeenCalledTimes(1);
  await p.flush();
  expect(save).toHaveBeenCalledTimes(2);
  expect(p.status).toEqual({ state: "saved", commitSeq: 101, savedSeq: 101 });
  expect(states).toContain("failed");
  p.dispose();
});

it("retries the initial checkpoint in the background until it saves the latest revision", async () => {
  vi.useFakeTimers();
  const error = Error("remote write failed");
  const save = vi.fn().mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValueOnce(undefined);
  const persistence = new RuntimeProjectPersistence(save, { initialRetryIntervalMs: 5000 });
  persistence.committed();
  await expect(persistence.flush()).rejects.toThrow("remote write failed");
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 1, savedSeq: 0 });

  await vi.advanceTimersByTimeAsync(4999);
  persistence.committed();
  expect(save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledTimes(2);
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 2, savedSeq: 0 });
  await vi.advanceTimersByTimeAsync(5000);
  expect(persistence.status).toEqual({ state: "saved", commitSeq: 2, savedSeq: 2 });

  save.mockRejectedValue(error);
  persistence.committed();
  await vi.advanceTimersByTimeAsync(10000);
  expect(save).toHaveBeenCalledTimes(4);
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 3, savedSeq: 2 });
  persistence.dispose();
});

it("rejects flush on failed attempts and future revisions; disposal cancels timers and does not imply saved", async () => {
  vi.useFakeTimers();
  const gate = deferred(), save = vi.fn(() => gate.promise);
  const p = new RuntimeProjectPersistence(save, { initialRetryIntervalMs: 5000 });
  p.committed();
  const first = expect(p.flush()).rejects.toThrow("disk");
  const second = expect(p.flush()).rejects.toThrow("disk");
  gate.reject(Error("disk"));
  await Promise.all([first, second]);
  expect(save).toHaveBeenCalledTimes(1);
  await expect(p.flush(2)).rejects.toThrow("Unknown");
  p.dispose();
  await vi.advanceTimersByTimeAsync(10000);
  expect(save).toHaveBeenCalledTimes(1);
  await expect(p.flush()).rejects.toThrow("disposed");
  expect(p.status).toMatchObject({ state: "disposed", commitSeq: 1, savedSeq: 0 });
});

it("coalesces observer delivery and preserves ordering when an observer flushes", async () => {
  const gate = deferred();
  const p = new RuntimeProjectPersistence(() => gate.promise);
  const states: string[] = [];
  let flushing: Promise<void> | undefined;
  p.subscribe(status => { if (status.state === "pending") flushing = p.flush(); });
  p.subscribe(status => { states.push(status.state); });
  p.committed(); p.committed();
  await Promise.resolve(); await Promise.resolve();
  expect(states).toEqual(["pending", "saving"]);
  gate.resolve(); await flushing;
  expect(states.at(-1)).toBe("saved");
  p.dispose();
});

it("retries mid-session failures with bounded exponential backoff and shortens wait on fresh edits", async () => {
  vi.useFakeTimers();
  const error = Error("transient gateway failure");
  const save = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(undefined);
  const persistence = new RuntimeProjectPersistence(save, {
    debounceMs: 250,
    maxWaitMs: 2000,
    initialRetryIntervalMs: 5000,
    retryIntervalMs: 5000,
    maxRetryIntervalMs: 15000
  });

  // Establish a saved baseline (savedSeq === 1).
  persistence.committed();
  await persistence.flush();
  expect(persistence.status).toEqual({ state: "saved", commitSeq: 1, savedSeq: 1 });

  // Failure 1 after savedSeq > 0 -> retries after 5s.
  persistence.committed();
  await vi.advanceTimersByTimeAsync(250);
  expect(save).toHaveBeenCalledTimes(2);
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 2, savedSeq: 1, error });

  await vi.advanceTimersByTimeAsync(4999);
  expect(save).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  // Failure 2 -> backs off to 10s.
  expect(save).toHaveBeenCalledTimes(3);
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 2, savedSeq: 1 });

  await vi.advanceTimersByTimeAsync(9999);
  expect(save).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  // Failure 3 -> capped at maxRetryIntervalMs (15s).
  expect(save).toHaveBeenCalledTimes(4);
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 2, savedSeq: 1 });

  // A fresh edit 1s into a 15s backoff clamps the retry wait to retryIntervalMs (5s from the edit).
  await vi.advanceTimersByTimeAsync(1000);
  persistence.committed();
  await vi.advanceTimersByTimeAsync(4999);
  expect(save).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledTimes(5);
  expect(persistence.status).toEqual({ state: "saved", commitSeq: 3, savedSeq: 3 });

  // After recovery, consecutive failure backoff resets back to 5s.
  persistence.committed();
  await vi.advanceTimersByTimeAsync(250);
  expect(save).toHaveBeenCalledTimes(6);
  expect(persistence.status).toMatchObject({ state: "failed", commitSeq: 4, savedSeq: 3 });
  await vi.advanceTimersByTimeAsync(5000);
  expect(save).toHaveBeenCalledTimes(7);
  expect(persistence.status).toEqual({ state: "saved", commitSeq: 4, savedSeq: 4 });
  persistence.dispose();
});

it("validates retryIntervalMs and maxRetryIntervalMs options", () => {
  const save = vi.fn(async () => {});
  expect(() => new RuntimeProjectPersistence(save, { retryIntervalMs: 0 })).toThrow("Invalid project persistence timing");
  expect(() => new RuntimeProjectPersistence(save, { maxRetryIntervalMs: 10000 })).toThrow(
    "Invalid project persistence timing"
  );
  expect(() => new RuntimeProjectPersistence(save, { retryIntervalMs: 5000, maxRetryIntervalMs: 4000 })).toThrow(
    "Invalid project persistence timing"
  );
});

it("stops automatic retries immediately when shouldRetry returns false", async () => {
  vi.useFakeTimers();
  const conflict = new Error("另一会话已保存世界，请重新打开");
  const save = vi.fn(async () => {
    throw conflict;
  });
  const persistence = new RuntimeProjectPersistence(save, {
    debounceMs: 250,
    maxWaitMs: 2000,
    initialRetryIntervalMs: 5000,
    retryIntervalMs: 5000,
    maxRetryIntervalMs: 30000,
    shouldRetry: (error) => error !== conflict
  });

  persistence.committed();
  await vi.advanceTimersByTimeAsync(250);
  expect(save).toHaveBeenCalledTimes(1);
  expect(persistence.status).toEqual({ state: "failed", commitSeq: 1, savedSeq: 0, error: conflict });

  // Even after an hour and subsequent commits, terminal conflict does not re-poll in the background.
  persistence.committed();
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(save).toHaveBeenCalledTimes(1);
  expect(persistence.status).toEqual({ state: "failed", commitSeq: 2, savedSeq: 0, error: conflict });
  persistence.dispose();
});

it("defers autosave timers during foreground activation while keeping explicit flush immediate", async () => {
  vi.useFakeTimers();
  const save = vi.fn(async () => {});
  const persistence = new RuntimeProjectPersistence(save, { debounceMs: 250, maxWaitMs: 600 });

  persistence.committed();
  await vi.advanceTimersByTimeAsync(150);
  const releaseOuter = persistence.defer();
  const releaseInner = persistence.defer();
  // Even past maxWaitMs, deferred persistence must not schedule background IDB writes during activation.
  await vi.advanceTimersByTimeAsync(1500);
  expect(save).not.toHaveBeenCalled();
  expect(persistence.status).toMatchObject({ state: "pending", commitSeq: 1, savedSeq: 0 });

  // Releasing one nested lease keeps autosave suspended until the last lease releases.
  releaseInner();
  await vi.advanceTimersByTimeAsync(500);
  expect(save).not.toHaveBeenCalled();

  // Releasing the final lease restarts a full debounceMs quiet window instead of firing at 0ms.
  releaseOuter();
  await vi.advanceTimersByTimeAsync(249);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledTimes(1);
  expect(persistence.status).toEqual({ state: "saved", commitSeq: 1, savedSeq: 1 });

  // Explicit flush() remains immediate even while deferred, and releasing later does not double-save.
  const releaseDuringFlush = persistence.defer();
  persistence.committed();
  await persistence.flush();
  expect(save).toHaveBeenCalledTimes(2);
  expect(persistence.status).toEqual({ state: "saved", commitSeq: 2, savedSeq: 2 });
  releaseDuringFlush();
  await vi.advanceTimersByTimeAsync(1000);
  expect(save).toHaveBeenCalledTimes(2);

  persistence.dispose();
});

it("counts only unpaused dirty time toward maxWait across overlapping activation leases", async () => {
  vi.useFakeTimers();
  const save = vi.fn(async () => {});
  const persistence = new RuntimeProjectPersistence(save, { debounceMs: 100, maxWaitMs: 300 });

  for (let i = 0; i < 4; i++) {
    const releaseFirst = persistence.defer();
    await vi.advanceTimersByTimeAsync(100);
    const releaseSecond = persistence.defer();
    persistence.committed();
    releaseFirst();
    await vi.advanceTimersByTimeAsync(400);
    releaseSecond();
    await vi.advanceTimersByTimeAsync(i === 3 ? 74 : 75);
    expect(save).not.toHaveBeenCalled();
  }

  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledTimes(1);
  expect(persistence.status).toMatchObject({ state: "saved", savedSeq: 4 });
  persistence.dispose();
});
