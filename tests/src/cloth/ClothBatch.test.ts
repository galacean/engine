import { Component, Entity, MeshRenderer, ModelMesh, Plane, Vector3 } from "@galacean/engine";
import { Cloth as ReferenceCloth, ClothRuntime as ReferenceRuntime } from "@galacean/engine-cloth";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { expect, it, vi } from "vitest";
import { Cloth } from "../../../packages/cloth/src/Cloth";
import { ClothConvexCollider, ClothSphereCollider } from "../../../packages/cloth/src/ClothCollider";
import { ClothRuntime, type BatchKernel, type FabricKernel } from "../../../packages/cloth/src/ClothRuntime";

type TestedCloth = Component &
  Pick<Cloth, "renderer" | "proxyMesh" | "gravity" | "drag" | "lift" | "solverFrequency" | "sleepWhenCulled" | "reset">;

function patch(engine: HeadlessEngine, y: number): ModelMesh {
  const mesh = new ModelMesh(engine);
  mesh.setPositions([new Vector3(0, y, 0), new Vector3(0.4, y, 0), new Vector3(0, y, 0.4), new Vector3(0.4, y, 0.4)]);
  mesh.setIndices(new Uint16Array([0, 2, 1, 1, 2, 3]));
  mesh.addSubMesh(0, 6);
  mesh.uploadData(true);
  return mesh;
}

function published(renderer: MeshRenderer) {
  const primitive = renderer["_overridePrimitive"];
  if (!primitive) return null;
  const buffer = primitive.vertexBufferBindings[primitive._vertexElementMap.POSITION.bindingIndex]!.buffer;
  const data = new Float32Array(buffer.byteLength / 4);
  buffer.getData(data);
  expect(data).toHaveLength(4 * 6);
  expect(data.every(Number.isFinite)).toBe(true);
  const { min, max } = renderer.bounds;
  const bounds = Float32Array.of(min.x, min.y, min.z, max.x, max.y, max.z);
  return { stream: new Uint32Array(data.buffer), bounds: new Uint32Array(bounds.buffer) };
}

async function replay(ClothType: new (entity: Entity) => TestedCloth, batchSteps?: () => number) {
  let clock = 1000;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const engine = await HeadlessEngine.create();
  const scene = engine.sceneManager.activeScene!;
  const tick = () => {
    clock += 1000 / 60;
    engine.update();
  };
  const result = [];
  try {
    const renderMesh = patch(engine, 0.4);
    const proxyMesh = patch(engine, 0.39);
    for (const shared of [false, true]) {
      const owner = scene.createRootEntity();
      const renderers = Array.from({ length: shared ? 1 : 4 }, () => {
        const renderer = (shared ? owner : owner.createChild()).addComponent(MeshRenderer);
        renderer.mesh = renderMesh;
        return renderer;
      });
      const cloths = Array.from({ length: 4 }, (_, i) => {
        const renderer = renderers[shared ? 0 : i];
        const cloth = renderer.entity.addComponent(ClothType);
        cloth.renderer = renderer;
        cloth.proxyMesh = proxyMesh;
        cloth.gravity.set(0.1 * i, -2.4 - i, 0.07 * i);
        cloth.drag = cloth.lift = 0;
        cloth.solverFrequency = 120;
        cloth.sleepWhenCulled = false;
        return cloth;
      });
      const capture = () => renderers.map(published);
      tick();
      const initial = capture();
      expect(initial.every((surface) => surface !== null)).toBe(true);
      const steps = batchSteps ?? (() => 0);
      const perFrame = batchSteps && !shared ? 1 : 0;
      const before = steps();
      tick();
      const second = capture();
      const middle = steps();
      tick();
      const third = capture();
      expect(middle - before).toBe(perFrame);
      expect(steps() - middle).toBe(perFrame);
      expect(third[0]!.stream).not.toEqual(second[0]!.stream);
      if (!shared) expect(new Set(third.map((surface) => surface!.stream[1])).size).toBe(4);

      const lastWriter = renderers[0]["_overridePrimitive"];
      cloths[0].reset();
      const reset = capture();
      expect(reset[0]!.stream).not.toEqual(third[0]!.stream);
      if (shared) expect(renderers[0]["_overridePrimitive"]).not.toBe(lastWriter);
      else expect(reset.slice(1)).toEqual(third.slice(1));
      tick();
      const resumed = capture();
      if (shared) expect(renderers[0]["_overridePrimitive"]).toBe(lastWriter);

      cloths[3].enabled = false;
      const disabled = capture();
      expect(disabled[shared ? 0 : 3]).toBeNull();
      const beforeThree = steps();
      tick();
      const three = capture();
      expect(three[0]).not.toBeNull();
      expect(steps()).toBe(beforeThree);
      cloths[3].enabled = true;
      tick();
      const reenabled = capture();
      tick();
      const reunited = capture();
      expect(steps() - beforeThree).toBe(perFrame);
      result.push({ initial, second, third, reset, resumed, disabled, three, reenabled, reunited });
      owner.destroy();
    }
  } finally {
    engine.destroy();
    timer.mockRestore();
  }
  return result;
}

it("publishes four cloths exactly like v2 across grouped frames, synchronous reset and member removal", async () => {
  // The source and packaged classes have independent one-shot runtimes and use the same Engine.
  const v2 = new URL("../../../packages/cloth/libs/cloth.simd.wasm", import.meta.url);
  const batch = new URL("../../../packages/cloth/libs/cloth.batch.v1.simd.wasm", import.meta.url);
  await ReferenceRuntime.initialize({ wasmUrl: v2.href });
  await ClothRuntime.initialize({ wasmUrl: batch.href });
  const reference = await replay(ReferenceCloth);
  const kernel = ClothRuntime._api as BatchKernel;
  const step = vi.fn(kernel.cloth_batch4_step);
  const observed = { ...kernel, cloth_batch4_step: step };
  const access = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue(observed);
  try {
    expect(await replay(Cloth, () => step.mock.calls.length)).toEqual(reference);
  } finally {
    access.mockRestore();
  }
});

it("resumes actual batch4 projection after a temporary 1/0/0/0 divergence following teleport", async () => {
  const batch = new URL("../../../packages/cloth/libs/cloth.batch.v1.simd.wasm", import.meta.url);
  await ClothRuntime.initialize({ wasmUrl: batch.href });
  const kernel = ClothRuntime._api as BatchKernel;
  const create = vi.fn(kernel.cloth_batch4_create);
  const step = vi.fn(kernel.cloth_batch4_step);
  const destroy = vi.fn(kernel.cloth_batch4_destroy);
  const access = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue({
    ...kernel,
    cloth_batch4_create: create,
    cloth_batch4_step: step,
    cloth_batch4_destroy: destroy
  } as BatchKernel);
  const engine = await HeadlessEngine.create();
  try {
    const scene = engine.sceneManager.activeScene!;
    const h = 1 / 240;
    const render = patch(engine, 0);
    const proxy = patch(engine, 0);
    const sphere = scene.createRootEntity().addComponent(ClothSphereCollider);
    sphere.radius = 0.01;
    sphere.friction = 0;
    const group = Array.from({ length: 4 }, () => {
      const owner = scene.createRootEntity();
      owner.transform.position.x = 0.05;
      const renderer = owner.addComponent(MeshRenderer);
      renderer.mesh = render;
      const c = owner.addComponent(Cloth);
      c.proxyMesh = proxy;
      c.gravity.set(0, 0, 0);
      c.drag = c.lift = 0;
      c.sleepWhenCulled = false;
      c.collisionMargin = 0;
      c.colliders = [sphere];
      return c;
    });
    scene._updateRendering(0);
    scene._updateRendering(h / 2);
    expect(create).toHaveBeenCalledTimes(1);
    for (let i = 1; i < group.length; i++) {
      group[i].entity.transform.position.y = 3;
      group[i].teleport();
    }
    expect(destroy).toHaveBeenCalledTimes(1);
    scene._updateRendering(h / 2);
    expect(create).toHaveBeenCalledTimes(2);
    const handle = step.mock.lastCall![0];
    const address = kernel.cloth_batch4_consumed(handle);
    expect([...new Float32Array(kernel.memory.buffer, address, 4)]).toEqual([1, 0, 0, 0]);

    sphere.radius = 0.45;
    scene._updateRendering(h);
    expect(step.mock.lastCall![0]).toBe(handle);
    expect(create).toHaveBeenCalledTimes(2);
    expect(destroy).toHaveBeenCalledTimes(1);
    const point = new Vector3();
    expect(group[0].readVertex(0, point)).toBe(true);
    // Batch projects this sphere to the rounded radius. The v2 fused path rounds one ULP above.
    expect(point.x).toBe(Math.fround(0.45));
  } finally {
    engine.destroy();
    access.mockRestore();
  }
});

it("shares one cooked ClothFabric across 16 proxy cloths through stepping, reset, teleport, and setPins", async () => {
  const batch = new URL("../../../packages/cloth/libs/cloth.batch.v1.simd.wasm", import.meta.url);
  await ClothRuntime.initialize({ wasmUrl: batch.href });
  const kernel = ClothRuntime._api as FabricKernel;
  const fabricCreate = vi.fn(kernel.cloth_fabric_create);
  const fabricCook = vi.fn(kernel.cloth_fabric_cook);
  const fromFabric = vi.fn(kernel.cloth_create_from_fabric);
  const fabricDestroy = vi.fn(kernel.cloth_fabric_destroy);
  const createV2 = vi.fn(kernel.cloth_create_v2);

  let useShared = true;
  const access = vi.spyOn(ClothRuntime, "_api", "get").mockImplementation(() => {
    if (!useShared) {
      const {
        cloth_fabric_create: _fc,
        cloth_fabric_cook: _fk,
        cloth_create_from_fabric: _cf,
        cloth_fabric_destroy: _fd,
        ...unshared
      } = kernel;
      return { ...unshared, cloth_create_v2: createV2 } as unknown as FabricKernel;
    }
    return {
      ...kernel,
      cloth_create_v2: createV2,
      cloth_fabric_create: fabricCreate,
      cloth_fabric_cook: fabricCook,
      cloth_create_from_fabric: fromFabric,
      cloth_fabric_destroy: fabricDestroy
    };
  });

  const run16 = async () => {
    let clock = 1000;
    const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const engine = await HeadlessEngine.create();
    const scene = engine.sceneManager.activeScene!;
    const tick = () => {
      clock += 1000 / 60;
      engine.update();
    };
    try {
      const renderMesh = patch(engine, 0.4);
      const proxyMesh = patch(engine, 0.39);
      const renderers: MeshRenderer[] = [];
      const cloths: Cloth[] = [];
      for (let i = 0; i < 16; i++) {
        const owner = scene.createRootEntity();
        owner.transform.position.set(0.5 * (i % 4), 0, 0.5 * Math.floor(i / 4));
        const renderer = owner.addComponent(MeshRenderer);
        renderer.mesh = renderMesh;
        const c = owner.addComponent(Cloth);
        c.proxyMesh = proxyMesh;
        c.drag = c.lift = 0;
        c.solverFrequency = 240;
        c.sleepWhenCulled = false;
        c.setPins([{ vertex: 0, weight: 1 }]);
        renderers.push(renderer);
        cloths.push(c);
      }
      tick();
      tick();
      const stepped = renderers.map(published);
      cloths[0].entity.transform.position.y = 1.25;
      cloths[0].teleport();
      cloths[1].setPins([
        { vertex: 0, weight: 1 },
        { vertex: 1, weight: 0.5 }
      ]);
      tick();
      cloths[2].entity.transform.position.set(2, 0, 0);
      cloths[2].reset();
      tick();
      const afterOps = renderers.map(published);
      return { stepped, afterOps };
    } finally {
      engine.destroy();
      timer.mockRestore();
    }
  };

  try {
    useShared = true;
    const sharedOut = await run16();
    expect(fabricCreate).toHaveBeenCalledTimes(1);
    expect(fabricCook).toHaveBeenCalledTimes(1);
    expect(fromFabric).toHaveBeenCalledTimes(16);
    expect(createV2).toHaveBeenCalledTimes(0);
    expect(fabricDestroy).toHaveBeenCalledTimes(1);

    useShared = false;
    const unsharedOut = await run16();
    expect(createV2).toHaveBeenCalledTimes(16);
    expect(sharedOut.stepped[0]).toEqual(unsharedOut.stepped[0]);
    for (const key of ["stepped", "afterOps"] as const) {
      for (let i = 0; i < 16; i++) {
        const a = sharedOut[key][i];
        const b = unsharedOut[key][i];
        expect(a).not.toBeNull();
        expect(b).not.toBeNull();
        for (const field of ["stream", "bounds"] as const) {
          const af = new Float32Array(a![field].buffer, a![field].byteOffset, a![field].length);
          const bf = new Float32Array(b![field].buffer, b![field].byteOffset, b![field].length);
          expect(af.length).toBe(bf.length);
          for (let j = 0; j < af.length; j++) {
            expect(Math.abs(af[j] - bf[j])).toBeLessThan(1e-5);
          }
        }
      }
    }
  } finally {
    access.mockRestore();
  }
});

it("keeps virtualParticles and tetherStiffness in batch4 and falls back for unsupported phase 3 options", async () => {
  const batch = new URL("../../../packages/cloth/libs/cloth.batch.v1.simd.wasm", import.meta.url);
  await ClothRuntime.initialize({ wasmUrl: batch.href });
  const kernel = ClothRuntime._api as BatchKernel;
  const batchStep = vi.fn(kernel.cloth_batch4_step);
  const singleStep = vi.fn(kernel.cloth_step);
  const spy = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue({
    ...kernel,
    cloth_batch4_step: batchStep,
    cloth_step: singleStep
  });

  const engine = await HeadlessEngine.create();
  let clock = 1000;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const tick = () => {
    clock += 1000 / 240;
    engine.update();
  };
  try {
    const scene = engine.sceneManager.activeScene!;
    const proxyMesh = patch(engine, 0);
    const renderMesh = patch(engine, 0);
    const sphere = scene.createRootEntity().addComponent(ClothSphereCollider);
    sphere.radius = 0.08;
    sphere.entity.transform.setPosition(0.2, 0.02, 0.2);

    const actors: Cloth[] = [];
    for (let i = 0; i < 4; i++) {
      const e = scene.createRootEntity();
      const r = e.addComponent(MeshRenderer);
      r.mesh = renderMesh;
      const c = e.addComponent(Cloth);
      c.proxyMesh = proxyMesh;
      c.drag = c.lift = 0;
      c.sleepWhenCulled = false;
      c.tetherStiffness = 0.5;
      c.virtualParticles = true;
      c.colliders = [sphere];
      actors.push(c);
    }
    tick();
    const singleBefore = singleStep.mock.calls.length;
    tick();
    expect(batchStep).toHaveBeenCalledTimes(1);
    expect(singleStep.mock.calls.length).toBe(singleBefore);

    // Enabling collisionMassScale drops actor[0] cleanly out of batch4 submission onto cloth_step.
    actors[0].collisionMassScale = 5;
    tick();
    expect(singleStep.mock.calls.length).toBeGreaterThan(singleBefore);

    // Enabling asymmetric compressionCompliance also routes safely out of batch4.
    const singleBeforeComp = singleStep.mock.calls.length;
    actors[0].collisionMassScale = 0;
    actors[0].compressionCompliance = 0.05;
    tick();
    expect(singleStep.mock.calls.length).toBeGreaterThan(singleBeforeComp);

    // Phase 4 options (sleepThreshold, selfCollisionDistance, continuousCollision, ClothConvexCollider)
    // route cleanly out of batch4 onto cloth_step.
    actors[0].compressionCompliance = null;
    for (const apply of [
      () => {
        actors[0].sleepThreshold = 0.05;
      },
      () => {
        actors[0].sleepThreshold = 0;
        actors[0].selfCollisionDistance = 0.1;
      },
      () => {
        actors[0].selfCollisionDistance = 0;
        actors[0].continuousCollision = true;
      },
      () => {
        actors[0].continuousCollision = false;
        const convex = scene.createRootEntity().addComponent(ClothConvexCollider);
        convex.setPlanes([new Plane(new Vector3(0, 1, 0), -0.1)]);
        actors[0].colliders = [convex];
      }
    ]) {
      const before = singleStep.mock.calls.length;
      apply();
      tick();
      expect(singleStep.mock.calls.length).toBeGreaterThan(before);
    }
  } finally {
    engine.destroy();
    timer.mockRestore();
    spy.mockRestore();
  }
});
