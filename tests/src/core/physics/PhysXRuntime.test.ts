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

const standardWasmUrl = new URL("../../../../packages/physics-physx/dist/libs/physx.release.wasm", import.meta.url)
  .href;
const moduleGlueUrl = new URL("../../../../packages/physics-physx/dist/libs/physx.release.mjs", import.meta.url).href;

async function createRuntimeWithModule(compiledModule: WebAssembly.Module): Promise<any> {
  const createPhysX = (await import(/* @vite-ignore */ moduleGlueUrl)).default;
  return new Promise<any>((resolve, reject) => {
    createPhysX({
      instantiateWasm(
        imports: WebAssembly.Imports,
        receiveInstance: (instance: WebAssembly.Instance, module?: WebAssembly.Module) => void
      ) {
        WebAssembly.instantiate(compiledModule, imports).then(
          (instance) => receiveInstance(instance, compiledModule),
          reject
        );
        return {};
      }
    }).then(resolve, reject);
  });
}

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

  it("initializes standard and SIMD concurrently without global PHYSX pollution or script injection", async () => {
    const appendChildSpy = vi.spyOn(document.head, "appendChild");
    const standard = new PhysXPhysics(PhysXRuntimeMode.WebAssembly);
    const simd = new PhysXPhysics(PhysXRuntimeMode.WebAssemblySIMD);
    let standardReady = false;
    let simdReady = false;
    try {
      await Promise.all([
        standard.initialize().then(() => {
          standardReady = true;
        }),
        simd.initialize().then(() => {
          simdReady = true;
        })
      ]);
      expect("PHYSX" in globalThis).toBe(false);
      const injectedScripts = appendChildSpy.mock.calls.filter(([node]) => node instanceof HTMLScriptElement);
      expect(injectedScripts).toHaveLength(0);
    } finally {
      if (standardReady) standard.destroy();
      if (simdReady) simd.destroy();
      appendChildSpy.mockRestore();
    }
  });

  it("reuses compiled WebAssembly.Module across repeated PhysXPhysics initializations", async () => {
    const uniqueUrl = `${standardWasmUrl}?cache-check=${Date.now()}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const first = new PhysXPhysics(PhysXRuntimeMode.WebAssembly, { wasmModeUrl: uniqueUrl });
    const second = new PhysXPhysics(PhysXRuntimeMode.WebAssembly, { wasmModeUrl: uniqueUrl });
    let firstReady = false;
    let secondReady = false;
    try {
      await first.initialize();
      firstReady = true;
      await second.initialize();
      secondReady = true;
      const wasmFetches = fetchSpy.mock.calls.filter(([input]) => String(input) === uniqueUrl);
      expect(wasmFetches).toHaveLength(1);
    } finally {
      if (firstReady) first.destroy();
      if (secondReady) second.destroy();
      fetchSpy.mockRestore();
    }
  });

  it("loads standard PhysX via setDefaultRuntimeLoader without SIMD detection or script injection", async () => {
    const wasmBytes = await fetch(standardWasmUrl).then((res) => res.arrayBuffer());
    const compiledModule = await WebAssembly.compile(wasmBytes);
    const detectSIMDSpy = vi.spyOn(SystemInfo, "_detectSIMDSupported");
    const appendChildSpy = vi.spyOn(document.head, "appendChild");
    const loader = vi.fn<PhysXRuntimeLoader>(() => createRuntimeWithModule(compiledModule));
    PhysXPhysics.setDefaultRuntimeLoader(loader);
    const physics = new PhysXPhysics();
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
      PhysXPhysics.setDefaultRuntimeLoader(null);
      engine?.destroy();
      detectSIMDSpy.mockRestore();
      appendChildSpy.mockRestore();
    }
  });

  it("retries initialize() cleanly after a custom PhysXRuntimeLoader fails", async () => {
    const wasmBytes = await fetch(standardWasmUrl).then((res) => res.arrayBuffer());
    const compiledModule = await WebAssembly.compile(wasmBytes);
    let attempt = 0;
    const loader: PhysXRuntimeLoader = () => {
      attempt++;
      if (attempt === 1) {
        throw new Error("sync failure");
      }
      if (attempt === 2) {
        return Promise.reject(new Error("async failure"));
      }
      return createRuntimeWithModule(compiledModule);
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

  it("loads custom .wasm and glue URLs via PhysXRuntimeUrls", async () => {
    const urls: PhysXRuntimeUrls = { wasmModeUrl: standardWasmUrl, glueUrl: moduleGlueUrl };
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
