/**
 * Polyfills `AbortSignal.any` (Chrome 116+ / Safari 17.4+) and `AbortSignal.timeout`
 * only when missing on older mobile/OEM Chromium kernels (e.g. HeyTapBrowser / Chrome 115).
 * Complete no-op on browsers with native support.
 */
export function installAbortSignalCompat(target: typeof globalThis = globalThis): void {
  const AbortSignalCtor = target.AbortSignal as
    | (typeof AbortSignal & {
        any?: (signals: Iterable<AbortSignal>) => AbortSignal;
        timeout?: (ms: number) => AbortSignal;
      })
    | undefined;
  const AbortControllerCtor = target.AbortController;
  if (!AbortSignalCtor || !AbortControllerCtor) return;

  if (typeof AbortSignalCtor.any !== "function") {
    try {
      AbortSignalCtor.any = function abortSignalAny(signals: Iterable<AbortSignal>): AbortSignal {
        const list = Array.from(signals);
        for (let i = 0; i < list.length; i++) {
          const sig = list[i];
          if (sig?.aborted) {
            if (typeof AbortSignalCtor.abort === "function") {
              return AbortSignalCtor.abort(sig.reason);
            }
            const aborted = new AbortControllerCtor();
            aborted.abort(sig.reason);
            return aborted.signal;
          }
        }
        const controller = new AbortControllerCtor();
        if (list.length === 0) return controller.signal;
        const handlers: Array<{ sig: AbortSignal; fn: () => void }> = [];
        const cleanup = () => {
          for (let i = 0; i < handlers.length; i++) {
            handlers[i]!.sig.removeEventListener("abort", handlers[i]!.fn);
          }
          handlers.length = 0;
        };
        for (let i = 0; i < list.length; i++) {
          const sig = list[i];
          if (!sig) continue;
          const fn = () => {
            cleanup();
            controller.abort(sig.reason);
          };
          handlers.push({ sig, fn });
          sig.addEventListener("abort", fn, { once: true });
        }
        return controller.signal;
      };
    } catch {
      // Ignore non-writable AbortSignal constructors on restricted runtimes.
    }
  }

  if (typeof AbortSignalCtor.timeout !== "function") {
    try {
      AbortSignalCtor.timeout = function abortSignalTimeout(milliseconds: number): AbortSignal {
        const controller = new AbortControllerCtor();
        const timer = setTimeout(() => {
          const err =
            typeof DOMException === "function"
              ? new DOMException("The operation timed out.", "TimeoutError")
              : new Error("The operation timed out.");
          controller.abort(err);
        }, milliseconds);
        controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
        return controller.signal;
      };
    } catch {
      // Ignore non-writable AbortSignal constructors on restricted runtimes.
    }
  }
}

installAbortSignalCompat();
