import { AssetPromise, AssetType, ResourceManager, Shader, Texture2D } from "@galacean/engine";
import "@galacean/engine-loader";
import { WebGLEngine } from "@galacean/engine";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
    it("no repeat network query", () => {
      // @ts-ignore
      const glTFLoader = ResourceManager._loaders["GLTF"];

      const loaderSpy = vi.spyOn(glTFLoader, "load");

      engine.resourceManager.load("https://gw.alipayobjects.com/os/bmw-prod/5e3c1e4e-496e-45f8-8e05-f89f2bd5e4a4.glb");
      engine.resourceManager.load("https://gw.alipayobjects.com/os/bmw-prod/5e3c1e4e-496e-45f8-8e05-f89f2bd5e4a4.glb");
      engine.resourceManager.load(
        "https://gw.alipayobjects.com/os/bmw-prod/5e3c1e4e-496e-45f8-8e05-f89f2bd5e4a4.glb?q=materials[0]"
      );
      expect(loaderSpy).toHaveBeenCalled();
    });
  });

  describe("load asset", () => {
    it("loads concurrent uncached requests independently", async () => {
      const resourceManager = engine.resourceManager;
      const url = "Assets/concurrent-primitive.mesh";
      const resolves: ((value?: any) => void)[] = [];
      const cachePool = (resourceManager as any)._assetUrlPool;
      cachePool[url] = { instanceId: 987654329 };
      const loaderSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.PrimitiveMesh], "load")
        .mockImplementation(() => new AssetPromise((resolve) => resolves.push(resolve)) as any);

      try {
        const firstPromise = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url });
        const secondPromise = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url });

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
      const url = "Assets/cancel-primitive.mesh";
      const resolves: ((value?: any) => void)[] = [];
      const cancelSpies = [vi.fn(), vi.fn(), vi.fn()];
      let loadIndex = 0;
      const loaderSpy = vi.spyOn(ResourceManager._loaders[AssetType.PrimitiveMesh], "load").mockImplementation(
        () =>
          new AssetPromise((resolve, _reject, _setComplete, _setDetail, onCancel) => {
            resolves.push(resolve);
            onCancel(cancelSpies[loadIndex++]);
          }) as any
      );

      try {
        const firstPromise = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url });
        const secondPromise = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url });
        resolves[0]({ instanceId: 987654328 });
        await expect(firstPromise).resolves.toEqual({ instanceId: 987654328 });

        const thirdPromise = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url });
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

    it("isolates concurrent cached and uncached loaders sharing the same URL", async () => {
      const resourceManager = engine.resourceManager;
      const url = "Assets/shared-cached-uncached.json";
      let resolveUncached!: (value?: any) => void;
      let resolveCached!: (value?: any) => void;
      const uncachedSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.PrimitiveMesh], "load")
        .mockImplementation(() => new AssetPromise((resolve) => (resolveUncached = resolve)) as any);
      const cachedSpy = vi
        .spyOn(ResourceManager._loaders[AssetType.JSON], "load")
        .mockImplementation(() => new AssetPromise((resolve) => (resolveCached = resolve)) as any);

      try {
        const uncachedPromise = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url });
        const firstCachedPromise = resourceManager.load<any>({ type: AssetType.JSON, url });
        const secondCachedPromise = resourceManager.load<any>({ type: AssetType.JSON, url });

        expect(uncachedSpy).toHaveBeenCalledTimes(1);
        expect(cachedSpy).toHaveBeenCalledTimes(1);

        const uncachedResource = { instanceId: 987654330 };
        const cachedResource = { instanceId: 987654331 };
        resolveUncached(uncachedResource);
        await expect(uncachedPromise).resolves.toBe(uncachedResource);

        resolveCached(cachedResource);
        await expect(firstCachedPromise).resolves.toBe(cachedResource);
        await expect(secondCachedPromise).resolves.toBe(cachedResource);
        expect(resourceManager.getFromCache(url)).toBe(cachedResource);
      } finally {
        delete (resourceManager as any)._assetUrlPool[url];
        delete (resourceManager as any)._assetPool[987654331];
        resourceManager.cancelNotLoaded(url);
        uncachedSpy.mockRestore();
        cachedSpy.mockRestore();
      }
    });

    it("cancels both cached and uncached pending requests by URL and globally", async () => {
      const resourceManager = new ResourceManager(engine);
      const sharedUrl = "Assets/cancel-mixed-shared.json";
      const otherUrl = "Assets/cancel-mixed-other.mesh";
      const uncachedSharedCancel = vi.fn();
      const cachedSharedCancel = vi.fn();
      const uncachedOtherCancel = vi.fn();
      const uncachedSpy = vi.spyOn(ResourceManager._loaders[AssetType.PrimitiveMesh], "load").mockImplementation(
        (item) =>
          new AssetPromise((_resolve, _reject, _setComplete, _setDetail, onCancel) => {
            onCancel(item.url === sharedUrl ? uncachedSharedCancel : uncachedOtherCancel);
          }) as any
      );
      const cachedSpy = vi.spyOn(ResourceManager._loaders[AssetType.JSON], "load").mockImplementation(
        () =>
          new AssetPromise((_resolve, _reject, _setComplete, _setDetail, onCancel) => {
            onCancel(cachedSharedCancel);
          }) as any
      );

      try {
        const uncachedShared = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url: sharedUrl });
        const cachedShared = resourceManager.load<any>({ type: AssetType.JSON, url: sharedUrl });
        const uncachedOther = resourceManager.load<any>({ type: AssetType.PrimitiveMesh, url: otherUrl });

        resourceManager.cancelNotLoaded(sharedUrl);
        expect(uncachedSharedCancel).toHaveBeenCalledOnce();
        expect(cachedSharedCancel).toHaveBeenCalledOnce();
        expect(uncachedOtherCancel).not.toHaveBeenCalled();
        await expect(uncachedShared).rejects.toBe("canceled");
        await expect(cachedShared).rejects.toBe("canceled");

        resourceManager.cancelNotLoaded();
        expect(uncachedOtherCancel).toHaveBeenCalledOnce();
        await expect(uncachedOther).rejects.toBe("canceled");
      } finally {
        resourceManager.cancelNotLoaded();
        uncachedSpy.mockRestore();
        cachedSpy.mockRestore();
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
          AssetPromise.resolve(JSON.stringify({ name: "custom", platformTarget: 0, subShaders: [] })) as any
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
      const createSpy = vi.spyOn(Shader, "create").mockReturnValue({ name: "source" } as Shader);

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
  });
});
