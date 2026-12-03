import { Quaternion, Vector3 } from "@galacean/engine-math";
import { PhysXRuntimeMode } from "@galacean/engine-physics-physx";
import { expect, it } from "vitest";
import { createPhysics } from "../../utils/physics";

it("reports hinge angles in degrees and point distances in world units through the backend", async () => {
  const physics = createPhysics();
  await physics.initialize();
  const scene = physics.createPhysicsScene();
  const origin = new Vector3();
  const rotation = new Quaternion();
  const actor = physics.createDynamicActor(origin, rotation);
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
