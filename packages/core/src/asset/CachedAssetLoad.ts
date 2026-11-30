import { AssetPromise } from "./AssetPromise";

/** Tracks the callers waiting for one cacheable main asset and its sub-assets. @internal */
export class CachedAssetLoad {
  private readonly _subscribers = new Map<string | undefined, Set<Subscriber>>();
  private readonly _ready = new Map<string, unknown>();
  private _main?: AssetPromise<unknown>;
  private _canceled = false;
  // A caller already using an eager result depends on its owner completing successfully.
  private _deliveredSubAsset = false;

  constructor(private readonly _release: () => void) {}

  start(main: AssetPromise<unknown>): void {
    this._main = main;
    main
      .onProgress(
        (loaded, total) => this._broadcast((s) => s.complete(loaded, total)),
        (url, loaded, total) => this._broadcast((s) => s.detail(url, loaded, total))
      )
      .then(
        (asset) => this._finish((s) => s.resolveMain(asset)),
        (error) => this._finish((s) => s.reject(error))
      );
    if (this._canceled) main.cancel();
  }

  subscribe<T>(path: string | undefined, select: (asset: unknown) => T): AssetPromise<T> {
    return new AssetPromise<T>((resolve, reject, complete, detail, onCancel) => {
      if (this._canceled) return reject("canceled");
      if (path !== undefined && this._ready.has(path)) {
        this._deliveredSubAsset = true;
        return resolve(this._ready.get(path) as T);
      }

      let subscribers = this._subscribers.get(path);
      if (!subscribers) this._subscribers.set(path, (subscribers = new Set()));
      const subscriber: Subscriber = {
        resolve,
        reject,
        complete,
        detail,
        resolveMain: (asset) => {
          try {
            resolve(select(asset));
          } catch (error) {
            reject(error);
          }
        }
      };
      subscribers.add(subscriber);
      this._main?._replayProgress(complete, detail);
      onCancel(() => {
        subscribers.delete(subscriber);
        if (!subscribers.size) this._subscribers.delete(path);
        if (!this._subscribers.size && !this._deliveredSubAsset) this.cancel();
      });
    });
  }

  publish(path: string, value: unknown): void {
    this._ready.set(path, value);
    const subscribers = this._subscribers.get(path);
    if (subscribers) {
      this._subscribers.delete(path);
      this._deliveredSubAsset = true;
      subscribers.forEach((s) => s.resolve(value));
    }
  }

  cancel(path?: string): void {
    if (path !== undefined) {
      const subscribers = this._subscribers.get(path);
      if (!subscribers) return;
      this._subscribers.delete(path);
      subscribers.forEach((s) => s.reject("canceled"));
      if (this._subscribers.size || this._deliveredSubAsset) return;
    }
    // A cancellation handler can synchronously request the same URL again.
    this._canceled = true;
    this._finish((s) => s.reject("canceled"));
    this._main?.cancel();
  }

  private _broadcast(notify: (subscriber: Subscriber) => void): void {
    // Callers joining from a progress callback receive that progress through replay.
    const snapshot: Subscriber[] = [];
    this._subscribers.forEach((group) => group.forEach((s) => snapshot.push(s)));
    snapshot.forEach(notify);
  }

  private _finish(notify: (subscriber: Subscriber) => void): void {
    this._release();
    this._subscribers.forEach((group) => group.forEach(notify));
    this._subscribers.clear();
    this._ready.clear();
  }
}

interface Subscriber {
  resolve(value: unknown): void;
  resolveMain(asset: unknown): void;
  reject(reason: unknown): void;
  complete(loaded: number, total: number): void;
  detail(url: string, loaded: number, total: number): void;
}
