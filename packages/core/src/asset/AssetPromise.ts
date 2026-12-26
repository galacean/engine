/**
 * Asset Loading Promise.
 */
export class AssetPromise<T> implements PromiseLike<T> {
  /**
   * Creates a new resolved AssetPromise.
   * @returns A resolved AssetPromise.
   */
  static resolve(): AssetPromise<void>;

  /**
   * Creates a new resolved AssetPromise fork the provided value.
   * @param value - A value
   * @returns A AssetPromise whose internal state matches the provided promise.
   */
  static resolve<T>(value: T): AssetPromise<Awaited<T>>;

  /**
   * Creates a new resolved AssetPromise for the provided value.
   * @param value - A PromiseLike
   * @returns A AssetPromise whose internal state matches the provided promise.
   */
  static resolve<T>(value: PromiseLike<T>): AssetPromise<Awaited<T>>;

  static resolve<T>(value?: T | PromiseLike<T>): AssetPromise<Awaited<T>> | AssetPromise<void> {
    if (value === undefined) {
      return new AssetPromise<void>((resolve) => resolve());
    } else if (value instanceof AssetPromise || value instanceof Promise) {
      return new AssetPromise<Awaited<T>>((resolve, reject) => {
        value.then((resolved) => resolve(resolved as Awaited<T>), reject);
      });
    } else {
      return new AssetPromise<Awaited<T>>((resolve) => resolve(value as Awaited<T>));
    }
  }

  /**
   * Creates a AssetPromise that is resolved with an array of results when all of the provided PromiseLike resolve, or rejected when any PromiseLike is rejected.
   * @param values An array of PromiseLikes
   * @returns A new AssetPromise.
   */
  static all<T extends [] | unknown[]>(
    values: T extends [] ? [...T] : readonly [...T]
  ): AssetPromise<{ [K in keyof T]: Awaited<T[K]> }>;

  /**
   * Creates a AssetPromise that is resolved with an array of results when all of the provided PromiseLikes resolve, or rejected when any PromiseLikes is rejected.
   * @param values An iterable of PromiseLikes
   * @returns A new AssetPromise.
   */
  static all<T>(values: Iterable<T | PromiseLike<T>>): AssetPromise<Awaited<T>[]>;

  static all<T>(values: Iterable<T | PromiseLike<T>>): AssetPromise<Awaited<T>[]> {
    return new AssetPromise<Awaited<T>[]>((resolve, reject, setTaskCompleteProgress) => {
      let completed = 0;
      let results: (Awaited<T> | undefined)[] | null = null;
      const onComplete = (index: number, result: Awaited<T>) => {
        if (!results) return; // Iteration failed after this task was subscribed.
        results[index] = result;
        setTaskCompleteProgress(++completed, results.length);
        if (completed === results.length) resolve(results as Awaited<T>[]);
      };

      // Array.from closes the iterator on a subscription error even in loose ES5 builds.
      results = Array.from(values, (value, index) => {
        const task = value instanceof AssetPromise ? value : Promise.resolve(value);
        const then = task.then;
        const overridden = then !== AssetPromise.prototype.then && then !== Promise.prototype.then;
        let settled = false;
        Reflect.apply(then, task, [
          (result) => {
            if (settled) return;
            settled = true;
            // An override can forward a thenable before it settles. Read its then only once.
            if (overridden && result !== null && (typeof result === "object" || typeof result === "function")) {
              try {
                const nestedThen = result.then;
                if (typeof nestedThen === "function") {
                  const nested = {
                    then: (complete: (value: T) => void, fail) => Reflect.apply(nestedThen, result, [complete, fail])
                  };
                  Promise.resolve(nested).then((value) => onComplete(index, value), reject);
                  return;
                }
              } catch (error) {
                reject(error);
                return;
              }
            }
            // Defer only synchronous overrides of then. Cached loads must keep their original timing.
            if (results) onComplete(index, result);
            else Promise.resolve().then(() => onComplete(index, result));
          },
          (reason) => {
            if (settled) return;
            settled = true;
            reject(reason);
          }
        ]);
        return undefined;
      });
      if (results.length === 0) resolve(results as Awaited<T>[]);
    });
  }

  /** compatible with Promise */
  get [Symbol.toStringTag]() {
    return "AssetPromise";
  }

  private _state = PromiseState.Pending;
  private _promise: Promise<T>;
  private _taskCompleteProgress: TaskCompleteProgress;
  private _taskDetailProgress: Record<string, TaskCompleteProgress>;
  private _onTaskCompleteCallbacks: TaskCompleteCallback[] | undefined = [];
  private _onTaskDetailCallbacks: TaskDetailCallback[] | undefined = [];
  private _onCancelHandler?: () => void;
  private _reject?: (reason: any) => void;

  /**
   * Create an asset loading Promise.
   * @param executor - A callback used to initialize the promise. This callback is passed two arguments:
   * a resolve callback used to resolve the promise with a value or the result of another promise,
   * and a reject callback used to reject the promise with a provided reason or error.
   * and a setProgress callback used to set promise progress with a percent.
   */
  constructor(executor: AssetPromiseExecutor<T>) {
    let executorReturned = false;
    this._promise = new Promise((resolve, reject) => {
      const onResolve = (value: T | PromiseLike<T>) => {
        if (this._lockResolution(PromiseState.Resolved)) resolve(value);
      };
      this._reject = (reason) => {
        if (this._lockResolution(PromiseState.Rejected)) reject(reason);
      };
      const onCancel = (callback) => {
        if (this._state === PromiseState.Pending) this._onCancelHandler = callback;
      };
      const setTaskCompleteProgress = (loaded: number, total: number) => {
        if (this._state !== PromiseState.Pending) return;
        const progress = (this._taskCompleteProgress ||= { loaded, total });
        progress.loaded = loaded;
        progress.total = total;
        this._onTaskCompleteCallbacks!.forEach((callback) => callback(loaded, total));
      };
      const setTaskDetailProgress = (url: string, loaded: number, total: number) => {
        if (this._state !== PromiseState.Pending) return;
        this._taskDetailProgress ||= {};
        const progress = (this._taskDetailProgress[url] ||= { loaded, total });
        progress.loaded = loaded;
        progress.total = total;
        this._onTaskDetailCallbacks!.forEach((callback) => callback(url, loaded, total));
      };

      executor(onResolve, this._reject, setTaskCompleteProgress, setTaskDetailProgress, onCancel);
      executorReturned = true;
    });
    // The native Promise catches an executor exception before its constructor returns
    if (!executorReturned) this._lockResolution(PromiseState.Rejected);
  }

  /**
   * Progress callback.
   * @param onTaskComplete - This callback function provides information about the overall progress of the task. For example, in batch processing tasks, you can use the loaded and total parameters to calculate the percentage of task completion or display a progress bar
   * @param onTaskDetail - This callback function provides detailed progress information about the task. For instance, in file downloading scenarios, you can use the loaded and total parameters to calculate the download progress percentage and utilize the url parameter to provide additional details such as download speed and estimated remaining time
   * @returns AssetPromise
   */
  onProgress(
    onTaskComplete?: (loaded: number, total: number) => void,
    onTaskDetail?: (identifier: string, loaded: number, total: number) => void
  ): AssetPromise<T> {
    const completeProgress = this._taskCompleteProgress;
    const detailProgress = this._taskDetailProgress;
    if (completeProgress) {
      onTaskComplete?.(completeProgress.loaded, completeProgress.total);
    }

    if (detailProgress) {
      for (const url in detailProgress) {
        const { loaded, total } = detailProgress[url];
        onTaskDetail?.(url, loaded, total);
      }
    }

    if (onTaskComplete) this._onTaskCompleteCallbacks?.push(onTaskComplete);
    if (onTaskDetail) this._onTaskDetailCallbacks?.push(onTaskDetail);

    return this;
  }

  then<TResult1 = T, TResult2 = never>(
    onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): AssetPromise<TResult1 | TResult2> {
    return new AssetPromise<TResult1 | TResult2>((resolve, reject) => {
      this._promise.then(onfulfilled, this._rejectionHandler(onrejected)).then(resolve).catch(reject);
    });
  }

  /**
   * Attaches a callback for only the rejection of the Promise.
   * @param onRejected - The callback to execute when the Promise is rejected.
   * @returns A Promise for the completion of the callback.
   */
  catch(onRejected: (reason: any) => any): AssetPromise<T> {
    return new AssetPromise<T>((resolve, reject) => {
      this._promise.catch(this._rejectionHandler(onRejected)).then(resolve).catch(reject);
    });
  }

  /**
   * Attaches a callback that is invoked when the Promise is settled (fulfilled or rejected).
   * The callback result is ignored and the original value/reason is preserved per Promise spec.
   * Returns an AssetPromise to keep chainability with AssetPromise methods.
   * @param onFinally - The callback to execute when the Promise is settled.
   * @returns An AssetPromise for the completion of the callback.
   */
  finally(onFinally?: () => void): AssetPromise<T> {
    return this.then(
      (value) => {
        onFinally?.();
        return value;
      },
      (reason) => {
        onFinally?.();
        throw reason;
      }
    );
  }

  /**
   * Cancel promise request.
   * @returns Asset promise
   */
  cancel(): AssetPromise<T> | undefined {
    if (!this._reject) return;
    const onCancel = this._onCancelHandler;
    this._reject("canceled");
    onCancel?.call(this);
    return this;
  }

  /**
   * Returns true for a known rejection, including cancellation.
   * @internal
   */
  _isRejected(): boolean {
    return this._state === PromiseState.Rejected;
  }

  private _rejectionHandler<R>(handler?: ((reason: any) => R) | null) {
    return (reason: any) => {
      // A resolved promise can still reject if it adopted another promise
      this._state = PromiseState.Rejected;
      if (typeof handler === "function") return handler(reason);
      throw reason;
    };
  }

  private _lockResolution(state: PromiseState): boolean {
    if (this._state !== PromiseState.Pending) return false;
    this._state = state;
    this._reject = undefined;
    this._onTaskCompleteCallbacks = undefined;
    this._onTaskDetailCallbacks = undefined;
    this._onCancelHandler = undefined;
    return true;
  }
}

interface AssetPromiseExecutor<T> {
  (
    resolve: (value?: T | PromiseLike<T>) => void,
    reject: (reason?: any) => void,
    setTaskCompleteProgress: TaskCompleteCallback,
    setTaskDetailProgress: TaskDetailCallback,
    onCancel: (callback: () => void) => void
  ): void;
}

enum PromiseState {
  Pending,
  Resolved,
  Rejected
}

type TaskCompleteProgress = {
  loaded: number;
  total: number;
};
type TaskCompleteCallback = (loaded: number, total: number) => void;
type TaskDetailCallback = (url: string, loaded: number, total: number) => void;
