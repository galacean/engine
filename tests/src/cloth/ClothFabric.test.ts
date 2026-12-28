import { MeshRenderer, ModelMesh, Vector3 } from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { expect, it, vi } from "vitest";
import { Cloth } from "../../../packages/cloth/src/Cloth";
import { ClothBoxCollider, ClothSphereCollider } from "../../../packages/cloth/src/ClothCollider";
import { ClothRuntime } from "../../../packages/cloth/src/ClothRuntime";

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

it("shares one cooked ClothFabric across 16 proxy cloths and falls back cleanly on sheared rest", async () => {
  await ClothRuntime.initialize();
  const backend = ClothRuntime.backend!;
  const origCreateFabric = backend.createFabric.bind(backend);
  const fabricCooks: ReturnType<typeof vi.spyOn>[] = [];
  const fabricDestroys: ReturnType<typeof vi.spyOn>[] = [];
  const fabricCreate = vi.spyOn(backend, "createFabric").mockImplementation((desc) => {
    const f = origCreateFabric(desc);
    fabricCooks.push(vi.spyOn(f, "cook"));
    fabricDestroys.push(vi.spyOn(f, "destroy"));
    return f;
  });
  const fromFabric = vi.spyOn(backend, "createInstanceFromFabric");
  const createDirect = vi.spyOn(backend, "createInstance");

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
    expect(fabricCreate).toHaveBeenCalledTimes(1);
    expect(fabricCooks[0]).toHaveBeenCalledTimes(1);
    expect(fromFabric.mock.calls.map(([, pinCapacity]) => pinCapacity)).toEqual(Array(16).fill(1));
    expect(createDirect).toHaveBeenCalledTimes(0);

    const stepped = renderers.map(published);
    for (let i = 1; i < 16; i++) {
      const base = stepped[0]!;
      const cur = stepped[i]!;
      const bf = new Float32Array(base.stream.buffer, base.stream.byteOffset, base.stream.length);
      const cf = new Float32Array(cur.stream.buffer, cur.stream.byteOffset, cur.stream.length);
      const dx = 0.5 * (i % 4);
      const dz = 0.5 * Math.floor(i / 4);
      for (let v = 0; v < 4; v++) {
        expect(cf[v * 6] - dx).toBeCloseTo(bf[v * 6], 5);
        expect(cf[v * 6 + 1]).toBeCloseTo(bf[v * 6 + 1], 5);
        expect(cf[v * 6 + 2] - dz).toBeCloseTo(bf[v * 6 + 2], 5);
      }
    }

    cloths[0].entity.transform.position.y = 1.25;
    cloths[0].teleport();
    const pinTarget = scene.createRootEntity();
    const pinnedVertex = new Vector3();
    expect(cloths[1].readVertex(1, pinnedVertex)).toBe(true);
    const originalY = pinnedVertex.y;
    cloths[1].setPins([
      { vertex: 0, weight: 1 },
      { vertex: 1, weight: 0.5, target: pinTarget }
    ]);
    pinTarget.transform.position.y = 0.4;
    tick();
    expect(cloths[1].readVertex(1, pinnedVertex)).toBe(true);
    expect(pinnedVertex.y).toBeGreaterThan(originalY + 0.1);
    expect(fromFabric).toHaveBeenCalledTimes(16);
    cloths[2].entity.transform.position.set(2, 0, 0);
    cloths[2].reset();
    tick();
    expect(renderers.map(published).every(Boolean)).toBe(true);

    // A non-orthogonal sheared hierarchy (non-uniform parent scale + rotated child) falls back to createInstance.
    const shearParent = scene.createRootEntity();
    shearParent.transform.scale.set(2, 1, 1);
    const shearChild = shearParent.createChild();
    shearChild.transform.rotation.z = 45;
    const shearRenderer = shearChild.addComponent(MeshRenderer);
    shearRenderer.mesh = renderMesh;
    const shearCloth = shearChild.addComponent(Cloth);
    shearCloth.sleepWhenCulled = false;
    tick();
    expect(createDirect).toHaveBeenCalledTimes(1);
    expect(published(shearRenderer)).not.toBeNull();
  } finally {
    engine.destroy();
    timer.mockRestore();
    fabricCreate.mockRestore();
    fromFabric.mockRestore();
    createDirect.mockRestore();
  }
  expect(fabricDestroys[0]).toHaveBeenCalledTimes(1);
});

it("applies Phase 3 and Phase 4 options consistently across multiple cloths with canonical SIMD stepping", async () => {
  await ClothRuntime.initialize();
  const backend = ClothRuntime.backend!;
  const origFromFabric = backend.createInstanceFromFabric.bind(backend);
  let totalSteps = 0;
  const fromFabricSpy = vi.spyOn(backend, "createInstanceFromFabric").mockImplementation((fabric, pinCap) => {
    const inst = origFromFabric(fabric, pinCap);
    const origStep = inst.step.bind(inst);
    vi.spyOn(inst, "step").mockImplementation((dt, pins, cols, tgts) => {
      totalSteps++;
      return origStep(dt, pins, cols, tgts);
    });
    return inst;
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
      c.colliders = [sphere];
      actors.push(c);
    }
    tick();
    const baseCalls = totalSteps;
    tick();
    expect(totalSteps - baseCalls).toBe(4);

    for (const apply of [
      () => {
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
        const box = scene.createRootEntity().addComponent(ClothBoxCollider);
        box.size.set(0.5, 0.1, 0.5);
        actors[0].colliders = [box];
      }
    ]) {
      const before = totalSteps;
      apply();
      tick();
      expect(totalSteps - before).toBe(4);
      expect(published(actors[0].renderer!)).not.toBeNull();
    }
  } finally {
    engine.destroy();
    timer.mockRestore();
    fromFabricSpy.mockRestore();
  }
});

it("shares cooked ClothFabric across rotated instances with exact world vertices", async () => {
  await ClothRuntime.initialize();
  const backend = ClothRuntime.backend!;
  const fabricCreate = vi.spyOn(backend, "createFabric");
  const fromFabric = vi.spyOn(backend, "createInstanceFromFabric");

  let clock = 1000;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const engine = await HeadlessEngine.create();
  try {
    const scene = engine.sceneManager.activeScene!;
    const mesh = patch(engine, 0.2);
    const localCorners = [
      new Vector3(0, 0.2, 0),
      new Vector3(0.4, 0.2, 0),
      new Vector3(0, 0.2, 0.4),
      new Vector3(0.4, 0.2, 0.4)
    ];
    const poses = [
      { pos: [0, 0, 0], rot: [0, 0, 0] },
      { pos: [1, 0.5, -2], rot: [15, 90, -25] }
    ];
    const cloths: Cloth[] = [];
    for (const pose of poses) {
      const entity = scene.createRootEntity();
      entity.transform.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      entity.transform.rotation.set(pose.rot[0], pose.rot[1], pose.rot[2]);
      const renderer = entity.addComponent(MeshRenderer);
      renderer.mesh = mesh;
      const cloth = entity.addComponent(Cloth);
      cloth.gravity.set(0, 0, 0);
      cloth.drag = cloth.lift = 0;
      cloth.sleepWhenCulled = false;
      cloth.setPins([{ vertex: 0, weight: 1 }]);
      cloths.push(cloth);
    }
    clock += 1000 / 60;
    engine.update();

    expect(fabricCreate).toHaveBeenCalledTimes(1);
    expect(fromFabric).toHaveBeenCalledTimes(2);
    const actual = new Float32Array(4 * 3);
    const expected = new Vector3();
    for (const cloth of cloths) {
      expect(cloth.readVertices(actual)).toBe(4);
      const world = cloth.entity.transform.worldMatrix;
      for (let v = 0; v < 4; v++) {
        Vector3.transformCoordinate(localCorners[v], world, expected);
        expect(actual[v * 3]).toBeCloseTo(expected.x, 4);
        expect(actual[v * 3 + 1]).toBeCloseTo(expected.y, 4);
        expect(actual[v * 3 + 2]).toBeCloseTo(expected.z, 4);
      }
    }
  } finally {
    engine.destroy();
    timer.mockRestore();
    fabricCreate.mockRestore();
    fromFabric.mockRestore();
  }
});

it("immediately republishes world vertices after reset(), handles destroyed pin targets on shared fabric, and detects in-place mesh edits", async () => {
  await ClothRuntime.initialize();
  let clock = 1000;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const engine = await HeadlessEngine.create();
  try {
    const scene = engine.sceneManager.activeScene!;
    const mesh = new ModelMesh(engine);
    mesh.setPositions([new Vector3(0, 0, 0), new Vector3(0.4, 0, 0), new Vector3(0, 0, 0.4), new Vector3(0.4, 0, 0.4)]);
    mesh.setIndices(new Uint16Array([0, 2, 1, 1, 2, 3]));
    mesh.addSubMesh(0, 6);
    mesh.uploadData(false);

    const ent = scene.createRootEntity();
    ent.transform.position.set(5, 0, 0);
    const renderer = ent.addComponent(MeshRenderer);
    renderer.mesh = mesh;
    const targetEnt = scene.createRootEntity();
    targetEnt.transform.position.set(5, 0, 0);
    const cloth = ent.addComponent(Cloth);
    cloth.gravity.set(0, 0, 0);
    cloth.drag = cloth.lift = 0;
    cloth.sleepWhenCulled = false;
    cloth.setPins([{ vertex: 0, weight: 1, target: targetEnt }]);

    clock += 1000 / 60;
    engine.update();
    targetEnt.destroy();
    cloth.reset();

    // Immediately after reset(), BEFORE any subsequent step(), bounds and vertices reflect x=5.
    const pos = new Vector3();
    expect(cloth.readVertex(0, pos)).toBe(true);
    expect(pos.x).toBeCloseTo(5, 4);
    expect(renderer.bounds.min.x).toBeCloseTo(5, 4);
    expect(renderer.bounds.max.x).toBeCloseTo(5.4, 4);

    // Mutate mesh vertices in-place while keeping vertex count unchanged: a new Cloth must not reuse stale x=0 fabric.
    mesh.setPositions([
      new Vector3(10, 0, 0),
      new Vector3(10.4, 0, 0),
      new Vector3(10, 0, 0.4),
      new Vector3(10.4, 0, 0.4)
    ]);
    mesh.uploadData(false);
    const ent2 = scene.createRootEntity();
    ent2.addComponent(MeshRenderer).mesh = mesh;
    const cloth2 = ent2.addComponent(Cloth);
    cloth2.sleepWhenCulled = false;
    cloth2.setPins([{ vertex: 0 }]);
    engine.update(); // Zero dt keeps pin 0 from dragging a stale fabric to the new position.
    expect(cloth2.readVertex(1, pos)).toBe(true);
    expect(pos.x).toBeCloseTo(10.4, 4);
  } finally {
    engine.destroy();
    timer.mockRestore();
  }
});

it("binds updated render vertices while a shared proxy is still in use", async () => {
  await ClothRuntime.initialize();
  const engine = await HeadlessEngine.create();
  try {
    const proxy = patch(engine, 0);
    const render = new ModelMesh(engine);
    const first = new Vector3();
    const points = [first, new Vector3(0, 0, 0.4), new Vector3(0.4, 0, 0)];
    render.addSubMesh(0, 3);
    const bind = () => {
      render.setPositions(points);
      render.uploadData(false);
      const entity = engine.sceneManager.activeScene!.createRootEntity();
      entity.addComponent(MeshRenderer).mesh = render;
      const cloth = entity.addComponent(Cloth);
      cloth.proxyMesh = proxy;
      cloth.gravity.set(0, 0, 0);
      engine.update();
      const p = new Vector3();
      expect(cloth.readVertex(0, p)).toBe(true);
      return p.x;
    };
    expect(bind()).toBeCloseTo(0, 5);
    first.x = 0.1;
    expect(bind()).toBeCloseTo(0.1, 5);
  } finally {
    engine.destroy();
  }
});

it("releases both leases when destroying one backend instance disables its sibling", async () => {
  await ClothRuntime.initialize();
  const engine = await HeadlessEngine.create();
  const creates = vi.spyOn(ClothRuntime.backend!, "createInstanceFromFabric");
  try {
    const mesh = patch(engine, 0);
    const bind = () => {
      const entity = engine.sceneManager.activeScene!.createRootEntity();
      entity.addComponent(MeshRenderer).mesh = mesh;
      const c = entity.addComponent(Cloth);
      c.addImpulse(new Vector3());
      return c;
    };
    bind();
    const other = bind();
    const [first, second] = creates.mock.results.map((result) => result.value);
    const destroy = first.destroy.bind(first);
    vi.spyOn(first, "destroy").mockImplementation(() => {
      other.enabled = false;
      destroy();
    });
    const release = vi.spyOn(second, "destroy");
    const fabric = vi.spyOn(creates.mock.calls[0][0], "destroy");
    ClothRuntime.dispose();
    expect(release).toHaveBeenCalledTimes(1);
    expect(fabric).toHaveBeenCalledTimes(1);
  } finally {
    engine.destroy();
    creates.mockRestore();
    await ClothRuntime.initialize();
  }
});

it("safely invalidates live sessions on ClothRuntime.dispose() across re-init and rejects in-flight init race", async () => {
  await ClothRuntime.initialize();
  let clock = 1000;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
  let engine = await HeadlessEngine.create();
  try {
    const ent = engine.sceneManager.activeScene!.createRootEntity();
    ent.addComponent(MeshRenderer).mesh = patch(engine, 0.4);
    const c = ent.addComponent(Cloth);
    c.sleepWhenCulled = false;
    clock += 1000 / 60;
    engine.update();

    // Disposing while Cloth is active must not throw on subsequent disable, destroy, or re-initialization.
    ClothRuntime.dispose();
    expect(c.readVertex(0, new Vector3())).toBe(false);
    expect(() => {
      c.enabled = false;
      engine.destroy();
    }).not.toThrow();

    await ClothRuntime.initialize();
    engine = await HeadlessEngine.create();
    const ent2 = engine.sceneManager.activeScene!.createRootEntity();
    ent2.addComponent(MeshRenderer).mesh = patch(engine, 0.4);
    const c2 = ent2.addComponent(Cloth);
    c2.sleepWhenCulled = false;
    clock += 1000 / 60;
    engine.update();
    const p = new Vector3();
    expect(c2.readVertex(0, p)).toBe(true);
    expect(Number.isFinite(p.y)).toBe(true);
    // Querying a replacement releases the live session before runtime disposal.
    c2.renderer!.mesh = patch(engine, 1);
    expect(c2.particleCount).toBe(4);
    ClothRuntime.dispose();
    c2.setPins([{ vertex: 0 }]);
    c2.reset();
    engine.destroy();

    const pending = ClothRuntime.initialize();
    ClothRuntime.dispose();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(ClothRuntime.backend).toBeNull();
  } finally {
    await ClothRuntime.initialize();
    timer.mockRestore();
  }
});

it("shares initialization during synchronous loader re-entry and isolates a subsequent retry", async () => {
  ClothRuntime.dispose();
  let reentered: Promise<void> | undefined;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => {
    reentered = ClothRuntime.initialize();
    return Promise.reject(new Error("load failed"));
  });
  try {
    const pending = ClothRuntime.initialize();
    await expect(pending).rejects.toThrow(/load failed/);
    expect(reentered).toBe(pending);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const response = new Response();
    const read = vi.spyOn(response, "arrayBuffer");
    fetchSpy.mockResolvedValueOnce(response);
    const retry = ClothRuntime.initialize();
    ClothRuntime.dispose();
    await expect(retry).rejects.toThrow(/cancelled/);
    expect(read).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
    await ClothRuntime.initialize();
  }
});

it("keeps the allocation dimensions when a caller reuses its descriptor", async () => {
  await ClothRuntime.initialize();
  const backend = ClothRuntime.backend!;
  const desc = {
    particleCount: 4,
    vertexCount: 4,
    simTriangleCount: 2,
    renderTriangleCount: 2,
    stretchEdgeCount: 5,
    bendEdgeCount: 1,
    hasTangents: false,
    hasProxy: false
  };
  const fabric = backend.createFabric(desc);
  const instance = backend.createInstance(desc);
  try {
    desc.particleCount = desc.vertexCount = 300;
    desc.hasProxy = true;
    for (const topology of [fabric.acquireTopology(), instance.acquireTopology()!]) {
      expect(topology.rest.length).toBe(12);
      expect(topology.renderMap.length).toBe(4);
    }
  } finally {
    instance.destroy();
    fabric.destroy();
  }
});

it("preserves motion when changing baked constraints without altering a shared sibling", async () => {
  await ClothRuntime.initialize();
  let clock = 1000;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const engine = await HeadlessEngine.create();
  try {
    const mesh = patch(engine, 0);
    const bind = () => {
      const entity = engine.sceneManager.activeScene!.createRootEntity();
      entity.addComponent(MeshRenderer).mesh = mesh;
      const c = entity.addComponent(Cloth);
      c.setPins([{ vertex: 0 }]);
      return c;
    };
    const edited = bind();
    const sibling = bind();
    const tick = () => {
      clock += 1000 / 60;
      engine.update();
    };
    const y = (cloth: Cloth, vertex: number) => {
      const p = new Vector3();
      expect(cloth.readVertex(vertex, p)).toBe(true);
      return p.y;
    };
    for (let i = 0; i < 8; i++) tick();
    const before = y(edited, 3);
    expect(before).toBeLessThan(-0.05);
    edited.setPins([]);
    expect(y(edited, 3)).toBe(before);
    edited.shearCompliance = 0.1;
    edited.setSkinnedConstraints(null);
    expect(y(edited, 3)).toBe(before);
    tick();
    expect(y(edited, 3)).toBeLessThan(before - 0.01);
    expect(y(edited, 0)).toBeLessThan(0);
    expect(y(sibling, 0)).toBe(0);
  } finally {
    engine.destroy();
    timer.mockRestore();
  }
});
