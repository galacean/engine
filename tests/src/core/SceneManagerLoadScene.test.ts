import "@galacean/engine-loader";
import { AssetPromise, AssetType, BackgroundMode, Loader, Scene, Script, Texture2D } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import type { SceneFile } from "../../../packages/loader/src/schema/SceneSchema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sceneFile: SceneFile = {
  version: "2.0",
  refs: [],
  entities: [{ name: "root" }],
  components: [],
  scene: {
    name: "main",
    rootEntities: [0],
    background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] }
  }
};

describe("SceneManager.loadScene", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  });

  afterAll(() => {
    engine.destroy();
  });

  it("reloads the same URL into a fresh usable runtime scene", async () => {
    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockReturnValue(AssetPromise.resolve(sceneFile) as any);

    try {
      const first = await engine.sceneManager.loadScene("main.scene");
      const second = await engine.sceneManager.loadScene("main.scene");

      expect(first).not.toBe(second);
      expect(first.destroyed).toBe(true);
      expect(second.destroyed).toBe(false);
      expect(second.rootEntities).toHaveLength(1);
      expect(second.rootEntities[0].name).toBe("root");
      expect(engine.sceneManager.activeScene).toBe(second);
    } finally {
      request.mockRestore();
    }
  });

  it("loads overlapping same-URL requests into independent scenes", async () => {
    const resolves: ((value: SceneFile) => void)[] = [];
    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockImplementation(
        () => new AssetPromise((resolve) => resolves.push(resolve as (value: SceneFile) => void)) as any
      );

    try {
      const firstPromise = engine.sceneManager.loadScene("main.scene");
      const secondPromise = engine.sceneManager.loadScene("main.scene");

      resolves[0](sceneFile);
      const first = await firstPromise;
      resolves[1](sceneFile);
      const second = await secondPromise;

      expect(first).not.toBe(second);
      expect(first.destroyed).toBe(true);
      expect(second.destroyed).toBe(false);
      expect(second.rootEntities).toHaveLength(1);
      expect(second.rootEntities[0].name).toBe("root");
      expect(engine.sceneManager.activeScene).toBe(second);
    } finally {
      request.mockRestore();
    }
  });

  it("keeps overlapping same-URL requests independent when the second finishes first", async () => {
    const resolves: ((value: SceneFile) => void)[] = [];
    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockImplementation(
        () => new AssetPromise((resolve) => resolves.push(resolve as (value: SceneFile) => void)) as any
      );

    try {
      const firstPromise = engine.sceneManager.loadScene("main.scene");
      const secondPromise = engine.sceneManager.loadScene("main.scene");

      resolves[1](sceneFile);
      const second = await secondPromise;
      resolves[0](sceneFile);
      const first = await firstPromise;

      expect(first).not.toBe(second);
      expect(second.destroyed).toBe(true);
      expect(first.destroyed).toBe(false);
      expect(first.rootEntities).toHaveLength(1);
      expect(first.rootEntities[0].name).toBe("root");
      expect(engine.sceneManager.activeScene).toBe(first);
    } finally {
      request.mockRestore();
    }
  });

  it("destroys every active scene while activating the fresh scene", async () => {
    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockReturnValue(AssetPromise.resolve(sceneFile) as any);

    try {
      const sceneManager = engine.sceneManager;
      const extraScenes = [new Scene(engine, "extra-1"), new Scene(engine, "extra-2")];
      extraScenes.forEach((scene) => sceneManager.addScene(scene));
      const oldScenes = [...sceneManager.scenes];

      const scene = await sceneManager.loadScene("main.scene");

      oldScenes.forEach((oldScene) => expect(oldScene.destroyed).toBe(true));
      expect(scene.destroyed).toBe(false);
      expect(sceneManager.scenes).toEqual([scene]);
    } finally {
      request.mockRestore();
    }
  });

  it("does not leak an orphan Scene when an overlapping load is canceled", async () => {
    const resolves: ((value: SceneFile) => void)[] = [];
    const cancels = [vi.fn(), vi.fn()];
    let callIndex = 0;
    const request = vi.spyOn(engine.resourceManager as any, "_request").mockImplementation(
      () =>
        new AssetPromise((resolve, _reject, _setComplete, _setDetail, onCancel) => {
          resolves.push(resolve as (value: SceneFile) => void);
          onCancel(cancels[callIndex++]);
        }) as any
    );

    try {
      const firstPromise = engine.sceneManager.loadScene("main.scene");
      const secondPromise = engine.sceneManager.loadScene("main.scene");

      secondPromise.cancel();
      expect(cancels[0]).not.toHaveBeenCalled();
      expect(cancels[1]).toHaveBeenCalledOnce();
      await expect(secondPromise).rejects.toBe("canceled");

      // Even if a late response resolves after cancellation, no orphan scene should be created.
      resolves[1](sceneFile);
      resolves[0](sceneFile);
      const first = await firstPromise;
      engine.resourceManager.gc();

      expect(first.destroyed).toBe(false);
      expect(engine.sceneManager._allCreatedScenes).toEqual([first]);
    } finally {
      request.mockRestore();
    }
  });

  it("destroys a partially created Scene if canceled while applying scene dependencies", async () => {
    const sceneWithTexture: SceneFile = {
      ...sceneFile,
      refs: [{ url: "bg.png" }],
      scene: {
        ...sceneFile.scene,
        background: { mode: BackgroundMode.Texture, texture: 0 }
      }
    };
    const depResolves: ((value: any) => void)[] = [];
    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockReturnValue(AssetPromise.resolve(sceneWithTexture) as any);
    const getByRef = vi
      .spyOn(engine.resourceManager, "getResourceByRef")
      .mockImplementation(() => new AssetPromise((resolve) => depResolves.push(resolve)) as any);

    try {
      const beforeCount = engine.sceneManager._allCreatedScenes.length;
      const pending = engine.sceneManager.loadScene("bg.scene");

      // Wait until SceneLoader creates the Scene, finishes parsing, and enters applySceneData.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(engine.sceneManager._allCreatedScenes.length).toBe(beforeCount + 1);
      expect(depResolves.length).toBeGreaterThanOrEqual(2);
      const stagedScene = engine.sceneManager._allCreatedScenes[beforeCount];
      const setTexture = vi.spyOn(stagedScene.background, "texture", "set");

      pending.cancel();
      await expect(pending).rejects.toBe("canceled");
      setTexture.mockClear();

      const texture = new Texture2D(engine, 1, 1);
      depResolves.forEach((resolve) => resolve(texture));
      await new Promise((resolve) => setTimeout(resolve, 0));
      engine.resourceManager.gc();

      expect(stagedScene.destroyed).toBe(true);
      expect(setTexture).not.toHaveBeenCalled();
      expect(engine.sceneManager._allCreatedScenes.length).toBe(beforeCount);
    } finally {
      request.mockRestore();
      getByRef.mockRestore();
    }
  });

  it("destroys replaced startup scenes on concurrent and sequential Project loads", async () => {
    const projectFile = {
      files: [
        {
          virtualPath: "virtual/project-main.scene",
          path: "https://cdn.test/project-main.scene",
          type: AssetType.Scene
        }
      ],
      scene: "virtual/project-main.scene"
    };
    const pendingRequests: { url: string; resolve: (value: any) => void }[] = [];
    const request = vi.spyOn(engine.resourceManager as any, "_request").mockImplementation(
      (url: string) =>
        new AssetPromise((resolve) => {
          pendingRequests.push({ url, resolve });
        }) as any
    );

    try {
      const p1 = engine.resourceManager.load({ type: AssetType.Project, url: "app.project" });
      const p2 = engine.resourceManager.load({ type: AssetType.Project, url: "app.project" });

      pendingRequests[0].resolve(projectFile);
      pendingRequests[1].resolve(projectFile);
      await Promise.resolve();
      await Promise.resolve();

      pendingRequests[2].resolve(sceneFile);
      await p1;
      pendingRequests[3].resolve(sceneFile);
      await p2;
      engine.resourceManager.gc();

      expect(engine.sceneManager.scenes).toHaveLength(1);
      expect(engine.sceneManager._allCreatedScenes).toEqual([engine.sceneManager.activeScene]);

      // Sequential reload should also leave only the latest startup scene alive.
      const p3 = engine.resourceManager.load({ type: AssetType.Project, url: "app.project" });
      pendingRequests[4].resolve(projectFile);
      await Promise.resolve();
      await Promise.resolve();
      pendingRequests[5].resolve(sceneFile);
      await p3;
      engine.resourceManager.gc();

      expect(engine.sceneManager.scenes).toHaveLength(1);
      expect(engine.sceneManager._allCreatedScenes).toEqual([engine.sceneManager.activeScene]);
    } finally {
      engine.resourceManager.unregisterVirtualResources(["virtual/project-main.scene"]);
      request.mockRestore();
    }
  });

  it("preserves getAssetPath for loaded scenes without caching them by URL", async () => {
    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockReturnValue(AssetPromise.resolve(sceneFile) as any);

    try {
      const first = await engine.sceneManager.loadScene("tracked.scene", false);
      const second = await engine.sceneManager.loadScene("tracked.scene", false);

      expect(engine.resourceManager.getFromCache("tracked.scene")).toBeNull();
      expect(engine.resourceManager.getAssetPath(first.instanceId)).toBe("tracked.scene");
      expect(engine.resourceManager.getAssetPath(second.instanceId)).toBe("tracked.scene");

      first.destroy();
      expect(engine.resourceManager.getAssetPath(first.instanceId)).toBeUndefined();
      expect(engine.resourceManager.getAssetPath(second.instanceId)).toBe("tracked.scene");

      second.destroy();
      expect(engine.resourceManager.getAssetPath(second.instanceId)).toBeUndefined();
    } finally {
      request.mockRestore();
    }
  });

  it("destroys all old scenes and activates the fresh scene when Script.onDestroy calls gc()", async () => {
    class GcOnDestroy extends Script {
      override onDestroy(): void {
        this.engine.resourceManager.gc();
      }
    }

    const request = vi
      .spyOn(engine.resourceManager as any, "_request")
      .mockReturnValue(AssetPromise.resolve(sceneFile) as any);

    try {
      const sceneManager = engine.sceneManager;
      const old1 = new Scene(engine, "old-1");
      old1.createRootEntity("e1").addComponent(GcOnDestroy);
      const old2 = new Scene(engine, "old-2");
      sceneManager.addScene(old1);
      sceneManager.addScene(old2);

      const fresh = await sceneManager.loadScene("gc-reentrant.scene");

      expect(old1.destroyed).toBe(true);
      expect(old2.destroyed).toBe(true);
      expect(fresh.destroyed).toBe(false);
      expect(sceneManager.scenes).toEqual([fresh]);
    } finally {
      request.mockRestore();
    }
  });

  it("finishes loadScene when the old scene cancels the request during destruction", async () => {
    const { sceneManager, resourceManager } = engine;
    let pending: AssetPromise<Scene>;
    const onDestroy = vi.fn(() => {
      pending.cancel();
      resourceManager.cancelNotLoaded();
    });
    class CancelOnDestroy extends Script {
      override onDestroy(): void {
        onDestroy();
      }
    }
    sceneManager.scenes[0].createRootEntity("cancel on destruction").addComponent(CancelOnDestroy);
    const request = vi.spyOn(resourceManager, "_request").mockReturnValue(AssetPromise.resolve(sceneFile));
    try {
      pending = sceneManager.loadScene("reentrant.scene");
      const scene = await pending;
      expect(onDestroy).toHaveBeenCalledOnce();
      expect(sceneManager.scenes).toEqual([scene]);
      expect(scene.destroyed).toBe(false);
    } finally {
      request.mockRestore();
    }
  });

  it("rejects a Project load when the old scene's onDisable throws", async () => {
    const localEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const { sceneManager, resourceManager } = localEngine;
    const previous = sceneManager.scenes[0];
    const error = new Error("old scene could not be disabled");
    const onDisable = vi.fn().mockImplementationOnce(() => {
      throw error;
    });
    class ThrowOnDisable extends Script {
      override onDisable(): void {
        onDisable();
      }
    }
    const root = previous.createRootEntity();
    root.addComponent(ThrowOnDisable);
    const request = vi
      .spyOn(resourceManager, "_request")
      .mockImplementation(
        (url) => AssetPromise.resolve(url === "throw.scene" ? sceneFile : { files: [], scene: "throw.scene" }) as any
      );
    try {
      const pending = resourceManager.load("throw.project");
      await expect(pending).rejects.toBe(error);
      expect(onDisable).toHaveBeenCalledOnce();
      expect(sceneManager.scenes).toEqual([]);
      expect(sceneManager._allCreatedScenes.map((scene) => scene.instanceId)).toEqual([previous.instanceId]);
    } finally {
      request.mockRestore();
      // Finish the teardown interrupted by the fixture’s throwing callback.
      if (previous.destroyed && sceneManager._allCreatedScenes.includes(previous)) {
        root["_activeChangedComponents"] = null;
        previous["_onDestroy"]();
      }
      localEngine.destroy();
    }
  });

  it("rejects a Project load and releases tracking when the new scene's onEnable throws", async () => {
    const localEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const { sceneManager, resourceManager } = localEngine;
    const error = new Error("new scene onEnable failed");
    class ThrowOnEnable extends Script {
      override onEnable(): void {
        throw error;
      }
    }
    Loader.registerClass("TestThrowOnEnable", ThrowOnEnable);
    const throwingScene: SceneFile = {
      ...sceneFile,
      entities: [{ name: "root", components: [0] }],
      components: [{ type: "TestThrowOnEnable" }]
    };
    const request = vi
      .spyOn(resourceManager, "_request")
      .mockImplementation(
        (url) =>
          AssetPromise.resolve(
            url === "enable-throw.scene" ? throwingScene : { files: [], scene: "enable-throw.scene" }
          ) as any
      );
    try {
      const pending = resourceManager.load("enable-throw.project");
      await expect(pending).rejects.toBe(error);
      expect((resourceManager as any)._loadingPromises.size).toBe(0);
    } finally {
      request.mockRestore();
      // Finish teardown for the entity whose onEnable threw mid-activation.
      sceneManager._allCreatedScenes.forEach((scene) => {
        scene.rootEntities.forEach((entity) => {
          entity["_activeChangedComponents"] = null;
        });
      });
      localEngine.destroy();
    }
  });

  it("does not activate the new scene when the old scene cancels Project load in onDestroy", async () => {
    const localEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const { sceneManager, resourceManager } = localEngine;
    const projectUrl = "cancel-on-destroy.project";
    const onDestroy = vi.fn(() => {
      resourceManager.cancelNotLoaded(projectUrl);
    });
    class CancelProjectOnDestroy extends Script {
      override onDestroy(): void {
        onDestroy();
      }
    }
    sceneManager.scenes[0].createRootEntity().addComponent(CancelProjectOnDestroy);
    const request = vi
      .spyOn(resourceManager, "_request")
      .mockImplementation(
        (url) =>
          AssetPromise.resolve(
            url === "cancel-on-destroy.scene" ? sceneFile : { files: [], scene: "cancel-on-destroy.scene" }
          ) as any
      );
    try {
      const pending = resourceManager.load(projectUrl);
      await expect(pending).rejects.toBe("canceled");
      expect(onDestroy).toHaveBeenCalledOnce();
      expect(sceneManager.scenes).toEqual([]);
      expect(sceneManager._allCreatedScenes).toEqual([]);
    } finally {
      request.mockRestore();
      localEngine.destroy();
    }
  });

  it("loads a referenced child .scene once without leaking a preloaded Scene", async () => {
    const localEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const { sceneManager, resourceManager } = localEngine;
    class PortalScript extends Script {
      destination: Scene | null = null;
    }
    Loader.registerClass("TestPortalScript", PortalScript);
    resourceManager.registerVirtualResources([
      { virtualPath: "destination.scene", path: "destination.scene", type: AssetType.Scene }
    ]);
    const portalScene: SceneFile = {
      ...sceneFile,
      refs: [{ url: "destination.scene" }],
      entities: [{ name: "portal", components: [0] }],
      components: [{ type: "TestPortalScript", props: { destination: { $ref: 0 } } }]
    };
    const request = vi
      .spyOn(resourceManager, "_request")
      .mockImplementation((url) => AssetPromise.resolve(url === "portal.scene" ? portalScene : sceneFile) as any);
    try {
      const loaded = await sceneManager.loadScene("portal.scene");
      const portal = loaded.rootEntities[0].getComponent(PortalScript)!;
      expect(portal.destination).toBeInstanceOf(Scene);
      expect(portal.destination!.destroyed).toBe(false);
      expect(request.mock.calls.filter(([url]) => url === "destination.scene")).toHaveLength(1);
      expect(sceneManager._allCreatedScenes).toEqual([loaded, portal.destination]);

      portal.destination!.destroy();
      loaded.destroy();
      resourceManager.gc();
      expect(sceneManager._allCreatedScenes).toEqual([]);
    } finally {
      request.mockRestore();
      localEngine.destroy();
    }
  });
});
