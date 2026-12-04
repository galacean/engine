const noop = () => {};

/** Links cancellation for an operation. The owner calls dispose after the operation settles. */
export function linkAbortSignals(
  first: AbortSignal,
  ...rest: (AbortSignal | undefined)[]
): { readonly signal: AbortSignal; readonly dispose: () => void } {
  const signals = [first, ...rest.filter((signal): signal is AbortSignal => signal !== undefined)];
  if (signals.length === 1) return { signal: first, dispose: noop };
  if (typeof AbortSignal.any === "function") return { signal: AbortSignal.any(signals), dispose: noop };

  for (const signal of signals) {
    if (signal.aborted) return { signal, dispose: noop };
  }

  const controller = new AbortController();
  const detach: (() => void)[] = [];
  const dispose = () => {
    for (const release of detach) release();
    detach.length = 0;
  };
  for (const signal of signals) {
    const abort = () => {
      dispose();
      controller.abort(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    detach.push(() => signal.removeEventListener("abort", abort));
  }
  return { signal: controller.signal, dispose };
}
