import { MeshRenderer, ModelMesh, Plane, Vector3 } from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { expect, it, vi } from "vitest";
import { Cloth } from "../../../packages/cloth/src/Cloth";
import { ClothConvexCollider, ClothSphereCollider } from "../../../packages/cloth/src/ClothCollider";
import { ClothRuntime, type FabricKernel } from "../../../packages/cloth/src/ClothRuntime";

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

it("shares one cooked ClothFabric across 16 proxy cloths through stepping, reset, teleport, and setPins", async () => {
  await ClothRuntime.initialize();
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

it("applies Phase 3 and Phase 4 options consistently across multiple cloths with canonical SIMD stepping", async () => {
  await ClothRuntime.initialize();
  const kernel = ClothRuntime._api;
  const stepSpy = vi.fn(kernel.cloth_step);
  const spy = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue({
    ...kernel,
    cloth_step: stepSpy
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
    const baseCalls = stepSpy.mock.calls.length;
    tick();
    expect(stepSpy.mock.calls.length - baseCalls).toBe(4);

    for (const apply of [
      () => {
        actors[0].collisionMassScale = 5;
      },
      () => {
        actors[0].collisionMassScale = 0;
        actors[0].compressionCompliance = 0.05;
      },
      () => {
        actors[0].compressionCompliance = null;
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
      const before = stepSpy.mock.calls.length;
      apply();
      tick();
      expect(stepSpy.mock.calls.length - before).toBe(4);
      expect(published(actors[0].renderer!)).not.toBeNull();
    }
  } finally {
    engine.destroy();
    timer.mockRestore();
    spy.mockRestore();
  }
});
