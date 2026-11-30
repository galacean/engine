import { AssetPromise, AssetType, ResourceManager, WebGLEngine } from "@galacean/engine";
import { GLTFResource } from "@galacean/engine-loader";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

let engine: WebGLEngine;
const url = "models/shared.glb";
const materialUrl = url + "?q=materials[0]";
const asset = { instanceId: 123456, materials: [{ name: "material" }] };

beforeAll(async () => {
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => engine.destroy());

function setup() {
  const manager = new ResourceManager(engine);
  const loads: {
    finish(): void;
    notify(path: string, value: unknown): void;
    complete(loaded: number, total: number): void;
    detail(url: string, loaded: number, total: number): void;
    canceled: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.spyOn(ResourceManager._loaders[AssetType.GLTF], "load").mockImplementation(
    () =>
      new AssetPromise((resolve, _reject, complete, detail, onCancel) => {
        const canceled = vi.fn();
        onCancel(canceled);
        loads.push({
          finish: () => resolve(asset),
          notify: manager._getSubAssetNotifier(url),
          complete,
          detail,
          canceled
        });
      })
  );
  return { manager, loads };
}

it.each([url, materialUrl])("isolates cancellation in either order for %s", async (key) => {
  for (const firstToCancel of [0, 1]) {
    const { manager, loads } = setup();
    const requests = [manager.load(key), manager.load(key)];
    const failed = expect(requests[firstToCancel]).rejects.toBe("canceled");
    requests[firstToCancel].cancel();
    expect(loads).toHaveLength(1);
    expect(loads[0].canceled).not.toHaveBeenCalled();
    loads[0].finish();
    await failed;
    expect(await requests[1 - firstToCancel]).toBe(key === url ? asset : asset.materials[0]);
  }
});

it("cancels only after the last main or sub-asset caller leaves and allows an immediate retry", async () => {
  const { manager, loads } = setup();
  const requests = [manager.load(materialUrl), manager.load(url), manager.load(materialUrl)];
  const failed = Promise.allSettled(requests);
  requests[0].cancel();
  requests[0].cancel();
  requests[1].cancel();
  expect(loads[0].canceled).not.toHaveBeenCalled();
  requests[2].cancel();
  expect(loads[0].canceled).toHaveBeenCalledOnce();
  const retry = manager.load(materialUrl);
  const followed = manager.load(url);
  expect(loads).toHaveLength(2);
  loads[0].notify("materials[0]", { name: "stale" });
  await failed;
  loads[1].finish();
  expect(await retry).toBe(asset.materials[0]);
  expect(await followed).toBe(asset);
  expect(manager.getFromCache(url)).toBe(asset);
});

it("replays progress and keeps eager sub-assets available to later callers", async () => {
  const { manager, loads } = setup();
  const first = manager.load(materialUrl);
  const load = loads[0];
  load.complete(1, 3);
  load.detail("buffer", 4, 8);
  const complete = vi.fn();
  const detail = vi.fn();
  const second = manager.load(materialUrl).onProgress(complete, detail);
  expect(complete).toHaveBeenCalledWith(1, 3);
  expect(detail).toHaveBeenCalledWith("buffer", 4, 8);
  const failed = expect(second).rejects.toBe("canceled");
  second.cancel();
  load.complete(2, 3);
  expect(complete).toHaveBeenCalledTimes(1);
  load.notify("materials[0]", asset.materials[0]);
  expect(await first).toBe(asset.materials[0]);
  expect(await manager.load(materialUrl)).toBe(asset.materials[0]);
  await failed;
  load.finish();
});

it("cancels all callers of one sub-asset URL without canceling a sibling", async () => {
  const { manager, loads } = setup();
  const first = manager.load(materialUrl);
  const second = manager.load(materialUrl);
  const sibling = manager.load(url + "?q=instanceId");
  const failed = Promise.allSettled([first, second]);
  manager.cancelNotLoaded(materialUrl);
  expect(loads[0].canceled).not.toHaveBeenCalled();
  expect(await failed).toEqual(Array(2).fill({ status: "rejected", reason: "canceled" }));
  loads[0].finish();
  expect(await sibling).toBe(asset.instanceId);
});

it("keeps the owner of a delivered sub-asset alive when the remaining caller cancels", async () => {
  const { manager, loads } = setup();
  const main = manager.load(url);
  const child = manager.load(materialUrl);
  loads[0].notify("materials[0]", asset.materials[0]);
  expect(await child).toBe(asset.materials[0]);
  const failed = expect(main).rejects.toBe("canceled");
  main.cancel();
  expect(loads[0].canceled).not.toHaveBeenCalled();
  loads[0].finish();
  await failed;
  expect(manager.getFromCache(url)).toBe(asset);
});

it.each([true, false])("explicit cancellation rejects every caller (all URLs: %s)", async (all) => {
  const { manager, loads } = setup();
  const failed = Promise.allSettled([manager.load(url), manager.load(materialUrl)]);
  if (all) manager.cancelNotLoaded();
  else manager.cancelNotLoaded([url]);
  expect(loads[0].canceled).toHaveBeenCalledOnce();
  expect(await failed).toEqual(Array(2).fill({ status: "rejected", reason: "canceled" }));
});

it("loads a glTF once when one caller cancels and another awaits its default scene", async () => {
  const manager = engine.resourceManager;
  const model = "shared-scene.gltf";
  const content = { asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "Shared" }] };
  const blob = URL.createObjectURL(new Blob([JSON.stringify(content)]));
  manager.registerVirtualResources([{ virtualPath: model, path: blob, type: AssetType.GLTF }]);
  const loader = vi.spyOn(ResourceManager._loaders[AssetType.GLTF], "load");
  try {
    const first = manager.load(model);
    const child = manager.load(model + "?q=defaultSceneRoot");
    const main = manager.load<GLTFResource>(model);
    const failed = expect(first).rejects.toBe("canceled");
    first.cancel();
    const scene = await child;
    expect(scene).toBeDefined();
    expect((await main).defaultSceneRoot).toBe(scene);
    expect(loader).toHaveBeenCalledTimes(1);
    await failed;
  } finally {
    URL.revokeObjectURL(blob);
  }
});

it("keeps a same-URL retry started synchronously by the loader's cancellation handler", async () => {
  const { manager, loads } = setup();
  const first = manager.load(url);
  const failed = expect(first).rejects.toBe("canceled");
  let retry: AssetPromise<unknown>;
  loads[0].canceled.mockImplementationOnce(() => {
    retry = manager.load(url);
  });
  manager.cancelNotLoaded();
  expect(loads).toHaveLength(2);
  expect(loads[1].canceled).not.toHaveBeenCalled();
  loads[1].finish();
  expect(await retry).toBe(asset);
  await failed;
});
