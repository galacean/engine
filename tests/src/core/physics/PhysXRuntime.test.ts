import {
  BoxColliderShape,
  DynamicCollider,
  MeshColliderShape,
  ModelMesh,
  StaticCollider,
  SystemInfo
} from "@galacean/engine-core";
import { Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import {
  PhysXPhysics,
  PhysXRuntimeMode,
  type PhysXRuntimeLoader,
  type PhysXRuntimeUrls
} from "@galacean/engine-physics-physx";
import { describe, expect, it, vi } from "vitest";

const standardModuleUrl = new URL("../../../../packages/physics-physx/dist/libs/physx.release.mjs", import.meta.url)
  .href;
const standardClassicUrl = new URL("../../../../packages/physics-physx/dist/libs/physx.release.js", import.meta.url)
  .href;

describe("PhysXRuntime", () => {
  it.each([
    ["standard", PhysXRuntimeMode.WebAssembly],
    ["SIMD", PhysXRuntimeMode.WebAssemblySIMD]
  ] as const)("loads and steps %s PhysX in a module Worker", async (_, mode) => {
    const worker = new Worker(new URL("./fixtures/physxModuleWorker.ts", import.meta.url), { type: "module" });
    try {
      const result = await new Promise<{ before: boolean; after: boolean; y: number }>((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = ({ message }) => reject(new Error(message));
        worker.postMessage(mode);
      });
      expect(result).toMatchObject({ before: true, after: false });
      expect(result.y).toBeLessThan(5);
    } finally {
      worker.terminate();
    }
  });

  it("loads standard PhysX via PhysXRuntimeLoader in Auto mode without SIMD detection or script injection", async () => {
    const { default: createPhysX } = await import(/* @vite-ignore */ standardModuleUrl);
    const detectSIMDSpy = vi.spyOn(SystemInfo, "_detectSIMDSupported");
    const appendChildSpy = vi.spyOn(document.head, "appendChild");
    const loader = vi.fn<PhysXRuntimeLoader>(() => createPhysX());
    const physics = new PhysXPhysics(PhysXRuntimeMode.Auto, loader);
    let engine: WebGLEngine | undefined;
    try {
      engine = await WebGLEngine.create({
        canvas: document.createElement("canvas"),
        physics
      });
      await physics.initialize();

      expect(loader).toHaveBeenCalledTimes(1);
      expect(detectSIMDSpy).not.toHaveBeenCalled();
      const injectedScripts = appendChildSpy.mock.calls.filter(([node]) => node instanceof HTMLScriptElement);
      expect(injectedScripts).toHaveLength(0);

      const scene = engine.sceneManager.activeScene;
      const root = scene.createRootEntity("root");

      // Ground triangle mesh verifies standard WASM cooks eBVH33 instead of silent eBVH34 query failure.
      const groundMesh = new ModelMesh(engine);
      groundMesh.setPositions([
        new Vector3(-5, 0, -5),
        new Vector3(5, 0, -5),
        new Vector3(5, 0, 5),
        new Vector3(-5, 0, 5)
      ]);
      groundMesh.setIndices(new Uint16Array([0, 2, 1, 0, 3, 2]));
      groundMesh.uploadData(false);

      const groundEntity = root.createChild("ground");
      const meshShape = new MeshColliderShape();
      meshShape.mesh = groundMesh;
      groundEntity.addComponent(StaticCollider).addShape(meshShape);

      expect(scene.physics.raycast(new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0)))).toBe(true);

      const boxEntity = root.createChild("box");
      boxEntity.transform.setPosition(0, 5, 0);
      const boxShape = new BoxColliderShape();
      boxShape.size = new Vector3(1, 1, 1);
      boxEntity.addComponent(DynamicCollider).addShape(boxShape);

      scene.physics._update(1 / 60);
      expect(boxEntity.transform.position.y).toBeLessThan(5);
    } finally {
      engine?.destroy();
      detectSIMDSpy.mockRestore();
      appendChildSpy.mockRestore();
    }
  });

  it("retries initialize() cleanly after a custom PhysXRuntimeLoader fails", async () => {
    const { default: createPhysX } = await import(/* @vite-ignore */ standardModuleUrl);
    let attempt = 0;
    const loader: PhysXRuntimeLoader = () => {
      attempt++;
      if (attempt === 1) {
        throw new Error("sync failure");
      }
      if (attempt === 2) {
        return Promise.reject(new Error("async failure"));
      }
      return createPhysX();
    };
    const physics = new PhysXPhysics(PhysXRuntimeMode.WebAssembly, loader);
    let initialized = false;
    try {
      await expect(physics.initialize()).rejects.toThrow("sync failure");
      await expect(physics.initialize()).rejects.toThrow("async failure");
      await physics.initialize();
      initialized = true;

      const scene = physics.createPhysicsScene(physics.createPhysicsManager());
      const position = new Vector3(0, 5, 0);
      const rotation = new Quaternion();
      const body = physics.createDynamicCollider(position, rotation);
      scene.setGravity(new Vector3(0, -9.81, 0));
      scene.addCollider(body);
      scene.update(1 / 60);
      body.getWorldTransform(position, rotation);
      expect(position.y).toBeLessThan(5);

      scene.removeCollider(body);
      body.destroy();
      scene.destroy();
    } finally {
      if (initialized) {
        physics.destroy();
      }
    }
  });

  it("keeps PhysXRuntimeUrls override compatible", async () => {
    const urls: PhysXRuntimeUrls = { wasmModeUrl: standardClassicUrl };
    const physics = new PhysXPhysics(PhysXRuntimeMode.WebAssembly, urls);
    let initialized = false;
    try {
      await physics.initialize();
      initialized = true;

      const scene = physics.createPhysicsScene(physics.createPhysicsManager());
      const position = new Vector3(0, 5, 0);
      const rotation = new Quaternion();
      const body = physics.createDynamicCollider(position, rotation);
      scene.setGravity(new Vector3(0, -9.81, 0));
      scene.addCollider(body);
      scene.update(1 / 60);
      body.getWorldTransform(position, rotation);
      expect(position.y).toBeLessThan(5);

      scene.removeCollider(body);
      body.destroy();
      scene.destroy();
    } finally {
      if (initialized) {
        physics.destroy();
      }
    }
  });
});
