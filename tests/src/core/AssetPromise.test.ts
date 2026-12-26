import { AssetPromise, request } from "@galacean/engine-core";
import { describe, expect, it, vi } from "vitest";

describe("Asset Promise test", function () {
  it("constructor", () => {
    const assetPromise = new AssetPromise((resolve) => {
      resolve();
    });
    expect(assetPromise).not.to.be.undefined;
  });

  it("resolve", async () => {
    const assetPromise = new AssetPromise((resolve) => {
      resolve(1);
    });
    const value = await assetPromise;
    expect(value).to.be.equal(1);
  });

  it("reject", async () => {
    const assetPromise = new AssetPromise((resolve, reject) => {
      reject(1);
    });
    try {
      await assetPromise;
    } catch (e) {
      expect(e).to.eq(1);
    }
  });

  it.each(["reject", "throw"])("releases cancellation and replays progress after executor %s", async (failure) => {
    const error = new Error("reject failure");
    const abort = vi.fn();
    const complete = vi.fn();
    const detail = vi.fn();
    const promise = new AssetPromise((_resolve, reject, setComplete, setDetail, onCancel) => {
      onCancel(abort);
      setComplete(1, 2);
      setDetail("mesh", 3, 4);
      if (failure === "throw") throw error;
      reject(error);
    });

    const canceled = promise.cancel();
    await expect(promise).rejects.toBe(error);
    expect(canceled).toBeUndefined();
    expect(abort).not.toHaveBeenCalled();
    promise.onProgress(complete, detail);
    expect(complete).toHaveBeenCalledWith(1, 2);
    expect(detail).toHaveBeenCalledWith("mesh", 3, 4);
  });

  it("then", async () => {
    const assetPromise = new AssetPromise<number>((resolve) => {
      resolve(1);
    });
    const value = await assetPromise
      .then((value) => {
        return value + 1;
      })
      .then((value) => {
        expect(value).to.eq(2);
        return value + 1;
      });

    expect(value).to.eq(3);
  });

  it("catch", async () => {
    const assetPromise = new AssetPromise<number>((resolve, reject) => {
      reject(1);
    });
    const value = await assetPromise.catch((reason) => reason + 1);
    expect(value).to.eq(2);
  });

  it("finally", async () => {
    const assetPromise = new AssetPromise<number>((resolve, reject) => {
      reject(1);
    })
      .finally(() => {
        expect(true).to.be.true;
      })
      .catch((reason) => reason + 1);
    const value = await assetPromise;
    expect(value).to.eq(2);
  });

  it("cancels once with the request as callback receiver", async () => {
    const abort = vi.fn(function (this: AssetPromise<number>) {
      expect(this.cancel()).toBeUndefined();
    });
    let finish: (value: number) => void;
    const promise = new AssetPromise<number>((resolve, _reject, _complete, _detail, onCancel) => {
      finish = resolve;
      onCancel(abort);
    });
    expect(promise.cancel()).toBe(promise);
    finish(1);
    expect(promise.cancel()).toBeUndefined();
    await expect(promise).rejects.toBe("canceled");
    expect(abort.mock.contexts).toEqual([promise]);
  });

  it("keeps the adopted result if its executor subsequently throws", async () => {
    let finish: (value: number) => void;
    const adopted = new Promise<number>((resolve) => (finish = resolve));
    const promise = new AssetPromise<number>((resolve) => {
      resolve(adopted);
      throw new Error("late throw");
    });
    expect(promise.cancel()).toBeUndefined();
    finish(1);
    await expect(promise).resolves.toBe(1);
  });

  it("progress", async () => {
    const assetPromise = new AssetPromise<number>((resolve, reject, setTaskCompleteProgress) => {
      let i = 0;
      let timeoutId = setInterval(() => {
        i++;
        setTaskCompleteProgress(i, 10);
        if (i === 10) {
          clearInterval(timeoutId);
          resolve(i);
        }
      }, 20);
    });

    let currentItemsLoaded;
    let currentItemsTotal;
    assetPromise.onProgress((loaded, total) => {
      currentItemsLoaded = loaded;
      currentItemsTotal = total;
    });

    await assetPromise.then((e) => {
      expect(currentItemsLoaded).to.eq(10);
      expect(currentItemsTotal).to.eq(10);
      expect(e).to.eq(10);
    });
  });

  it("promise immediately", async () => {
    let currentItemsLoaded;
    let currentItemsTotal;
    const assetPromise = new AssetPromise<number>((resolve, reject, setTaskCompleteProgress) => {
      setTaskCompleteProgress(10, 10);
      resolve(1);
    });

    assetPromise.onProgress((loaded, total) => {
      currentItemsLoaded = loaded;
      currentItemsTotal = total;
    });

    await assetPromise.then((e) => {
      expect(currentItemsLoaded).to.eq(10);
      expect(currentItemsTotal).to.eq(10);
      expect(e).to.eq(1);
    });
  });

  it("allows either progress callback to be omitted when replaying progress", async () => {
    const assetPromise = new AssetPromise<number>((resolve, reject, complete, detail) => {
      complete(1, 2);
      detail("asset", 1, 2);
      resolve(1);
    });

    expect(() => assetPromise.onProgress()).not.to.throw();
    expect(() => assetPromise.onProgress(() => {})).not.to.throw();
    expect(await assetPromise).to.eq(1);

    const details: [string, number, number][] = [];
    assetPromise.onProgress(undefined, (url, loaded, total) => details.push([url, loaded, total]));
    expect(details).to.deep.eq([["asset", 1, 2]]);
  });

  it("promise all basic", async () => {
    const promises = [];
    for (let i = 0; i < 10; i++) {
      const promise = new Promise((resolve) => {
        resolve(null);
      });
      promises.push(promise);
    }

    let currentLoaded = 0;
    await AssetPromise.all(promises).onProgress((loaded, total) => {
      currentLoaded++;
      expect(loaded).to.eq(currentLoaded);
      expect(total).to.eq(10);
    });
  });

  it("collects single-use iterables in iteration order and reports the final total", async () => {
    function* values() {
      yield Promise.resolve(1);
      yield AssetPromise.resolve(2);
      yield 3;
    }
    const progress = vi.fn();
    const result = AssetPromise.all(values()).onProgress(progress);
    await expect(result).resolves.toEqual([1, 2, 3]);
    expect(progress.mock.calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3]
    ]);
  });

  it.each([false, true])(
    "settles cached assets before the next microtask cancellation (wrapped then: %s)",
    async (wrapped) => {
      const progress = vi.fn();
      const values = [42, { id: 1 }, null, undefined];
      const cached = values.map((value) => AssetPromise.resolve(value));
      if (wrapped) cached.forEach((asset) => vi.spyOn(asset, "then"));
      const task = AssetPromise.all(cached).onProgress(progress);

      await Promise.resolve();

      expect(progress.mock.calls).toEqual(values.map((_, index) => [index + 1, values.length]));
      expect(task.cancel()).toBeUndefined();
      await expect(task).resolves.toEqual(values);
    }
  );

  it("closes the iterator if subscribing to a yielded promise throws", async () => {
    const error = new Error("invalid promise constructor");
    const promise = Object.defineProperty(Promise.resolve(1), "constructor", {
      get() {
        throw error;
      }
    });
    const close = vi.fn();
    function* values() {
      try {
        yield Promise.resolve(0);
        yield Promise.reject(new Error("earlier task"));
        yield promise;
      } finally {
        close();
      }
    }

    await expect(AssetPromise.all(values())).rejects.toBe(error);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["asset", "native"])("reads an overridden %s promise's then once and waits for all inputs", async (kind) => {
    const immediate = kind === "asset" ? AssetPromise.resolve(1) : Promise.resolve(1);
    const getThen = vi.fn(() => (complete: (value: number) => void, reject: (reason: Error) => void) => {
      complete(1);
      complete(99);
      reject(new Error("late rejection"));
    });
    Object.defineProperty(immediate, "then", { get: getThen });
    const progress = vi.fn();
    const result = AssetPromise.all([immediate, 2]).onProgress(progress);

    await expect(result).resolves.toEqual([1, 2]);
    expect(getThen).toHaveBeenCalledOnce();
    expect(progress.mock.calls).toEqual([
      [1, 2],
      [2, 2]
    ]);
  });

  it("stops iteration when an overridden then throws during subscription", async () => {
    const error = new Error("subscription failed");
    const task = Promise.resolve(1);
    task.then = () => {
      throw error;
    };
    const next = vi.fn();
    function* values() {
      yield task;
      next();
      throw new Error("unexpected iteration");
    }

    await expect(AssetPromise.all(values())).rejects.toBe(error);
    expect(next).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"])(
    "waits for a promise forwarded by a subclass before reporting progress (%s)",
    async (outcome) => {
      class Forwarded<T> extends AssetPromise<T> {
        constructor(private readonly value: T) {
          super((resolve) => resolve());
        }
        override then<A = T, B = never>(
          done?: ((value: T) => A | PromiseLike<A>) | null,
          fail?: ((reason: unknown) => B | PromiseLike<B>) | null
        ): AssetPromise<A | B> {
          return super.then(done ? () => done(this.value) : done, fail);
        }
      }
      const error = new Error("nested rejection");
      let finish: () => void;
      const child = new Promise<number>((resolve, reject) => {
        finish = () => (outcome === "resolve" ? resolve(42) : reject(error));
      });
      const progress = vi.fn();
      const result = AssetPromise.all([new Forwarded(child), 1]).onProgress(progress);
      await Promise.resolve();
      expect(progress.mock.calls).toEqual([[1, 2]]);

      finish();
      if (outcome === "resolve") {
        await expect(result).resolves.toEqual([42, 1]);
        expect(progress.mock.calls).toEqual([
          [1, 2],
          [2, 2]
        ]);
      } else {
        await expect(result).rejects.toBe(error);
        expect(progress).toHaveBeenCalledOnce();
      }
    }
  );

  it("rejects if a forwarded thenable's then getter throws", async () => {
    const error = new Error("nested getter");
    const child = Object.defineProperty({}, "then", {
      get() {
        throw error;
      }
    });
    const task = Object.defineProperty(Promise.resolve(1), "then", {
      value: (complete) => complete(child)
    });
    await expect(AssetPromise.all([task])).rejects.toBe(error);
  });

  it("reads a forwarded thenable once and ignores later settlements from the override", async () => {
    const child = Object.assign(() => {}, { value: 42 });
    const getThen = vi.fn(
      () =>
        function (this: typeof child, complete: (value: Promise<number>) => void) {
          complete(Promise.resolve(this.value));
        }
    );
    Object.defineProperty(child, "then", { get: getThen });
    const task = Object.defineProperty(Promise.resolve(1), "then", {
      value(complete, reject) {
        complete(child);
        complete(2);
        reject(new Error("late rejection"));
      }
    });
    await expect(AssetPromise.all([task])).resolves.toEqual([42]);
    expect(getThen).toHaveBeenCalledOnce();
  });

  it("adopts arbitrary thenables and forwards their rejection", async () => {
    const error = new Error("failed");
    const resolved = Promise.resolve(42);
    const thenable = { then: resolved.then.bind(resolved) };
    await expect(AssetPromise.all([thenable])).resolves.toEqual([42]);
    const rejected = Promise.reject(error);
    await expect(AssetPromise.all(new Set([{ then: rejected.then.bind(rejected) }]))).rejects.toBe(error);
  });

  it("unwraps callback thenables and their nested promises in arrays", async () => {
    const thenable = <T>(value: T) => ({
      then(done: (value: T) => void) {
        done(value);
      }
    });
    await expect(AssetPromise.all([thenable(8), thenable(Promise.resolve(8))])).resolves.toEqual([8, 8]);
  });

  it("promise all mixed", async () => {
    const promises = [];
    for (let i = 0; i < 2; i++) {
      const promise = new Promise((resolve) => {
        resolve(null);
      });
      promises.push(promise);
    }
    for (let i = 0; i < 2; i++) {
      promises.push(i);
    }

    const expects = [null, null, 0, 1];
    let currentLoaded = 0;

    await AssetPromise.all(promises)
      .onProgress((loaded, total) => {
        currentLoaded++;
        expect(loaded).to.eq(currentLoaded);
        expect(total).to.eq(4);
      })
      .then((value) => {
        expect(value).to.eql(expects);
      });

    await AssetPromise.all([]).then((value) => {
      expect(value.length).to.equal(0);
    });
  });

  it("manages fetch timeout, retryable timeout, in-flight and backoff cancellation cleanly", async () => {
    const savedXHR = globalThis.XMLHttpRequest;
    vi.useFakeTimers();
    (globalThis as any).XMLHttpRequest = undefined;
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Unlimited timeout (`timeout: 0` / `Infinity`) creates no timer
      fetchSpy.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            expect(vi.getTimerCount()).toBe(0);
            resolve(new Response("unlimited"));
          })
      );
      await expect(Promise.resolve(request("https://example.test/ok.txt", { timeout: 0 }))).resolves.toBe("unlimited");
      expect(vi.getTimerCount()).toBe(0);

      // Positive timeout aborts single attempt and retries
      let attempts = 0;
      fetchSpy.mockImplementation((_url, options) => {
        if (++attempts === 1) {
          return new Promise((_resolve, reject) => {
            options!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          });
        }
        return Promise.resolve(new Response('{"ok":true}'));
      });
      const retryPromise = Promise.resolve(
        request("https://example.test/retry.json", { timeout: 20, retryCount: 2, retryInterval: 50 })
      );
      await vi.advanceTimersByTimeAsync(75);
      expect(await retryPromise).toEqual({ ok: true });
      expect(attempts).toBe(2);
      expect(vi.getTimerCount()).toBe(0);

      // External AbortSignal cancels immediately during retry backoff and cleans up timers/listeners
      let backoffCalls = 0;
      fetchSpy.mockImplementation(() => {
        backoffCalls++;
        return Promise.reject(new Error("503"));
      });
      const backoffController = new AbortController();
      const backoffTask = Promise.resolve(
        request("https://example.test/backoff.txt", {
          retryCount: 3,
          retryInterval: 250,
          signal: backoffController.signal
        })
      ).catch((e) => e);
      await vi.advanceTimersByTimeAsync(40);
      expect(backoffCalls).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      backoffController.abort(new Error("cancelled-in-backoff"));
      expect(vi.getTimerCount()).toBe(0);
      expect((await backoffTask).message).toBe("cancelled-in-backoff");
      await vi.advanceTimersByTimeAsync(500);
      expect(backoffCalls).toBe(1);

      // In-flight cancel() clears timeout timer synchronously
      fetchSpy.mockImplementation(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          })
      );
      const inFlight = request("https://example.test/inflight.txt", {
        timeout: 500,
        retryCount: 3,
        retryInterval: 250
      });
      const inFlightSettled = Promise.resolve(inFlight).catch((e) => e);
      expect(vi.getTimerCount()).toBe(1);
      inFlight.cancel();
      expect(vi.getTimerCount()).toBe(0);
      expect(await inFlightSettled).toBe("canceled");
    } finally {
      (globalThis as any).XMLHttpRequest = savedXHR;
      vi.restoreAllMocks();
      vi.useRealTimers();
    }

    // Browser XHR path also honors external AbortSignal immediately across retries
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, "abort");
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function () {});
    try {
      const xhrController = new AbortController();
      const xhrTask = Promise.resolve(
        request("https://example.test/xhr.txt", { retryCount: 3, retryInterval: 250, signal: xhrController.signal })
      ).catch((e) => e);
      xhrController.abort(new Error("xhr-aborted"));
      expect(abortSpy).toHaveBeenCalledOnce();
      expect((await xhrTask).message).toBe("xhr-aborted");
    } finally {
      vi.restoreAllMocks();
    }
  });
});
