import "@galacean/engine-loader";
import { AssetPromise, AssetType, BackgroundMode, Scene, Script } from "@galacean/engine-core";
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

      pending.cancel();
      await expect(pending).rejects.toBe("canceled");

      depResolves.forEach((resolve) => resolve(null));
      await new Promise((resolve) => setTimeout(resolve, 0));
      engine.resourceManager.gc();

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
});
