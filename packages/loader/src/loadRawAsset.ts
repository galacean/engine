import { AssetPromise } from "@galacean/engine-core";

/** Cancel only the request owned by this loader. ResourceManager handles other subscribers. */
export function loadRawAsset<T, A>(
  request: AssetPromise<T>,
  createAsset: (value: T) => A,
  deferCreation = false
): AssetPromise<A> {
  return new AssetPromise((resolve, reject, _, __, onCancel) => {
    let canceled = false;
    onCancel(() => {
      canceled = true;
      request.cancel();
    });

    // Keep the existing settlement order and allocate only once cancellation can no longer win.
    const response = new Promise<T>((accept, fail) => {
      request.then(accept, fail);
    });
    const ready = deferCreation ? response.then() : response;
    ready
      .then((value) => {
        if (!canceled) resolve(createAsset(value));
      })
      .catch(reject);
  });
}
