import { dynamicActorOptions } from "./fixtures/dynamicActorOptions";
import { BoxCollider, MeshCollider, ModelMesh, Rigidbody, SystemInfo } from "@galacean/engine-core";
import { Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import {
  PhysXPhysics,
  PhysXRuntimeMode,
  type PhysXRuntimeLoader,
  type PhysXRuntimeUrls
} from "@galacean/engine-physics-physx";
import { expect, it, vi } from "vitest";
import { createPhysics } from "../../utils/physics";

const standardModuleUrl = new URL("../../../../packages/physics-physx/dist/libs/physx.release.mjs", import.meta.url)
  .href;
const standardClassicUrl = new URL("../../../../packages/physics-physx/dist/libs/physx.release.js", import.meta.url)
  .href;

it("reports hinge angles in degrees and point distances in world units through the backend", async () => {
  const physics = createPhysics();
  await physics.initialize();
  const scene = physics.createPhysicsScene();
  const origin = new Vector3();
  const rotation = new Quaternion();
  const actor = physics.createDynamicActor(dynamicActorOptions(origin, rotation));
  const material = physics.createPhysicsMaterial({
    staticFriction: 0,
    dynamicFriction: 0,
    bounciness: 0,
    frictionCombine: 0,
    bounceCombine: 0
  });
  const sphere = physics.createSphereShape(1, 1, material);
  actor.addShape(sphere);
  scene.addActor(actor);
  const hinge = scene.createHingeJoint(actor, null);
  try {
    Quaternion.rotationX(Math.PI / 2, rotation);
    actor.setWorldTransform(origin, rotation);
    expect(Math.abs(hinge.getAngle())).toBeCloseTo(90);

    const closest = new Vector3();
    expect(sphere.pointDistance(new Vector3(4, 0, 0), closest)).toBeCloseTo(3);
    expect(closest.x).toBeCloseTo(1);
    const inside = new Vector3(0.25, 0, 0);
    expect(sphere.pointDistance(inside, closest)).toBe(0);
    expect(closest).toEqual(inside);
  } finally {
    hinge.destroy();
    scene.removeActor(actor);
    actor.removeShape(sphere);
    sphere.destroy();
    actor.destroy();
    material.destroy();
    scene.destroy();
    physics.destroy();
  }
});

it.each([
  ["standard", PhysXRuntimeMode.WebAssembly],
  ["SIMD", PhysXRuntimeMode.WebAssemblySIMD]
] as const)("steps and restarts %s PhysX in a module Worker", async (_, mode) => {
  const worker = new Worker(new URL("./fixtures/physxModuleWorker.ts", import.meta.url), { type: "module" });
  try {
    const result = await new Promise<{ before: boolean; after: boolean; afterRestart: boolean; y: number }>(
      (resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = ({ message }) => reject(new Error(message));
        worker.postMessage(mode);
      }
    );
    expect(result).toMatchObject({ before: true, after: false, afterRestart: true });
    expect(result.y).toBeLessThan(5);
  } finally {
    worker.terminate();
  }
});

it("allows destroying uninitialized or already destroyed PhysX runtimes and restarting afterward", async () => {
  const physics = createPhysics();
  expect(() => physics.destroy()).not.toThrow();

  await physics.initialize();
  expect(() => {
    physics.destroy();
    physics.destroy();
  }).not.toThrow();

  await physics.initialize();
  const scene = physics.createPhysicsScene();
  try {
    scene.update(1 / 60);
  } finally {
    scene.destroy();
    physics.destroy();
  }
});

it("rejects an incompatible loader and retries with the matching runtime", async () => {
  const { default: create } = await import(/* @vite-ignore */ standardModuleUrl);
  const load = vi
    .fn<PhysXRuntimeLoader>()
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ _pxInitV1: () => 1 })
    .mockImplementation(() => create());
  const physics = new PhysXPhysics(PhysXRuntimeMode.Auto, load);
  await expect(physics.initialize()).rejects.toThrow(/Incompatible PhysX runtime/);
  await expect(physics.initialize()).rejects.toThrow(/Incompatible PhysX runtime/);
  await physics.initialize();
  physics.destroy();
});

it("keeps the live runtime usable if a second backend receives the same module", async () => {
  const { default: create } = await import(/* @vite-ignore */ standardModuleUrl);
  const runtime = await create();
  const first = new PhysXPhysics(PhysXRuntimeMode.Auto, async () => runtime);
  const second = new PhysXPhysics(PhysXRuntimeMode.Auto, async () => runtime);
  await first.initialize();
  try {
    await expect(second.initialize()).rejects.toThrow(/Failed to initialize/);
    second.destroy();
    const scene = first.createPhysicsScene();
    expect(scene.getColliderLayerCollision(0, 31)).toBe(true);
    scene.destroy();
  } finally {
    first.destroy();
  }
  await second.initialize();
  second.destroy();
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
    groundEntity.addComponent(MeshCollider).mesh = groundMesh;

    expect(scene.physics.raycast(new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0)))).toBe(true);

    const boxEntity = root.createChild("box");
    boxEntity.transform.setPosition(0, 5, 0);
    boxEntity.addComponent(Rigidbody);
    boxEntity.addComponent(BoxCollider);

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

    const scene = physics.createPhysicsScene();
    const position = new Vector3(0, 5, 0);
    const rotation = new Quaternion();
    const body = physics.createDynamicActor(dynamicActorOptions(position, rotation));
    scene.setGravity(new Vector3(0, -9.81, 0));
    scene.addActor(body);
    scene.update(1 / 60);
    body.getWorldTransform(position, rotation);
    expect(position.y).toBeLessThan(5);

    scene.removeActor(body);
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

    const scene = physics.createPhysicsScene();
    const position = new Vector3(0, 5, 0);
    const rotation = new Quaternion();
    const body = physics.createDynamicActor(dynamicActorOptions(position, rotation));
    scene.setGravity(new Vector3(0, -9.81, 0));
    scene.addActor(body);
    scene.update(1 / 60);
    body.getWorldTransform(position, rotation);
    expect(position.y).toBeLessThan(5);

    scene.removeActor(body);
    body.destroy();
    scene.destroy();
  } finally {
    if (initialized) {
      physics.destroy();
    }
  }
});
