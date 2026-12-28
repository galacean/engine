import { AssetPromise } from "@galacean/engine";

declare const thenable: { then(done: (value: number) => void): void };
declare const nested: PromiseLike<Promise<number>>;

async function checkResults() {
  const result = await AssetPromise.all([thenable]);
  result satisfies [number];
  // @ts-expect-error The result is the delivered number.
  result[0].then(() => {});

  const inputs = [
    nested,
    Promise.resolve("text"),
    AssetPromise.resolve(true),
    null,
    undefined,
    { then: "data" }
  ] as const;
  const mixed = await AssetPromise.all(inputs);
  mixed satisfies [number, string, boolean, null, undefined, { then: string }];
  // @ts-expect-error The inner promise has also been unwrapped.
  mixed[0].then(() => {});

  const array = [thenable];
  (await AssetPromise.all(array)) satisfies number[];
  (await AssetPromise.all([])) satisfies [];
}
