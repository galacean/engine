import {
  AssetPromise,
  AssetType,
  PBRMaterial,
  ResourceManager,
  Shader,
  ShaderLanguage,
  Texture2D
} from "@galacean/engine";
import "@galacean/engine-loader";
import { WebGLEngine } from "@galacean/engine";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

describe("ResourceManager", () => {
  let engine: WebGLEngine;
  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    engine.run();
  });

  beforeEach(() => {
    engine.sceneManager.activeScene.createRootEntity("root");
  });
  describe("getFromCache test", () => {
    it("findEntityByName", () => {
      const texture = new Texture2D(engine, 128, 128);
      const textureUrl = "aa/bb/cc";

      // @ts-ignore
      engine.resourceManager._assetUrlPool[textureUrl] = texture;

      let getResource = engine.resourceManager.getFromCache(textureUrl);
      expect(getResource).equal(texture);

      const wrongUrl = "aa/bb/ccX";
      getResource = engine.resourceManager.getFromCache(wrongUrl);
      expect(getResource).equal(null);
    });

    it("returns a virtual resource from the cache by its logical path", async () => {
      const resourceManager = engine.resourceManager;
      const virtualPath = "Prefab/Cache/Character.prefab";
      const physicalPath = "blob:https://local.alipay.net/cache-character";
      const resource = { instanceId: 987654324 };
      resourceManager.registerVirtualResources([{ virtualPath, path: physicalPath, type: AssetType.Prefab }]);
      // @ts-ignore -- replace the internal loader to isolate cache-key behavior
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Prefab], "load")
        .mockReturnValue(AssetPromise.resolve(resource) as any);

      try {
        expect(await resourceManager.load(virtualPath)).equal(resource);
        expect(resourceManager.getFromCache(virtualPath)).equal(resource);
        expect(resourceManager.getFromCache(physicalPath)).equal(resource);
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it("resolves relative cache keys against baseUrl", async () => {
      const resourceManager = engine.resourceManager;
      const relativePath = "Prefab/Cache/Relative.prefab";
      const resource = { instanceId: 987654325 };
      resourceManager.baseUrl = "https://base.example.com/project/";
      // @ts-ignore -- replace the internal loader to isolate cache-key behavior
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Prefab], "load")
        .mockReturnValue(AssetPromise.resolve(resource) as any);

      try {
        expect(await resourceManager.load(relativePath)).equal(resource);
        expect(resourceManager.getFromCache(relativePath)).equal(resource);
      } finally {
        resourceManager.baseUrl = null;
        loaderSpy.mockRestore();
      }
    });
  });

  describe("request reuse and scene ownership", () => {
    function setupRetry(first: AssetPromise<unknown>) {
      const manager = new ResourceManager(engine);
      const asset = {};
      const loader = vi.spyOn(ResourceManager._loaders[AssetType.JSON], "load");
      onTestFinished(() => loader.mockRestore());
      loader.mockReturnValueOnce(first).mockReturnValueOnce(AssetPromise.resolve(asset));
      return { asset, loader, load: () => manager.load("retry.json") };
    }

    it("retries in the same call stack after the loader executor throws", async () => {
      const error = new Error("invalid data");
      const first = new AssetPromise(() => {
        throw error;
      });
      const { asset, loader, load } = setupRetry(first);
      const failed = load();
      const retry = load();
      await expect(failed).rejects.toBe(error);
      await expect(retry).resolves.toBe(asset);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it("retries an adopted rejection from a handler registered before the manager's", async () => {
      const error = new Error("invalid data");
      const first = new AssetPromise((resolve) => resolve(Promise.reject(error)));
      const { asset, loader, load } = setupRetry(first);
      const retry = first.catch(load);
      await expect(load()).rejects.toBe(error);
      await expect(retry).resolves.toBe(asset);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it("shares a synchronously fulfilled main request before it reaches the cache", async () => {
      const manager = new ResourceManager(engine);
      const url = "synchronous.json";
      const value = { identity: Symbol() };
      const load = vi
        .spyOn(ResourceManager._loaders[AssetType.JSON], "load")
        .mockReturnValue(AssetPromise.resolve(value));
      try {
        const first = manager.load(url);
        const second = manager.load(url);
        expect(load).toHaveBeenCalledOnce();
        expect(await first).toBe(value);
        expect(await second).toBe(value);
        expect(manager.getFromCache(url)).toBe(value);
      } finally {
        load.mockRestore();
      }
    });
  });

  describe("findResourcesByType", () => {
    it("findResourcesByType", () => {
      const textures = engine.resourceManager.findResourcesByType(Texture2D);
      expect(textures.length).equal(5);
    });
  });

  describe("queryPath", () => {
    it("no encode", () => {
      // @ts-ignore
      const { assetBaseURL } = engine.resourceManager._parseURL(
        "https://cdn.ali.com/inner.jpg?x-oss-process=image/resize,l_1024"
      );
      expect(assetBaseURL).equal("https://cdn.ali.com/inner.jpg?x-oss-process=image/resize,l_1024");
    });

    it("encode", () => {
      // @ts-ignore
      const { assetBaseURL } = engine.resourceManager._parseURL(
        "https://cdn.ali.com/inner.jpg?x-oss-process=image%25resize,l_1024"
      );
      expect(assetBaseURL).equal("https://cdn.ali.com/inner.jpg?x-oss-process=image%25resize,l_1024");
    });

    it("query path", () => {
      // @ts-ignore
      const { assetBaseURL, queryPath } = engine.resourceManager._parseURL("https://cdn.ali.com/inner.jpg?q=abc");
      expect(assetBaseURL).equal("https://cdn.ali.com/inner.jpg");
      expect(queryPath).equal("abc");
    });
  });

  describe("load subAsset", () => {
    it("shares one loader call across main and sub-asset requests", async () => {
      const resourceManager = new ResourceManager(engine);
      const url = "shared-request.glb";
      const material = { name: "material" };
      const asset = { materials: [material] };
      const load = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(AssetPromise.resolve(asset));

      try {
        const results = await Promise.all([
          resourceManager.load(url),
          resourceManager.load(url),
          resourceManager.load(`${url}?q=materials[0]`)
        ]);
        expect(results).toEqual([asset, asset, material]);
        expect(load).toHaveBeenCalledOnce();
      } finally {
        load.mockRestore();
      }
    });
  });

  describe("load asset", () => {
    it.each(["success", "failure", "cancellation"])("releases in-flight batch references on %s", async (outcome) => {
      const manager = engine.resourceManager;
      const first = new Texture2D(engine, 1, 1);
      const slow = Promise.withResolvers<Texture2D>();
      const paths = [`first-${outcome}.png`, `slow-${outcome}.png`];
      const loader = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValueOnce(AssetPromise.resolve(first))
        .mockReturnValueOnce(AssetPromise.resolve(slow.promise));
      onTestFinished(() => {
        loader.mockRestore();
      });

      const ready = Promise.withResolvers<void>();
      const batch = manager.load<Texture2D[]>(paths).onProgress(() => ready.resolve());
      const shared = manager.load<Texture2D>(paths[1]);
      await ready.promise;
      manager.gc();
      expect.soft(first.destroyed).toBe(false);

      if (outcome === "failure") {
        const error = new Error("second image failed");
        slow.reject(error);
        await expect(batch).rejects.toBe(error);
        await expect(shared).rejects.toBe(error);
      } else {
        if (outcome === "cancellation") {
          batch.cancel();
          await expect(batch).rejects.toBe("canceled");
          manager.gc();
          expect(first.destroyed).toBe(true);
        }
        const second = new Texture2D(engine, 1, 1);
        slow.resolve(second);
        await expect(shared).resolves.toBe(second);
        if (outcome === "success") await expect(batch).resolves.toEqual([first, second]);
        expect(second.refCount).toBe(0);
        second.destroy();
      }
      manager.gc();
      expect(first.destroyed).toBe(true);
    });

    it("loads concurrent uncached requests independently", async () => {
      const resourceManager = engine.resourceManager;
      const url = "Assets/concurrent.scene";
      const resolves: ((value?: any) => void)[] = [];
      const cachePool = (resourceManager as any)._assetUrlPool;
      cachePool[url] = { instanceId: 987654329 };
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Scene], "load")
        .mockImplementation(() => new AssetPromise((resolve) => resolves.push(resolve)) as any);

      try {
        const firstPromise = resourceManager.load<any>({ type: AssetType.Scene, url });
        const secondPromise = resourceManager.load<any>({ type: AssetType.Scene, url });

        expect(loaderSpy).toHaveBeenCalledTimes(2);

        const firstResource = { instanceId: 987654326 };
        const secondResource = { instanceId: 987654327 };
        resolves[0](firstResource);
        resolves[1](secondResource);

        await expect(firstPromise).resolves.toBe(firstResource);
        await expect(secondPromise).resolves.toBe(secondResource);
      } finally {
        delete cachePool[url];
        resourceManager.cancelNotLoaded(url);
        loaderSpy.mockRestore();
      }
    });

    it("cancels every pending uncached request for a URL", async () => {
      const resourceManager = engine.resourceManager;
      const url = "Assets/cancel.scene";
      const resolves: ((value?: any) => void)[] = [];
      const cancelSpies = [vi.fn(), vi.fn(), vi.fn()];
      let loadIndex = 0;
      const loaderSpy = vi.spyOn(ResourceManager._loaders[AssetType.Scene], "load").mockImplementation(
        () =>
          new AssetPromise((resolve, _reject, _setComplete, _setDetail, onCancel) => {
            resolves.push(resolve);
            onCancel(cancelSpies[loadIndex++]);
          }) as any
      );

      try {
        const firstPromise = resourceManager.load<any>({ type: AssetType.Scene, url });
        const secondPromise = resourceManager.load<any>({ type: AssetType.Scene, url });
        resolves[0]({ instanceId: 987654328 });
        await expect(firstPromise).resolves.toEqual({ instanceId: 987654328 });

        const thirdPromise = resourceManager.load<any>({ type: AssetType.Scene, url });
        resourceManager.cancelNotLoaded(url);

        expect(cancelSpies[0]).not.toHaveBeenCalled();
        expect(cancelSpies[1]).toHaveBeenCalledOnce();
        expect(cancelSpies[2]).toHaveBeenCalledOnce();
        await expect(secondPromise).rejects.toBe("canceled");
        await expect(thirdPromise).rejects.toBe("canceled");
      } finally {
        resourceManager.cancelNotLoaded(url);
        loaderSpy.mockRestore();
      }
    });

    describe("uncached requests waiting for a mini-game subpackage", () => {
      const url = "Scenes/level.scene";
      const remote = "levels/level.scene";

      function setup() {
        const manager = new ResourceManager(engine);
        manager.registerVirtualResources([
          { virtualPath: url, path: remote, type: AssetType.Scene, subpackageName: "levels" }
        ]);
        const ready: (() => void)[] = [];
        manager["_loadSubpackage"] = (_name, onReady) => ready.push(onReady);
        return { manager, ready };
      }

      it.each(["url", "all"])("cancels both waits before the asset starts (%s)", async (mode) => {
        const { manager, ready } = setup();
        const load = vi
          .spyOn(ResourceManager._loaders[AssetType.Scene], "load")
          .mockReturnValue(AssetPromise.resolve({}));
        try {
          const results = Promise.allSettled([manager.load(url), manager.load(url)]);
          expect(ready).toHaveLength(2);
          if (mode === "url") manager.cancelNotLoaded(url);
          else manager.cancelNotLoaded();
          ready.forEach((resume) => resume());
          expect(await results).toEqual(Array(2).fill({ status: "rejected", reason: "canceled" }));
          expect(load).not.toHaveBeenCalled();
        } finally {
          load.mockRestore();
        }
      });

      it("loads concurrent uncached subpackage waits independently", async () => {
        const { manager, ready } = setup();
        const firstScene = { instanceId: 101 };
        const secondScene = { instanceId: 102 };
        const loadScene = vi
          .spyOn(ResourceManager._loaders[AssetType.Scene], "load")
          .mockReturnValueOnce(AssetPromise.resolve(firstScene))
          .mockReturnValueOnce(AssetPromise.resolve(secondScene));
        try {
          const wait = manager.load(url);
          const secondWait = manager.load(url);
          ready.forEach((resume) => resume());
          expect(await wait).toBe(firstScene);
          expect(await secondWait).toBe(secondScene);
          expect(loadScene).toHaveBeenCalledTimes(2);
        } finally {
          loadScene.mockRestore();
        }
      });
    });

    it.each([true, false])(
      "forwards progress and cancellation after a subpackage becomes ready (synchronous: %s)",
      async (sync) => {
        const manager = new ResourceManager(engine);
        const url = "textures/level.png";
        manager.registerVirtualResources([
          { virtualPath: url, path: url, type: AssetType.Texture, subpackageName: "levels" }
        ]);
        let ready: () => void;
        manager["_loadSubpackage"] = (_name, onReady) => {
          ready = onReady;
          if (sync) ready();
        };
        let progress: (loaded: number, total: number) => void;
        const cancel = vi.fn();
        const fresh = { instanceId: 107 };
        const loader = vi
          .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
          .mockReturnValueOnce(
            new AssetPromise((_resolve, _reject, complete, _detail, onCancel) => {
              progress = complete;
              onCancel(cancel);
            })
          )
          .mockReturnValueOnce(AssetPromise.resolve(fresh));
        try {
          const observed = vi.fn();
          const first = manager.load(url).onProgress(observed);
          if (!sync) ready();
          await Promise.resolve();
          progress(1, 2);
          expect(observed).toHaveBeenCalledWith(1, 2);
          const retry = first.catch(() => {
            const next = manager.load(url);
            if (!sync) ready();
            return next;
          });
          first.cancel();
          expect(cancel).toHaveBeenCalledOnce();
          expect(await retry).toBe(fresh);
          expect(await manager.load(url)).toBe(fresh);
          expect(loader).toHaveBeenCalledTimes(2);
        } finally {
          loader.mockRestore();
        }
      }
    );

    it.each([true, false])(
      "rejects and cleans up tracking when a loader throws synchronously after subpackage ready (synchronous: %s)",
      async (sync) => {
        const manager = new ResourceManager(engine);
        const url = "textures/sync-throw.png";
        manager.registerVirtualResources([
          { virtualPath: url, path: url, type: AssetType.Texture, subpackageName: "levels" }
        ]);
        let ready: () => void;
        manager["_loadSubpackage"] = (_name, onReady) => {
          ready = onReady;
          if (sync) ready();
        };
        const error = new Error("invalid subpackage item");
        const loader = vi.spyOn(ResourceManager._loaders[AssetType.Texture], "load").mockImplementation(() => {
          throw error;
        });
        try {
          const pending = manager.load(url);
          if (!sync) ready();
          await expect(pending).rejects.toBe(error);
          expect((manager as any)._loadingPromises.size).toBe(0);
        } finally {
          loader.mockRestore();
        }
      }
    );

    it("loads virtual subpackage assets immediately through the default Web _loadSubpackage hook", async () => {
      const manager = new ResourceManager(engine);
      const url = "textures/web-subpackage.png";
      manager.registerVirtualResources([
        { virtualPath: url, path: "remote/web-subpackage.png", type: AssetType.Texture, subpackageName: "levels" }
      ]);
      const asset = { instanceId: 108 };
      const loader = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(AssetPromise.resolve(asset));
      try {
        await expect(manager.load(url)).resolves.toBe(asset);
        expect(loader).toHaveBeenCalledOnce();
      } finally {
        loader.mockRestore();
      }
    });

    it("cancels all concurrent uncached requests for a URL and all pending requests globally", async () => {
      const resourceManager = new ResourceManager(engine);
      const sceneUrl = "Assets/cancel-concurrent.scene";
      const cachedUrl = "Assets/cancel-cached.json";
      const sceneCancels = [vi.fn(), vi.fn()];
      const cachedCancel = vi.fn();
      let sceneIndex = 0;
      const uncachedSpy = vi.spyOn(ResourceManager._loaders[AssetType.Scene], "load").mockImplementation(
        () =>
          new AssetPromise((_resolve, _reject, _setComplete, _setDetail, onCancel) => {
            onCancel(sceneCancels[sceneIndex++]);
          }) as any
      );
      const cachedSpy = vi.spyOn(ResourceManager._loaders[AssetType.JSON], "load").mockImplementation(
        () =>
          new AssetPromise((_resolve, _reject, _setComplete, _setDetail, onCancel) => {
            onCancel(cachedCancel);
          }) as any
      );

      try {
        const firstScene = resourceManager.load<any>({ type: AssetType.Scene, url: sceneUrl });
        const secondScene = resourceManager.load<any>({ type: AssetType.Scene, url: sceneUrl });
        const cached = resourceManager.load<any>({ type: AssetType.JSON, url: cachedUrl });

        resourceManager.cancelNotLoaded(sceneUrl);
        expect(sceneCancels[0]).toHaveBeenCalledOnce();
        expect(sceneCancels[1]).toHaveBeenCalledOnce();
        expect(cachedCancel).not.toHaveBeenCalled();
        await expect(firstScene).rejects.toBe("canceled");
        await expect(secondScene).rejects.toBe("canceled");

        resourceManager.cancelNotLoaded();
        expect(cachedCancel).toHaveBeenCalledOnce();
        await expect(cached).rejects.toBe("canceled");
      } finally {
        resourceManager.cancelNotLoaded();
        uncachedSpy.mockRestore();
        cachedSpy.mockRestore();
      }
    });

    it.each([
      [AssetType.Scene, "Assets/sub-uncached.scene"],
      [AssetType.Project, "Assets/sub-uncached.project"]
    ])("rejects sub-asset queries for %s without invoking the loader", async (type, url) => {
      const loaderSpy = vi.spyOn(ResourceManager._loaders[type], "load");
      try {
        await expect(engine.resourceManager.load(`${url}?q=rootEntities[0]`)).rejects.toThrow(
          `Sub-asset query is not supported for uncached asset type: ${type}`
        );
        expect(loaderSpy).not.toHaveBeenCalled();
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it("starts a fresh cached load on synchronous retry after cancelNotLoaded and inside onCancel", async () => {
      const resourceManager = new ResourceManager(engine);
      const url = "Assets/sync-retry-cached.json";
      const asset = { instanceId: 987654341 };
      const retryCancel = vi.fn();
      let retryFromOnCancel: AssetPromise<any>;
      let finishRetry: (value: any) => void;
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.JSON], "load")
        .mockReturnValueOnce(new AssetPromise(() => {}))
        .mockReturnValueOnce(
          new AssetPromise((_resolve, _reject, _complete, _detail, onCancel) => {
            onCancel(() => (retryFromOnCancel = resourceManager.load(url)));
          })
        )
        .mockReturnValueOnce(
          new AssetPromise((resolve, _reject, _complete, _detail, onCancel) => {
            finishRetry = resolve;
            onCancel(retryCancel);
          })
        );

      try {
        const first = resourceManager.load(url);
        resourceManager.cancelNotLoaded(url);
        const second = resourceManager.load(url);
        await expect(first).rejects.toBe("canceled");
        expect(loaderSpy).toHaveBeenCalledTimes(2);

        resourceManager.cancelNotLoaded();
        await expect(second).rejects.toBe("canceled");
        expect(loaderSpy).toHaveBeenCalledTimes(3);
        expect(retryCancel).not.toHaveBeenCalled();
        finishRetry(asset);
        await expect(retryFromOnCancel).resolves.toBe(asset);
        expect(resourceManager.getFromCache(url)).toBe(asset);
      } finally {
        resourceManager.cancelNotLoaded();
        loaderSpy.mockRestore();
      }
    });

    it("resolves a relative baseUrl once at the request boundary", async () => {
      const resourceManager = engine.resourceManager;
      const requestSpy = vi
        .spyOn(resourceManager, "_requestByRemoteUrl")
        .mockReturnValue(AssetPromise.resolve("content") as any);
      resourceManager.baseUrl = "assets/";

      try {
        const asset = await resourceManager.load({ type: AssetType.Text, url: "text/file.txt" });

        expect(requestSpy).toHaveBeenCalledWith("assets/text/file.txt", expect.objectContaining({ type: "text" }));
        asset.destroy();
      } finally {
        resourceManager.baseUrl = null;
        requestSpy.mockRestore();
      }
    });

    it("not found", async () => {
      try {
        await engine.resourceManager.load("/model.glb");
      } catch (e) {
        expect(e).to.be.an.instanceOf(Error);
      }
    });
  });

  describe("virtualPath loading", () => {
    it("infers loader type from virtualPathResourceMap when type is omitted", () => {
      const resourceManager = engine.resourceManager;
      resourceManager.registerVirtualResources([
        { virtualPath: "Assets/extensionless", path: "https://cdn.ali.com/a.json", type: AssetType.Texture }
      ]);
      // @ts-ignore -- inspect the internal loader registry to verify VFS-driven type selection
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      resourceManager.load({ url: "Assets/extensionless" });

      expect(loaderSpy).toHaveBeenCalled();
      expect(loaderSpy.mock.calls[0][0].type).equal(AssetType.Texture);
      loaderSpy.mockRestore();
    });

    it("detects precompiled shader content behind an opaque physical path", async () => {
      const resourceManager = engine.resourceManager;
      const physicalPath = "https://cdn.ali.com/assets/8fca12?version=1";
      resourceManager.registerVirtualResources([
        {
          virtualPath: "Shaders/custom.shader",
          path: physicalPath,
          type: AssetType.Shader
        }
      ]);
      // @ts-ignore
      const requestSpy = vi
        .spyOn(resourceManager, "_requestByRemoteUrl")
        .mockReturnValue(
          AssetPromise.resolve(
            JSON.stringify({ name: "custom", platformTarget: ShaderLanguage.GLSLES300, subShaders: [] })
          ) as any
        );
      // @ts-ignore
      const createSpy = vi.spyOn(Shader, "_createFromPrecompiled").mockReturnValue({ name: "custom" } as Shader);
      try {
        await resourceManager.load("Shaders/custom.shader");

        expect(requestSpy).toHaveBeenCalledWith(physicalPath, expect.objectContaining({ type: "text" }));
        expect(createSpy).toHaveBeenCalled();
      } finally {
        requestSpy.mockRestore();
        createSpy.mockRestore();
      }
    });

    it("keeps ordinary shader source on the source parser path", async () => {
      const resourceManager = engine.resourceManager;
      const physicalPath = "https://cdn.ali.com/assets/source-8fca12";
      const source = 'Shader "Custom/Source" {}';
      resourceManager.registerVirtualResources([
        {
          virtualPath: "Shaders/source.shader",
          path: physicalPath,
          type: AssetType.Shader
        }
      ]);
      // @ts-ignore
      const requestSpy = vi.spyOn(resourceManager, "_requestByRemoteUrl").mockReturnValue(AssetPromise.resolve(source));
      // @ts-ignore - internal loader entry under test.
      const createSpy = vi.spyOn(Shader, "_createFromSource").mockReturnValue({ name: "source" } as Shader);

      try {
        await resourceManager.load("Shaders/source.shader");

        expect(requestSpy).toHaveBeenCalledWith(physicalPath, expect.objectContaining({ type: "text" }));
        expect(createSpy).toHaveBeenCalledWith(source, undefined, "Shaders/source.shader");
      } finally {
        requestSpy.mockRestore();
        createSpy.mockRestore();
      }
    });

    it("preserves the virtual resource identity for loaders", () => {
      const resourceManager = engine.resourceManager;
      const virtualPath = "Assets/precompiled-shader";
      const physicalPath = "/Assets/precompiled-shader.shaderc";
      resourceManager.registerVirtualResources([{ virtualPath, path: physicalPath, type: AssetType.Shader }]);
      // @ts-ignore -- inspect the internal loader input to verify that virtual resource identity is preserved
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Shader], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      try {
        resourceManager.load({ url: virtualPath }).catch(() => {});

        expect(loaderSpy).toHaveBeenCalled();
        const [loadItem] = loaderSpy.mock.calls[0];
        expect(loadItem.url).equal(virtualPath);
        expect(loadItem).not.toHaveProperty("resolvedUrl");
      } finally {
        resourceManager.cancelNotLoaded(virtualPath);
        loaderSpy.mockRestore();
      }
    });

    it("cancels a pending virtual resource by its logical path", () => {
      const resourceManager = engine.resourceManager;
      const virtualPath = "Prefab/Pending/Character.prefab";
      const physicalPath = "blob:https://local.alipay.net/pending-character";
      const onCancelSpy = vi.fn();
      const pendingPromise = new AssetPromise((_resolve, _reject, _setComplete, _setDetail, onCancel) => {
        onCancel(onCancelSpy);
      });
      resourceManager.registerVirtualResources([{ virtualPath, path: physicalPath, type: AssetType.Prefab }]);
      // @ts-ignore -- replace the internal loader to keep the request pending
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Prefab], "load")
        .mockReturnValue(pendingPromise as any);

      try {
        resourceManager.load(virtualPath).catch(() => {});
        resourceManager.cancelNotLoaded(virtualPath);

        expect(onCancelSpy).toHaveBeenCalledOnce();
      } finally {
        resourceManager.cancelNotLoaded(physicalPath);
        loaderSpy.mockRestore();
      }
    });

    it("cancels a pending relative resource with baseUrl", () => {
      const resourceManager = engine.resourceManager;
      const relativePath = "Prefab/Pending/Relative.prefab";
      const onCancelSpy = vi.fn();
      const pendingPromise = new AssetPromise((_resolve, _reject, _setComplete, _setDetail, onCancel) => {
        onCancel(onCancelSpy);
      });
      resourceManager.baseUrl = "https://base.example.com/project/";
      // @ts-ignore -- replace the internal loader to keep the request pending
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Prefab], "load")
        .mockReturnValue(pendingPromise as any);

      try {
        resourceManager.load(relativePath).catch(() => {});
        resourceManager.cancelNotLoaded(relativePath);

        expect(onCancelSpy).toHaveBeenCalledOnce();
      } finally {
        resourceManager.cancelNotLoaded(relativePath);
        resourceManager.baseUrl = null;
        loaderSpy.mockRestore();
      }
    });

    it("cancels a pending virtual sub-asset by its logical path", async () => {
      const resourceManager = engine.resourceManager;
      const virtualPath = "Assets/Pending/model.glb";
      const subAssetPath = `${virtualPath}?q=materials[0]`;
      resourceManager.registerVirtualResources([
        { virtualPath, path: "blob:https://local.alipay.net/pending-model", type: AssetType.GLTF }
      ]);
      // @ts-ignore -- replace the internal loader to keep the main asset pending
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      try {
        const subAssetPromise = resourceManager.load(subAssetPath);
        resourceManager.cancelNotLoaded(subAssetPath);

        await expect(subAssetPromise).rejects.toBe("canceled");
      } finally {
        resourceManager.cancelNotLoaded(virtualPath);
        loaderSpy.mockRestore();
      }
    });

    it("transfers a sub-asset once, only when an active query receives it", async () => {
      const manager = new ResourceManager(engine);
      const url = "shared.glb";
      const query = url + "?q=textures[0]";
      const texture = new Texture2D(engine, 1, 1);
      const delivered = vi.fn();
      const loader = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(new AssetPromise(() => {}));
      onTestFinished(() => {
        manager.cancelNotLoaded();
        loader.mockRestore();
        texture.destroy();
      });

      const canceled = manager.load(query);
      canceled.cancel();
      await expect(canceled).rejects.toBe("canceled");
      manager._onSubAssetSuccess(url, "textures[0]", texture, delivered);
      expect(delivered).not.toHaveBeenCalled();

      const first = manager.load(query);
      expect(delivered).toHaveBeenCalledTimes(1);
      await expect(first).resolves.toBe(texture);
      await expect(manager.load(query)).resolves.toBe(texture);
      expect(delivered).toHaveBeenCalledTimes(1);

      const next = manager.load(url + "?q=textures[1]");
      manager._onSubAssetSuccess(url, "textures[1]", texture, delivered);
      expect(delivered).toHaveBeenCalledTimes(2);
      await expect(next).resolves.toBe(texture);
      await expect(manager.load(url + "?q=textures[1]")).resolves.toBe(texture);
      expect(delivered).toHaveBeenCalledTimes(2);
    });

    it("routes eager sub-asset results through a virtual resource path", async () => {
      const resourceManager = engine.resourceManager;
      const virtualPath = "Assets/Eager/model.glb";
      const physicalPath = "bundles/eager-model.glb";
      const material = { name: "material" };
      resourceManager.baseUrl = "https://base.example.com/project/";
      resourceManager.registerVirtualResources([{ virtualPath, path: physicalPath, type: AssetType.GLTF }]);
      // @ts-ignore -- replace the internal loader to keep the main asset pending
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      try {
        const subAssetPromise = resourceManager.load(`${virtualPath}?q=materials[0]`);
        // @ts-ignore -- exercise the loader-to-resource-manager sub-asset contract
        resourceManager._onSubAssetSuccess(physicalPath, "materials[0]", material);

        await expect(subAssetPromise).resolves.toBe(material);
      } finally {
        resourceManager.cancelNotLoaded(virtualPath);
        resourceManager.baseUrl = null;
        loaderSpy.mockRestore();
      }
    });

    it("routes eager sub-asset results through baseUrl", async () => {
      const resourceManager = engine.resourceManager;
      const relativePath = "Assets/Eager/relative.glb";
      const material = { name: "material" };
      resourceManager.baseUrl = "https://base.example.com/project/";
      // @ts-ignore -- replace the internal loader to keep the main asset pending
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      try {
        const subAssetPromise = resourceManager.load(`${relativePath}?q=materials[0]`);
        // @ts-ignore -- exercise the loader-to-resource-manager sub-asset contract
        resourceManager._onSubAssetSuccess(
          "https://base.example.com/project/Assets/Eager/relative.glb",
          "materials[0]",
          material
        );

        await expect(subAssetPromise).resolves.toBe(material);
      } finally {
        resourceManager.cancelNotLoaded(relativePath);
        resourceManager.baseUrl = null;
        loaderSpy.mockRestore();
      }
    });

    it("keeps a base-relative shader path as loader-owned source metadata", async () => {
      const resourceManager = engine.resourceManager;
      const previousBaseUrl = resourceManager.baseUrl;
      resourceManager.baseUrl = "https://cdn.ali.com/project/";
      const source = 'Shader "Custom/BaseRelativeSource" {}';
      // @ts-ignore
      const requestSpy = vi.spyOn(resourceManager, "_requestByRemoteUrl").mockReturnValue(AssetPromise.resolve(source));
      // @ts-ignore - internal loader entry under test.
      const createSpy = vi.spyOn(Shader, "_createFromSource").mockReturnValue({ name: "source" } as Shader);

      try {
        await resourceManager.load({ url: "Shaders/base-relative-source.shader", type: AssetType.Shader });

        expect(requestSpy).toHaveBeenCalledWith(
          "https://cdn.ali.com/project/Shaders/base-relative-source.shader",
          expect.objectContaining({ type: "text" })
        );
        expect(createSpy).toHaveBeenCalledWith(source, undefined, "Shaders/base-relative-source.shader");
      } finally {
        resourceManager.baseUrl = previousBaseUrl;
        requestSpy.mockRestore();
        createSpy.mockRestore();
      }
    });
    it("fills params from virtualPathResourceMap when params is omitted", () => {
      const resourceManager = engine.resourceManager;
      resourceManager.registerVirtualResources([
        {
          virtualPath: "Assets/withParams",
          path: "https://cdn.ali.com/p.json",
          type: AssetType.Texture,
          params: { mipmap: false }
        } as any
      ]);
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      resourceManager.load({ url: "Assets/withParams" });

      expect(loaderSpy).toHaveBeenCalled();
      expect(loaderSpy.mock.calls[0][0].params).deep.equal({ mipmap: false });
      loaderSpy.mockRestore();
    });

    it("prefers explicit params over the virtualPath map params", () => {
      const resourceManager = engine.resourceManager;
      resourceManager.registerVirtualResources([
        {
          virtualPath: "Assets/overrideParams",
          path: "https://cdn.ali.com/o.json",
          type: AssetType.Texture,
          params: { mipmap: false }
        } as any
      ]);
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      // Explicit params overrides the map params (overwrite, not merge), mirroring type precedence
      resourceManager.load({ url: "Assets/overrideParams", params: { mipmap: true } });

      expect(loaderSpy).toHaveBeenCalled();
      expect(loaderSpy.mock.calls[0][0].params).deep.equal({ mipmap: true });
      loaderSpy.mockRestore();
    });

    it("shares the main asset across sub-asset queries", () => {
      const resourceManager = engine.resourceManager;
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      resourceManager.load("https://cdn.ali.com/shared.glb?q=materials[0]");
      resourceManager.load("https://cdn.ali.com/shared.glb?q=materials[1]");

      expect(loaderSpy).toHaveBeenCalledTimes(1);
      loaderSpy.mockRestore();
    });

    it("resolves a sub-asset from the completed main asset when no eager callback arrives", async () => {
      const resourceManager = engine.resourceManager;
      const material = { name: "material" };
      const mainAsset = { instanceId: 987654321, materials: [material] };
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(AssetPromise.resolve(mainAsset) as any);

      try {
        const loaded = await resourceManager.load("https://cdn.ali.com/sub-asset-fallback.glb?q=materials[0]");
        expect(loaded).equal(material);
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it("rejects a missing sub-asset path from the completed main asset", async () => {
      const resourceManager = engine.resourceManager;
      const mainAsset = { instanceId: 987654322, materials: [] };
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValue(AssetPromise.resolve(mainAsset) as any);

      try {
        await expect(
          resourceManager.load("https://cdn.ali.com/missing-sub-asset.glb?q=materials[0]")
        ).rejects.toThrow();
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it("retries a sub-asset after its main asset initially fails", async () => {
      const resourceManager = engine.resourceManager;
      const material = { name: "material" };
      const mainAsset = { instanceId: 987654323, materials: [material] };
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.GLTF], "load")
        .mockReturnValueOnce(new AssetPromise((_resolve, reject) => reject(new Error())) as any)
        .mockReturnValueOnce(AssetPromise.resolve(mainAsset) as any);
      const url = "https://cdn.ali.com/retry-sub-asset.glb?q=materials[0]";

      try {
        await expect(resourceManager.load(url)).rejects.toThrow();
        expect(await resourceManager.load(url)).equal(material);
        expect(loaderSpy).toHaveBeenCalledTimes(2);
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it("prefers the virtualPath map type over an explicit type", () => {
      const resourceManager = engine.resourceManager;
      resourceManager.registerVirtualResources([
        { virtualPath: "Assets/explicit", path: "https://cdn.ali.com/x.json", type: AssetType.Texture }
      ]);
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      // A registered virtualPath is the single source of truth for its type;
      // an explicit type cannot override the type the editor recorded for it.
      resourceManager.load({ url: "Assets/explicit", type: AssetType.GLTF });

      expect(loaderSpy).toHaveBeenCalled();
      expect(loaderSpy.mock.calls[0][0].type).equal(AssetType.Texture);
      loaderSpy.mockRestore();
    });

    it("getResourceByRef resolves the type from the map without passing it explicitly", () => {
      const resourceManager = engine.resourceManager;
      resourceManager.registerVirtualResources([
        { virtualPath: "Assets/byRef", path: "https://cdn.ali.com/r.json", type: AssetType.Texture }
      ]);
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      // @ts-ignore — getResourceByRef no longer forwards a type; the map must drive loader selection
      resourceManager.getResourceByRef({ url: "Assets/byRef" });

      expect(loaderSpy).toHaveBeenCalled();
      expect(loaderSpy.mock.calls[0][0].type).equal(AssetType.Texture);
      loaderSpy.mockRestore();
    });

    it("resolves virtualPath via map even when baseUrl is set", () => {
      const resourceManager = engine.resourceManager;
      const virtualPath = "Assets/withBaseUrl";
      const physicalPath = "https://cdn.ali.com/real.json";
      resourceManager.registerVirtualResources([{ virtualPath, path: physicalPath, type: AssetType.Texture }]);
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.Texture], "load")
        .mockReturnValue(new AssetPromise(() => {}));
      resourceManager.baseUrl = "https://base.com/app/";

      try {
        resourceManager.load({ url: virtualPath });
        expect(loaderSpy).toHaveBeenCalled();
        expect(loaderSpy.mock.calls[0][0]).toMatchObject({
          type: AssetType.Texture,
          url: virtualPath
        });
        expect(loaderSpy.mock.calls[0][0]).not.toHaveProperty("resolvedUrl");
      } finally {
        resourceManager.baseUrl = null;
        loaderSpy.mockRestore();
      }
    });

    it("merges urls into a single url before parsing", () => {
      const resourceManager = engine.resourceManager;
      // @ts-ignore
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.KTXCube], "load")
        .mockReturnValue(new AssetPromise(() => {}));

      resourceManager.load({
        type: AssetType.KTXCube,
        urls: ["px.ktx", "nx.ktx", "py.ktx", "ny.ktx", "pz.ktx", "nz.ktx"]
      });

      expect(loaderSpy).toHaveBeenCalled();
      loaderSpy.mockRestore();
    });

    it("hides loading resources from findResourcesByType() and retains their sub-resources across gc()", () => {
      const resourceManager = engine.resourceManager;
      const mat = new PBRMaterial(engine);
      const tex = new Texture2D(engine, 4, 4);
      mat.baseTexture = tex;
      mat._isLoading = true;

      expect(resourceManager.findResourcesByType(PBRMaterial)).not.toContain(mat);

      // Concurrent gc() must keep both the loading resource and its downstream texture alive with clean refCount
      resourceManager.gc();
      expect(mat.destroyed).toBe(false);
      expect(tex.destroyed).toBe(false);
      expect(mat.refCount).toBe(0);
      expect(tex.refCount).toBe(0);

      // Clearing _isLoading makes the resource discoverable and eligible for gc() when unreferenced
      mat._isLoading = false;
      expect(resourceManager.findResourcesByType(PBRMaterial)).toContain(mat);

      resourceManager.gc();
      expect(mat.destroyed).toBe(true);
      expect(tex.destroyed).toBe(true);
    });

    it("unregisters virtual resources, skips missing paths, and allows re-registration", async () => {
      const resourceManager = engine.resourceManager;
      const virtualPathA = "Assets/Unregister/a.txt";
      const virtualPathB = "Assets/Unregister/b.txt";
      const pathA1 = "blob:https://local.alipay.net/unregister-a1";
      const pathA2 = "blob:https://local.alipay.net/unregister-a2";
      const pathB = "blob:https://local.alipay.net/unregister-b";

      resourceManager.registerVirtualResources([
        { virtualPath: virtualPathA, path: pathA1, type: AssetType.Text },
        { virtualPath: virtualPathB, path: pathB, type: AssetType.Text }
      ]);
      expect(resourceManager._getRemoteUrl(virtualPathA)).equal(pathA1);
      expect(resourceManager._getRemoteUrl(virtualPathB)).equal(pathB);

      // Unregister existing and missing virtual paths cleanly
      resourceManager.unregisterVirtualResources([virtualPathA, virtualPathB, "Assets/Unregister/missing.txt"]);
      expect(resourceManager._getRemoteUrl(virtualPathA)).equal(virtualPathA);
      expect(resourceManager._getRemoteUrl(virtualPathB)).equal(virtualPathB);
      await expect(resourceManager.getResourceByRef({ url: virtualPathA })).resolves.toBeNull();
      await expect(resourceManager.getResourceByRef({ url: virtualPathB })).resolves.toBeNull();

      // Re-registering after unregistration resolves and loads the new backing URL cleanly
      const requestSpy = vi
        .spyOn(resourceManager, "_requestByRemoteUrl")
        .mockReturnValue(AssetPromise.resolve("re-registered") as any);
      let loaded: any;
      try {
        resourceManager.registerVirtualResources([{ virtualPath: virtualPathA, path: pathA2, type: AssetType.Text }]);
        loaded = await resourceManager.getResourceByRef({ url: virtualPathA });
        expect(loaded?.text).toBe("re-registered");
        expect(requestSpy).toHaveBeenCalledWith(pathA2, expect.anything());
        // Unregistering only removes the mapping and never destroys loaded asset instances
        resourceManager.unregisterVirtualResources([virtualPathA]);
        expect(loaded.destroyed).toBe(false);
        expect(resourceManager._getRemoteUrl(virtualPathA)).equal(virtualPathA);
      } finally {
        loaded?.destroy();
        requestSpy.mockRestore();
        resourceManager.unregisterVirtualResources([virtualPathA]);
      }
    });

    it("ignores unregisterVirtualResources cleanly after engine destruction", async () => {
      const tempEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
      const resourceManager = tempEngine.resourceManager;
      resourceManager.registerVirtualResources([
        {
          virtualPath: "Assets/Temp/a.txt",
          path: "blob:https://local.alipay.net/temp-a",
          type: AssetType.Text
        }
      ]);
      tempEngine.destroy();
      expect(() => resourceManager.unregisterVirtualResources(["Assets/Temp/a.txt"])).not.toThrow();
    });
  });
});
