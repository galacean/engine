/** @internal */
export class WorkerPool<T, U> {
  private readonly _taskQueue: TaskItem<T, U>[] = [];
  private readonly _workerItems: WorkerItem<U>[] = [];

  async prepareWorker(count: number, workerURL: string, initMessage: T) {
    // Keep every worker reachable from destroy(), including those still initializing.
    for (let i = 0; i < count; i++) {
      const worker = new Worker(workerURL);
      const item: WorkerItem<U> = { worker };
      this._workerItems.push(item);
      worker.addEventListener("message", ({ data }) => {
        if (data.error) item.reject?.(data.error);
        else item.resolve?.(data);
        this._nextTask(item);
      });
      worker.onerror = (event) => {
        item.reject?.(new Error(event.message));
        this._nextTask(item);
      };
    }
    await Promise.all(
      this._workerItems.map(
        (item) =>
          new Promise<void>((resolve, reject) => {
            item.resolve = () => resolve();
            item.reject = reject;
            item.worker.postMessage(initMessage);
          })
      )
    );
  }

  postMessage(message: T): Promise<U> {
    if (!this._workerItems.length) return Promise.reject(new Error("KTX2 transcoder released"));
    return new Promise((resolve, reject) => {
      this._taskQueue.push({ message, resolve, reject });
      const idle = this._workerItems.find((item) => !item.reject);
      if (idle) this._nextTask(idle);
    });
  }

  destroy() {
    const error = new Error("KTX2 transcoder released");
    for (const item of this._workerItems) {
      item.worker.terminate();
      item.reject?.(error);
      item.resolve = item.reject = undefined;
    }
    for (const task of this._taskQueue) task.reject(error);
    this._workerItems.length = this._taskQueue.length = 0;
  }

  private _nextTask(item: WorkerItem<U>) {
    while (this._taskQueue.length) {
      const task = this._taskQueue.shift()!;
      item.resolve = task.resolve;
      item.reject = task.reject;
      try {
        item.worker.postMessage(task.message);
        return;
      } catch (error) {
        task.reject(error);
      }
    }
    item.resolve = item.reject = undefined;
  }
}

interface WorkerItem<U> {
  worker: Worker;
  resolve?: (result: U) => void;
  reject?: (reason: unknown) => void;
}

interface TaskItem<T, U> {
  message: T;
  resolve: (result: U) => void;
  reject: (reason: unknown) => void;
}
