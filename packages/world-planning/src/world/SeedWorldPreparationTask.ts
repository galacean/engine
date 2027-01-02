export const DEFAULT_SEED_WORLD_FRAME_BUDGET_MS = 4.5;
export const SEED_WORLD_FRAME_YIELD_FALLBACK_MS = 24;

export interface SeedWorldFrameBudget {
  readonly budgetMs: number;
  shouldYield(): boolean;
  yieldIfNeeded(signal?: AbortSignal): Promise<boolean>;
  forceYield(signal?: AbortSignal): Promise<void>;
  reset(): void;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  return typeof DOMException !== "undefined" ? new DOMException("Aborted", "AbortError") : new Error("Aborted");
}

function withAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          reject(abortReason(signal));
          return;
        }
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

export function isSeedWorldVisibleBrowserFrameAvailable(): boolean {
  return (
    typeof requestAnimationFrame === "function" &&
    typeof document !== "undefined" &&
    document.visibilityState === "visible"
  );
}

function yieldSeedWorldMacrotask(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (typeof MessageChannel === "undefined") {
    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(abortReason(signal!));
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, 0);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    let settled = false;
    const close = () => {
      signal?.removeEventListener("abort", onAbort);
      channel.port1.onmessage = null;
      channel.port1.close();
      channel.port2.close();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      close();
      reject(abortReason(signal!));
    };
    channel.port1.onmessage = () => {
      if (settled) return;
      settled = true;
      close();
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      channel.port2.postMessage(null);
    } catch (error) {
      if (settled) return;
      settled = true;
      close();
      reject(error);
    }
  });
}

let inFlightBrowserFrameYield: Promise<void> | undefined;
let globalSliceStartedAt = 0;
let globalLastTaskAt = 0;

/**
 * Hand control back to browser rendering/compositing for one real frame when the
 * document is visible (`requestAnimationFrame` paired with a 24ms `setTimeout`
 * fallback so headless/throttled environments never stall). Falls back to a 0ms
 * macrotask in Node/Vitest or background tabs.
 */
export function yieldSeedWorldFrame(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!isSeedWorldVisibleBrowserFrameAvailable()) {
    return yieldSeedWorldMacrotask(signal);
  }
  if (!inFlightBrowserFrameYield) {
    inFlightBrowserFrameYield = new Promise<void>((resolve) => {
      let settled = false;
      let rafId: number | undefined;
      let timerId: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(rafId);
        }
        if (timerId !== undefined) {
          clearTimeout(timerId);
        }
        inFlightBrowserFrameYield = undefined;
        const t = nowMs();
        globalSliceStartedAt = t;
        globalLastTaskAt = t;
        resolve();
      };
      timerId = setTimeout(finish, SEED_WORLD_FRAME_YIELD_FALLBACK_MS);
      rafId = requestAnimationFrame(() => finish());
    });
  }
  return withAbortSignal(inFlightBrowserFrameYield, signal);
}

/**
 * Create a reusable frame-time budget controller (`~4.5ms` default). Concurrent
 * tasks sharing the same budget coalesce onto a single frame boundary once the
 * slice budget is exceeded, while returning immediately when still within budget.
 */
export function createSeedWorldFrameBudget(budgetMs = DEFAULT_SEED_WORLD_FRAME_BUDGET_MS): SeedWorldFrameBudget {
  const effectiveBudgetMs = Number.isFinite(budgetMs) && budgetMs >= 0 ? budgetMs : DEFAULT_SEED_WORLD_FRAME_BUDGET_MS;
  let sliceStartedAt = nowMs();
  let pendingYield: Promise<void> | undefined;

  const scheduleYield = (): Promise<void> => {
    if (!pendingYield) {
      pendingYield = yieldSeedWorldFrame().finally(() => {
        pendingYield = undefined;
        sliceStartedAt = nowMs();
      });
    }
    return pendingYield;
  };

  return {
    budgetMs: effectiveBudgetMs,
    shouldYield(): boolean {
      return pendingYield !== undefined || nowMs() - sliceStartedAt >= effectiveBudgetMs;
    },
    async yieldIfNeeded(signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted();
      if (pendingYield !== undefined || nowMs() - sliceStartedAt >= effectiveBudgetMs) {
        await withAbortSignal(scheduleYield(), signal);
        return true;
      }
      return false;
    },
    async forceYield(signal?: AbortSignal): Promise<void> {
      signal?.throwIfAborted();
      await withAbortSignal(scheduleYield(), signal);
    },
    reset(): void {
      if (!pendingYield) sliceStartedAt = nowMs();
    }
  };
}

/**
 * Yield bounded scene preparation as a task, without nested timer clamping.
 * When cumulative work in a visible browser tab exceeds the frame budget, yields
 * a real composited frame via `requestAnimationFrame` (+ 24ms timeout fallback).
 */
export function yieldSeedWorldPreparationTask(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (isSeedWorldVisibleBrowserFrameAvailable()) {
    const now = nowMs();
    const crossedFrameGap = globalSliceStartedAt === 0 || now - globalLastTaskAt > 16;
    globalLastTaskAt = now;
    if (crossedFrameGap || now - globalSliceStartedAt >= DEFAULT_SEED_WORLD_FRAME_BUDGET_MS) {
      return yieldSeedWorldFrame(signal);
    }
  }
  return yieldSeedWorldMacrotask(signal);
}
