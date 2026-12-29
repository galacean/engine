import {
  AssetType,
  BlendShape,
  BoxColliderShape,
  Camera,
  CapsuleColliderShape,
  DynamicCollider,
  Entity,
  HitResult,
  Matrix,
  MeshRenderer,
  ModelMesh,
  PlaneColliderShape,
  PrefabResource,
  PrimitiveMesh,
  Quaternion,
  Ray,
  Skin,
  SkinnedMeshRenderer,
  SphereColliderShape,
  StaticCollider,
  UnlitMaterial,
  Vector2,
  Vector3,
  Vector4,
  VertexAttribute,
  WebGLEngine
} from "@galacean/engine";
import {
  Cloth,
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothRuntime,
  ClothSimulationSpace
} from "@galacean/engine-cloth";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createPhysics } from "../utils/physics";

let engine: WebGLEngine, root: Entity;
beforeAll(async () => {
  await ClothRuntime.initialize();
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });
});
beforeEach(() => {
  root = engine.sceneManager.activeScene!.createRootEntity();
});
afterEach(() => root.destroy());
afterAll(() => engine.destroy());

const xyz = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0]
];
function mesh(points = xyz, joints?: number[], uvs?: Vector2[]) {
  const m = new ModelMesh(engine);
  m.setPositions(points.map(([x, y, z]) => new Vector3(x, y, z)));
  m.setNormals(points.map(() => new Vector3(0, 0, 1)));
  if (uvs) m.setUVs(uvs);
  if (joints) {
    m.setBoneIndices(joints.map((j) => new Vector4(j, 0, 0, 0)));
    m.setBoneWeights(points.map(() => new Vector4(1, 0, 0, 0)));
  }
  m.addSubMesh(0, points.length);
  m.uploadData(true);
  return m;
}
function fabric(r: MeshRenderer, m: ModelMesh) {
  r.mesh = m;
  const c = r.entity.addComponent(Cloth);
  c.renderer = r;
  c.solverFrequency = 100;
  c.sleepWhenCulled = false;
  c.gravity.set(0, 0, 0);
  c.drag = c.lift = 0;
  return c;
}
function positions(r: MeshRenderer) {
  const prim = r["_overridePrimitive"]!;
  const { buffer, stride } = prim.vertexBufferBindings[prim._vertexElementMap.POSITION.bindingIndex]!;
  const arr = new Float32Array(buffer.byteLength / 4);
  buffer.getData(arr);
  return Array.from({ length: arr.length / (stride / 4) }, (_, i) =>
    new Vector3().copyFromArray(arr, (i * stride) / 4)
  );
}
function step(dt = 0.01) {
  engine.sceneManager.activeScene!._updateRendering(dt);
}
function near(point: Vector3, expected: number[]) {
  for (const [i, k] of (["x", "y", "z"] as const).entries()) expect(point[k]).toBeCloseTo(expected[i], 4);
}

function bindingWords(cloth: Cloth): Uint32Array {
  const session = cloth["_session"]!;
  const topo = session.sharedFabric
    ? session.sharedFabric.fabric.acquireTopology()
    : session.instance.acquireTopology()!;
  return topo.renderMap.slice(0, session.mesh.vertexCount * 4);
}

function sampledCapsule(cloth: Cloth): Float32Array {
  const session = cloth["_session"]!;
  return session.instance.acquireViews().colliders.slice(2, 22);
}

function closestBindings(points: number[][], triangles: number[][], world: Matrix): Uint32Array {
  const transform = ([x, y, z]: number[]) => {
    const p = new Vector3(x, y, z);
    Vector3.transformCoordinate(p, world, p);
    return p;
  };
  const vertices = triangles.map(transform);
  const faces = [];
  for (let i = 0; i < vertices.length; i += 3) {
    const [a, b, c] = vertices.slice(i, i + 3);
    const ab = b.clone().subtract(a);
    const ac = c.clone().subtract(a);
    const normal = new Vector3();
    Vector3.cross(ab, ac, normal);
    const area = normal.length();
    if (!area) continue;
    normal.scale(1 / area);
    const uAxis = new Vector3();
    const vAxis = new Vector3();
    Vector3.cross(ac, normal, uAxis);
    Vector3.cross(normal, ab, vAxis);
    faces.push({ id: i / 3, a, b, c, normal, uAxis: uAxis.scale(1 / area), vAxis: vAxis.scale(1 / area) });
  }
  function edgeDistance(p: Vector3, a: Vector3, b: Vector3): number {
    const edge = b.clone().subtract(a);
    const delta = p.clone().subtract(a);
    const t = Math.max(0, Math.min(1, Vector3.dot(delta, edge) / Vector3.dot(edge, edge)));
    return delta.subtract(edge.scale(t)).lengthSquared();
  }
  const winding = world.determinant() < 0 ? -1 : 1;
  const floats = new Float32Array(points.length * 4);
  const words = new Uint32Array(floats.buffer);
  points.map(transform).forEach((p, i) => {
    let best = Infinity;
    for (const { id, a, b, c, normal, uAxis, vAxis } of faces) {
      const delta = p.clone().subtract(a);
      const u = Vector3.dot(delta, uAxis);
      const v = Vector3.dot(delta, vAxis);
      const h = Vector3.dot(delta, normal);
      const distance =
        u >= 0 && v >= 0 && u + v <= 1
          ? h * h
          : Math.min(edgeDistance(p, a, b), edgeDistance(p, b, c), edgeDistance(p, c, a));
      if (distance < best) {
        best = distance;
        const offset = 4 * i;
        words[offset] = id;
        floats[offset + 1] = u;
        floats[offset + 2] = v;
        floats[offset + 3] = h * winding;
      }
    }
  });
  return words;
}

it.each([
  [1, 1, 1],
  [-1, 1, 1],
  [2, 3, 0.625]
])("matches every planar proxy binding word at scale (%s, %s, %s)", (sx, sy, sz) => {
  const face = (x: number) => [
    [x, 0, 0],
    [x, 0, 2],
    [x + 2, 0, 0]
  ];
  const first = face(0);
  const overlap = [first[2], first[0], first[1]];
  const distant = Array.from({ length: 15 }, (_, i) => face(8 + 3 * i)).flat();
  const proxy = [...first, ...distant, ...overlap, ...distant, ...face(-4)];
  const points = [
    [0.25, 0.125, 0.25],
    [2.25, 0, 0],
    [-3.75, -0.125, 0.25],
    [0.25, 0.125, 0.25],
    [-3.75, -0.125, 0.25],
    [0.5, -0.125, 1]
  ];
  const uvs = [
    new Vector2(),
    new Vector2(1, 0),
    new Vector2(0, 1),
    new Vector2(1, 1),
    new Vector2(0, 1),
    new Vector2()
  ];
  const renderer = root.addComponent(MeshRenderer);
  const c = fabric(renderer, mesh(points, undefined, uvs));
  c.proxyMesh = mesh(proxy);
  root.transform.setScale(sx, sy, sz);
  const anchor = root.createChild();
  c.setPins([0, 1, 2].map((vertex) => ({ vertex, target: anchor })));
  step();

  const words = bindingWords(c);
  expect(words).toEqual(closestBindings(points, proxy, root.transform.worldMatrix));
  expect(words[0]).toBe(0); // The overlapping face in the next chunk has a different barycentric basis.
  expect(words[8]).toBe(32);
  expect(words.slice(0, 4)).toEqual(words.slice(12, 16));
  near(positions(renderer)[0], [0.25 * sx, 0.125 * sy, 0.25 * sz]);
  anchor.transform.position.y = 0.5;
  step();
  const moved = positions(renderer);
  near(moved[0], [0.25 * sx, 0.625 * sy, 0.25 * sz]);
  expect(moved[3]).toEqual(moved[0]);
});

it("keeps a closer chunk whose world-space bounds would shrink at float32 precision", () => {
  const face = (x: number) => [
    [x, 0, 0],
    [x, 1, 0],
    [x, 0, 1]
  ];
  const proxy = [...Array.from({ length: 16 }, () => face(0)).flat(), ...face(2 ** -25)];
  const points = face(0.25);
  const c = fabric(root.addComponent(MeshRenderer), mesh(points));
  c.proxyMesh = mesh(proxy);
  root.transform.position.x = 1;
  step();
  const words = bindingWords(c);
  expect(words[0]).toBe(16);
  expect(words).toEqual(closestBindings(points, proxy, root.transform.worldMatrix));
});

it("rejects a proxy made entirely of degenerate triangles", () => {
  const c = fabric(root.addComponent(MeshRenderer), mesh());
  c.proxyMesh = mesh([
    [0, 0, 0],
    [1, 0, 0],
    [2, 0, 0]
  ]);
  expect(() => step()).toThrow("Cloth proxy needs a non-degenerate triangle.");
});

it.each([0, 0.5, 1])("transports rotation and translation at inertiaScale %s without adding speed", (scale) => {
  const r = root.addComponent(MeshRenderer),
    c = fabric(r, mesh());
  const ref = root.createChild();
  c.inertiaReference = ref;
  c.inertiaScale = scale;
  step();
  ref.transform.setRotation(0, 0, 90);
  ref.transform.position.x = 3;
  step();
  const a = 1 - scale,
    angle = (a * Math.PI) / 2;
  const expected = [3 * a + Math.cos(angle), Math.sin(angle), 0];
  near(positions(r)[1], expected);
  step();
  near(positions(r)[1], expected);
});
it("carries unconsumed motion until clearInertia", () => {
  const r = root.addComponent(MeshRenderer),
    c = fabric(r, mesh());
  c.inertiaScale = 0;
  c.sleepWhenCulled = true;
  step();
  step();
  root.transform.position.x = 3;
  step(0.005);
  step(0.01);
  near(positions(r)[0], [2, 0, 0]);
  step(0.005);
  near(positions(r)[0], [3, 0, 0]);
  root.transform.position.x = 6;
  c.clearInertia();
  step();
  near(positions(r)[0], [3, 0, 0]);
});

it.each([0, 1])("teleports from the sampled pose after a partial step at inertiaScale %s", (scale) => {
  const r = root.addComponent(MeshRenderer);
  const c = fabric(r, mesh(xyz.map(([x, y, z]) => [x + 2 * scale, y, z])));
  const ref = root.createChild();
  c.inertiaReference = ref;
  c.inertiaScale = scale;
  step();
  step(0.005);
  ref.transform.position.x = 3;
  step();
  near(positions(r)[0], [2, 0, 0]);
  ref.transform.position.x = 6;
  c.teleport();
  const teleported = positions(r);
  near(teleported[0], [5, 0, 0]);
  c.teleport();
  expect(positions(r)).toEqual(teleported);
  step(0.005);
  expect(positions(r)).toEqual(teleported);
  step(0.005);
  expect(positions(r)).toEqual(teleported);
});

it("transports wrinkles and publishes the rotated mirrored pose while retaining an external pin", () => {
  const owner = root.createChild();
  owner.transform.setScale(-2, 3, 1);
  const r = owner.addComponent(MeshRenderer);
  const c = fabric(r, mesh());
  const pin = root.createChild();
  c.setPins([{ vertex: 0, target: pin, localPosition: new Vector3() }]);
  c.stretchCompliance = 1;
  c.tetherSlack = 1;
  step();
  pin.transform.position.z = 0.6;
  step();
  const before = positions(r);
  near(before[0], [0, 0, 0.6]);
  expect(Vector3.distance(before[0], before[1])).toBeGreaterThan(2.01);
  owner.transform.setPosition(3.07, -2.1, 1.09);
  owner.transform.setRotation(0, 0, 90);
  pin.transform.setPosition(3.07, -2.1, 1.69);
  c.teleport();
  const after = positions(r);
  for (let i = 0; i < after.length; i++) {
    near(after[i], [3.07 - before[i].y, -2.1 + before[i].x, 1.09 + before[i].z]);
    expect(Vector3.distance(after[i], after[0])).toBeCloseTo(Vector3.distance(before[i], before[0]), 5);
  }
  near(
    r.bounds.min,
    (["x", "y", "z"] as const).map((key) => Math.min(...after.map((p) => p[key])))
  );
  near(
    r.bounds.max,
    (["x", "y", "z"] as const).map((key) => Math.max(...after.map((p) => p[key])))
  );
  const point = new Vector3();
  expect(c.readVertex(0, point)).toBe(true);
  expect(point).toEqual(after[0]);
  c.teleport();
  expect(positions(r)).toEqual(after);
  step();
  near(positions(r)[0], [3.07, -2.1, 1.69]);
  pin.transform.position.z = 1.9;
  step();
  near(positions(r)[0], [3.07, -2.1, 1.9]);
});

it("snaps changed and destroyed references, and starts following from the newly active sample", () => {
  const r = root.addComponent(MeshRenderer);
  const c = fabric(r, mesh());
  const a = root.createChild();
  const b = root.createChild();
  c.inertiaReference = a;
  step();
  a.transform.position.x = 3;
  c.inertiaScale = 0;
  step();
  near(positions(r)[0], [0, 0, 0]);
  a.transform.position.x = 4;
  step();
  near(positions(r)[0], [1, 0, 0]);

  b.transform.position.x = 20;
  c.inertiaReference = b;
  c.teleport();
  near(positions(r)[0], [1, 0, 0]);
  b.transform.position.x = 22;
  c.teleport();
  near(positions(r)[0], [3, 0, 0]);
  b.destroy();
  c.teleport();
  step();
  near(positions(r)[0], [3, 0, 0]);
});

it("reads sleeping cloth, tracks its reference without waking, and wakes on teleport", () => {
  const eye = root.createChild();
  eye.transform.position.z = 5;
  const camera = eye.addComponent(Camera);
  camera.isOrthographic = true;
  camera.orthographicSize = 2;
  const owner = root.createChild();
  const r = owner.addComponent(MeshRenderer);
  r.setMaterial(new UnlitMaterial(engine));
  const c = fabric(r, mesh());
  c.sleepWhenCulled = true;
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const tick = () => {
    now += 1000 / 60;
    engine.update();
  };
  try {
    tick();
    eye.transform.position.x = 12;
    tick();
    tick();
    tick();
    expect(r.isCulled).toBe(true);
    const primitive = r["_overridePrimitive"]!;
    const stream = primitive.vertexBufferBindings[primitive._vertexElementMap.POSITION.bindingIndex]!.buffer;
    const upload = vi.spyOn(stream, "setData");
    const before = new Float32Array(9);
    const point = new Vector3();
    expect(c.readVertices(before)).toBe(3);
    expect(c.readVertex(0, point)).toBe(true);
    expect(point).toEqual(positions(r)[0]);
    owner.transform.position.x = 1;
    tick();
    expect(upload).toHaveBeenCalledTimes(0);
    const sleeping = new Float32Array(9);
    expect(c.readVertices(sleeping)).toBe(3);
    expect(sleeping).toEqual(before);

    owner.transform.position.x = 2;
    c.teleport();
    near(positions(r)[0], [1, 0, 0]);
    expect(r.bounds.min.x).toBeCloseTo(1, 5);
    expect(upload).toHaveBeenCalledTimes(1);
    tick();
    expect(upload).toHaveBeenCalledTimes(2);
    tick();
    expect(upload).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});
it("reconstructs overhang and both shells under mirrored non-uniform scale and releases proxy references", () => {
  const r = root.addComponent(MeshRenderer);
  const c = fabric(
    r,
    mesh([
      [1.5, 0, 0.2],
      [1.5, 0, -0.2],
      [0, 0, 0]
    ])
  );
  const proxy = mesh();
  root.transform.setScale(-2, 3, 4);
  c.proxyMesh = proxy;
  expect(proxy.refCount).toBe(1);
  step();
  near(positions(r)[0], [-3, 0, 0.8]);
  near(positions(r)[1], [-3, 0, -0.8]);
  expect(r.bounds.min.z).toBeCloseTo(-0.8);
  c.destroy();
  expect(proxy.refCount).toBe(0);
});

it("supports tapered bone endpoints with local offsets and independent mirrored scales", () => {
  const start = root.createChild();
  start.transform.setScale(-2, 3, 4);
  const end = root.createChild();
  end.transform.setPosition(-1, 4, 0);
  end.transform.setScale(1, -2, 3);
  const capsule = start.addComponent(ClothCapsuleCollider);
  capsule.offset.set(0.5, 0, 0);
  capsule.endEntity = end;
  capsule.endOffset = new Vector3(0, -0.5, 0);
  capsule.radius = 0.2;
  capsule.endRadius = 0.4;
  capsule.friction = 0;
  const r = root.addComponent(MeshRenderer);
  const c = fabric(
    r,
    mesh([
      [-1, -0.76, 0],
      [-1, 6.16, 0],
      [10, 10, 0]
    ])
  );
  c.collisionMargin = 0;
  c.colliders = [capsule];
  step();
  near(positions(r)[0], [-1, -0.8, 0]);
  near(positions(r)[1], [-1, 6.2, 0]);
  const sample = sampledCapsule(c);
  near(new Vector3().copyFromArray(sample, 10), [-1, 2.5, 0]);
  near(new Vector3().copyFromArray(sample, 17), [0.8, 1.2, 2.5]);

  end.transform.setPosition(-1, -1, 0);
  c.reset();
  step();
  expect(sampledCapsule(c)[19]).toBe(0);
  near(positions(r)[0], [-1, -1.2, 0]);
});

it("keeps a shared capsule's roll continuous in each cloth's sampled frame", () => {
  const capsule = root.createChild().addComponent(ClothCapsuleCollider);
  const end = root.createChild();
  capsule.endEntity = end;
  const render = mesh();
  const bind = () => {
    const owner = root.createChild();
    owner.transform.position.x = 20;
    const c = fabric(owner.addComponent(MeshRenderer), render);
    c.colliders = [capsule];
    return c;
  };
  const a = bind();
  const orientation = (c: Cloth) => new Quaternion().copyFromArray(sampledCapsule(c), 13);
  // Transport one frame around three orthogonal directions before binding the second cloth.
  for (const axis of [
    [0, 1, 0],
    [1, 0, 0],
    [0, 0, 1],
    [0, 1, 0]
  ]) {
    end.transform.setPosition(axis[0], axis[1], axis[2]);
    step();
  }
  const b = bind();
  step();
  expect(Math.abs(Quaternion.dot(orientation(a), orientation(b)))).toBeLessThan(0.9);
  for (const degrees of [90, 170, 179, 181, 190]) {
    const theta = (degrees * Math.PI) / 180;
    const old = [orientation(a), orientation(b)];
    end.transform.setPosition(Math.sin(theta), Math.cos(theta), 0);
    step();
    [a, b].forEach((cloth, i) => {
      const q = orientation(cloth);
      const axis = new Vector3();
      Vector3.transformByQuat(new Vector3(0, 1, 0), q, axis);
      near(axis, [Math.sin(theta), Math.cos(theta), 0]);
      if (degrees >= 179) expect(Math.abs(Quaternion.dot(q, old[i]))).toBeGreaterThan(0.99);
    });
  }
  end.transform.position.scale(-1);
  step();
  const reversed = orientation(a);
  const axis = new Vector3();
  Vector3.transformByQuat(new Vector3(0, 1, 0), reversed, axis);
  near(axis, [end.transform.position.x, end.transform.position.y, end.transform.position.z]);
  step();
  expect(Math.abs(Quaternion.dot(reversed, orientation(a)))).toBeCloseTo(1, 6);
});

it("snaps collider history on endpoint changes and clones the binding and offset independently", () => {
  const start = root.createChild();
  const capsule = start.addComponent(ClothCapsuleCollider);
  const end = start.createChild("end");
  end.transform.position.y = 2;
  capsule.endEntity = end;
  capsule.endOffset = new Vector3(0, 0.5, 0);
  const cloned = start.clone();
  root.addChild(cloned);
  const copy = cloned.getComponent(ClothCapsuleCollider)!;
  expect(copy.endEntity).toBe(cloned.findByName("end"));
  expect(copy.endOffset).toEqual(capsule.endOffset);
  copy.endOffset.y = 1;
  expect(capsule.endOffset.y).toBe(0.5);

  const r = root.addComponent(MeshRenderer);
  const c = fabric(r, mesh());
  c.colliders = [capsule];
  step();
  end.transform.position.y = 3;
  step(0);
  const moving = sampledCapsule(c);
  expect(moving.slice(0, 10)).not.toEqual(moving.slice(10));
  const snap = () => {
    step(0);
    const sample = sampledCapsule(c);
    expect(sample.slice(0, 10)).toEqual(sample.slice(10));
    return sample[19];
  };
  const next = start.createChild();
  next.transform.position.y = -5;
  capsule.endEntity = next;
  expect(snap()).toBe(2.25);
  capsule.endEntity = null;
  expect(snap()).toBe(0.5);
  capsule.endEntity = end;
  expect(snap()).toBe(1.75);
  end.destroy();
  expect(snap()).toBe(0.5);
  capsule.destroy();
  expect(capsule.endEntity).toBeNull();
});
it("skins released proxy joint streams with separate coincident particles for distinct bones", () => {
  const r = root.addComponent(SkinnedMeshRenderer);
  const points = [...xyz, ...xyz];
  const c = fabric(
    r,
    mesh([
      [0, 0, 0.1],
      [1, 0, 0.1],
      [0, 1, 0.1]
    ])
  );
  c.proxyMesh = mesh(points, [0, 0, 0, 1, 1, 1]);
  const a = root.createChild(),
    b = root.createChild();
  const skin = new Skin("cape");
  skin.bones = [a, b];
  skin.inverseBindMatrices = [new Matrix(), new Matrix()];
  skin.rootBone = a;
  r.skin = skin;
  const values = [0, 0, 0, Infinity, Infinity, Infinity];
  c.setSkinnedConstraints({ maxDistances: values });
  values.fill(Infinity);
  step();
  a.transform.position.z = 2;
  b.transform.position.z = -3;
  step();
  near(positions(r)[0], [0, 0, 2.1]);
  expect(r.bounds.min.z).toBeCloseTo(2.1);
});
it("rejects conflicting welded targets and blend shapes on either mesh", () => {
  const r = root.addComponent(SkinnedMeshRenderer);
  const m = mesh([...xyz, ...xyz], [0, 0, 0, 0, 0, 0]);
  const c = fabric(r, m);
  c.setSkinnedConstraints({ maxDistances: [0, 1, 1, 1, 1, 1] });
  expect(() => step()).toThrow(/vertices 0 and 3/);
  c.setSkinnedConstraints(null);
  const proxy = mesh();
  proxy.addBlendShape(new BlendShape("face"));
  c.proxyMesh = proxy;
  expect(() => step()).toThrow("Cloth does not support ModelMesh with BlendShapes.");
  c.proxyMesh = null;
  m.addBlendShape(new BlendShape("face"));
  expect(() => step()).toThrow("Cloth does not support ModelMesh with BlendShapes.");
});
it("loads prefab references and independent cloth configurations for two instances", async () => {
  const manager = engine.resourceManager,
    render = mesh(),
    proxy = mesh();
  manager._objectPool["cape-render.mesh"] = render;
  manager._objectPool["cape-proxy.mesh"] = proxy;
  const component = (entity: number, type: string, index = 0) => ({ $component: { entity: [entity], type, index } });
  const file = {
    version: "2.0",
    root: 0,
    refs: [{ url: "cape-render.mesh" }, { url: "cape-proxy.mesh" }],
    entities: [
      { name: "cape", children: [1], components: [0, 1, 2] },
      { name: "driver", components: [3, 4] }
    ],
    components: [
      { type: "MeshRenderer" },
      { type: "MeshRenderer", props: { mesh: { $ref: 0 } } },
      {
        type: "Cloth",
        props: {
          solverFrequency: 100,
          renderer: component(0, "MeshRenderer", 1),
          proxyMesh: { $ref: 1 },
          colliders: [component(1, "ClothBoxCollider"), component(1, "ClothCapsuleCollider")],
          inertiaReference: { $entity: [1] }
        },
        calls: [
          { method: "setPins", args: [[{ vertex: 0, target: { $entity: [1] } }]] },
          {
            method: "setSkinnedConstraints",
            args: [{ maxDistances: [{ $number: "Infinity" }, { $number: "Infinity" }, { $number: "Infinity" }] }]
          }
        ]
      },
      { type: "ClothBoxCollider" },
      {
        type: "ClothCapsuleCollider",
        props: { endEntity: { $entity: [0] }, endOffset: { x: 0, y: 0.2, z: 0 } }
      }
    ]
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  try {
    const prefab = await manager.load<PrefabResource>({ url, type: AssetType.Prefab });
    const instances = [prefab.instantiate(), prefab.instantiate()];
    const components = instances.map((instance) => {
      root.addChild(instance);
      const c = instance.getComponent(Cloth)!,
        child = instance.findByName("driver")!;
      expect(c.renderer).toBe(instance.getComponents(MeshRenderer, [])[1]);
      expect(c.proxyMesh).toBe(proxy);
      expect(c.inertiaReference).toBe(child);
      expect(c.colliders[0]).toBe(child.getComponent(ClothBoxCollider));
      const capsule = child.getComponent(ClothCapsuleCollider)!;
      expect(c.colliders[1]).toBe(capsule);
      expect(capsule.endEntity).toBe(instance);
      near(capsule.endOffset, [0, 0.2, 0]);
      return c;
    });
    expect([render.refCount, proxy.refCount]).toEqual([2, 2]);
    const capsule = (i: number) => components[i].colliders[1] as ClothCapsuleCollider;
    capsule(0).endOffset.y = 0.4;
    expect(capsule(1).endOffset.y).toBe(0.2);
    step();
    components[0].inertiaReference!.transform.position.x = 2;
    step();
    expect(positions(components[0].renderer!)[0].x).toBe(2);
    expect(positions(components[1].renderer!)[0].x).toBe(0);
    for (const instance of instances) instance.destroy();
    expect([prefab.refCount, render.refCount, proxy.refCount]).toEqual([0, 0, 0]);
    prefab.destroy();
  } finally {
    URL.revokeObjectURL(url);
    delete manager._objectPool["cape-render.mesh"];
    delete manager._objectPool["cape-proxy.mesh"];
  }
});

for (const actor of [StaticCollider, DynamicCollider]) {
  for (const Type of [SphereColliderShape, CapsuleColliderShape, BoxColliderShape, PlaneColliderShape]) {
    it(`projects to the PhysX ray hit for ${actor.name} / ${Type.name} under mirrored scale`, () => {
      const owner = root.createChild();
      owner.transform.setScale(-2, 3, 4);
      const collider = owner.addComponent(actor);
      if (collider instanceof DynamicCollider) collider.isKinematic = true;
      const shape = new Type();
      shape.position.x = 1;
      if (shape instanceof CapsuleColliderShape) {
        shape.upAxis = 0;
        shape.rotation.z = 90;
      }
      if (shape instanceof BoxColliderShape) shape.rotation.z = 90;
      collider.addShape(shape);
      collider._onUpdate();
      const hit = new HitResult();
      const ray = new Ray(new Vector3(2, 12, 0), new Vector3(0, -1, 0));
      expect(engine.sceneManager.activeScene!.physics.raycast(ray, hit)).toBe(true);
      expect(hit.shape).toBe(shape);
      const r = root.createChild().addComponent(MeshRenderer);
      const c = fabric(r, mesh([[2, hit.point.y - 0.03, 0]]));
      c.collisionMargin = 0;
      c.colliders = [collider];
      step();
      near(positions(r)[0], [2, hit.point.y, 0]);
    });
  }
}
it("drops tangential motion history when a shape changes owner, moves slots or returns from trigger mode", () => {
  const one = root.createChild().addComponent(StaticCollider),
    two = root.createChild().addComponent(StaticCollider);
  const a = new PlaneColliderShape(),
    b = new PlaneColliderShape();
  one.addShape(a);
  one.addShape(b);
  const r = root.createChild().addComponent(MeshRenderer),
    c = fabric(r, mesh([[0, -1, 0]]));
  c.collisionMargin = 0;
  c.colliders = [one, two];
  step();
  const check = () => {
    step(0.001);
    const session = c["_session"]!;
    const floats = session.instance.acquireViews().colliders;
    const n = session.colliderOwners.length;
    for (let i = 0, p = 2; i < n; i++, p += 22)
      expect([...floats.slice(p, p + 10)]).toEqual([...floats.slice(p + 10, p + 20)]);
    return n;
  };
  two.entity.transform.position.x = 5;
  two.addShape(a);
  expect(check()).toBe(2);
  b.isTrigger = true;
  expect(check()).toBe(1);
  one.entity.transform.position.x = -3;
  b.isTrigger = false;
  expect(check()).toBe(2);
  c.colliders = [two, one];
  expect(check()).toBe(2);
});

it.each([false, true])("requires explicit pin offsets only for singular targets (live %s)", (live) => {
  const r = root.addComponent(MeshRenderer);
  const c = fabric(r, mesh());
  const target = root.createChild();
  target.transform.setPosition(0, 2, 0);
  target.transform.setScale(1e-7, 1e-7, 1e-7);
  const flat = root.createChild();
  flat.transform.setScale(0, 1, 1);
  const child = flat.createChild();
  flat.transform.setRotation(10, 15, 50);
  child.transform.setRotation(-7, 60, 0);
  if (live) step();
  c.setPins([{ vertex: 1, target }]);
  expect(() => c.setPins([{ vertex: 1, target: live ? child : flat }])).toThrow(/localPosition/);
  target.transform.position.y += 0.5;
  step();
  near(positions(r)[1], [1, 0.5, 0]);
  flat.transform.setRotation(0, 0, 0);
  c.setPins([{ vertex: 1, target: flat, localPosition: new Vector3(0, 1, 0) }]);
  step();
  near(positions(r)[1], [0, 1, 0]);
});

it.each([
  [false, true],
  [true, true],
  [true, false]
])("preserves motion across backstop changes (proxy %s, weld %s)", (proxy, weld) => {
  const m = mesh([...xyz, [1, 0, 0], [1, 1, 0], [0, 1, 0]], [0, 0, 0, 0, 0, 0]);
  const r = root.addComponent(SkinnedMeshRenderer);
  const render = proxy ? mesh() : m;
  const c = fabric(r, render);
  if (proxy) c.proxyMesh = m;
  c.weldVertices = weld;
  const skin = new Skin("backstop");
  skin.bones = [root.createChild()];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.gravity.y = -10;
  c.damping = 0;
  step();
  const { buffer, stride } = m.vertexBufferBindings[0]!;
  const reads = vi.spyOn(buffer, "getData");
  const renderReads = proxy && vi.spyOn(render.vertexBufferBindings[0]!.buffer, "getData");
  const config = { backstopRadii: [0.01, 0, 0, 0, 0, 0], backstopDistances: [5, 0, 0, 0, 0, 0] };
  c.setSkinnedConstraints(config);
  step();
  near(positions(r)[0], [0, -0.003, 0]);
  c.setSkinnedConstraints(null);
  step();
  near(positions(r)[0], [0, -0.006, 0]);
  expect(c.particleCount).toBe(weld ? 4 : 6);
  expect(reads).toHaveBeenCalledTimes(1); // Only enabling needs to read the normal stream.
  reads.mockRestore();
  if (renderReads) {
    // A new hard seam splits the proxy but leaves its render mesh unchanged.
    buffer.setData(Float32Array.of(1, 0, 0), 3 * stride + m.getVertexElement(VertexAttribute.Normal)!.offset);
    c.setSkinnedConstraints(config);
    expect(c.particleCount).toBe(weld ? 5 : 6);
    expect(renderReads).not.toHaveBeenCalled();
    renderReads.mockRestore();
  }
});

it("clamps a moving weighted bone target and excludes its backstop in world space", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh([[0, 0, 0]], [0]));
  const bone = root.createChild();
  const skin = new Skin("target");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.setSkinnedConstraints({ maxDistances: [0.25] });
  step();
  bone.transform.position.x = 2;
  step();
  near(positions(r)[0], [1.75, 0, 0]);
  bone.transform.setPosition(0, 0, 0);
  bone.transform.setRotation(0, 90, 0);
  c.setSkinnedConstraints({ backstopRadii: [1] });
  c.reset();
  c.gravity.x = -1000;
  step();
  near(positions(r)[0], [0, 0, 0]);
});
it("shares one mesh read across prepared and live cloths without sharing particle data", () => {
  const m = mesh();
  const reads = vi.spyOn(m.vertexBufferBindings[0]!.buffer, "getData");
  const bind = () => fabric(root.createChild().addComponent(MeshRenderer), m);
  const a = bind();
  const b = bind();
  a.setPins([{ vertex: 0 }]);
  expect(b.particleCount).toBe(3);
  step();
  a.entity.destroy();
  const c = bind();
  b.gravity.y = -10;
  step();
  expect(reads).toHaveBeenCalledTimes(1);
  const p = new Vector3();
  expect(b.readVertex(0, p)).toBe(true);
  expect(p.y).toBeLessThan(0);
  expect(c.readVertex(0, p)).toBe(true);
  near(p, [0, 0, 0]);
  b.entity.destroy();
  c.entity.destroy();
  expect(bind().particleCount).toBe(3);
  expect(reads).toHaveBeenCalledTimes(2);
  reads.mockRestore();
});

it("keeps simulating when only a separate proxy's texture coordinates change", () => {
  const proxy = PrimitiveMesh.createPlane(engine, 2, 2, { keepMeshData: true });
  const c = fabric(root.addComponent(MeshRenderer), PrimitiveMesh.createPlane(engine, 2, 2));
  c.proxyMesh = proxy;
  c.gravity.y = -10;
  step();
  const p = new Vector3();
  expect(c.readVertex(0, p)).toBe(true);
  const y = p.y;
  const uv = proxy.getUVs()!;
  uv[0].x += 0.5;
  proxy.setUVs(uv);
  proxy.uploadData(false);
  step();
  expect(c.readVertex(0, p)).toBe(true);
  expect(p.y).toBeLessThan(y);
});

it("keeps different welds of the same uploaded mesh separate", () => {
  const m = mesh([...xyz, [0, 0, 0], [0, -1, 0], [-1, 0, 0]], [0, 0, 0, 1, 0, 0]);
  const plain = fabric(root.createChild().addComponent(MeshRenderer), m);
  const skinned = fabric(root.createChild().addComponent(SkinnedMeshRenderer), m);
  step();
  expect(plain.particleCount).toBe(5);
  expect(skinned.particleCount).toBe(6);
  expect(skinned.setVertexPosition(5, new Vector3(-2, 0, 0))).toBe(true);
});

it("uses rigid skinned targets as tether sources and gives explicit pins precedence", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("tether");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.stretchCompliance = 1000;
  c.tetherSlack = 0;
  c.setSkinnedConstraints({ maxDistances: [0, Infinity, Infinity] });
  step();
  bone.transform.position.x = 5;
  step();
  const [a, b] = positions(r);
  near(a, [5, 0, 0]);
  expect(Vector3.distance(a, b)).toBeCloseTo(1, 4);
  c.setPins([{ vertex: 0, localPosition: new Vector3(2, 0, 0) }]);
  step();
  near(positions(r)[0], [2, 0, 0]);
});

it("reconstructs independent tangent directions across a proxy-bound UV seam", () => {
  const m = new ModelMesh(engine);
  const points = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0]
  ];
  m.setPositions(points.map(([x, y, z]) => new Vector3(x, y, z)));
  m.setUVs(
    [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 0],
      [0, 0],
      [0, 1]
    ].map(([u, v]) => new Vector2(u, v))
  );
  m.setTangents(points.map(() => new Vector4(1, 0, 0, 1)));
  m.addSubMesh(0, 6);
  m.uploadData(true);
  const r = root.addComponent(MeshRenderer),
    c = fabric(r, m);
  c.proxyMesh = mesh();
  step();
  const primitive = r["_overridePrimitive"]!;
  const vbo = primitive.vertexBufferBindings[primitive._vertexElementMap.POSITION.bindingIndex]!.buffer;
  const stream = new Float32Array(60);
  vbo.getData(stream);
  expect([...stream.slice(10, 16)]).toEqual([...stream.slice(30, 36)]);
  near(new Vector3().copyFromArray(stream, 16), [1, 0, 0]);
  near(new Vector3().copyFromArray(stream, 36), [0, -1, 0]);
});

it("advances explicit pins, rigid skin targets and collider history by the consumed fraction", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("history");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  const anchor = root.createChild(),
    box = root.createChild().addComponent(ClothBoxCollider);
  box.entity.transform.position.y = -10;
  c.setPins([{ vertex: 0, target: anchor }]);
  c.setSkinnedConstraints({ maxDistances: [0, 0, Infinity] });
  c.colliders = [box];
  step();
  anchor.transform.position.x = 3;
  bone.transform.position.x = 6;
  box.entity.transform.position.x = 9;
  step(0.005);
  step(0.01);
  near(positions(r)[0], [2, 0, 0]);
  near(positions(r)[1], [5, 0, 0]);
  expect(c["_session"]!.instance.acquireViews().colliders[2]).toBeCloseTo(6);
  step(0.005);
  near(positions(r)[0], [3, 0, 0]);
  near(positions(r)[1], [7, 0, 0]);
});

it("skins backstop normals by the weighted inverse transpose, including a missing bone's inverse bind", () => {
  const m = new ModelMesh(engine);
  m.setPositions([new Vector3()]);
  m.setNormals([new Vector3(Math.SQRT1_2, Math.SQRT1_2, 0)]);
  m.setBoneIndices([new Vector4(0, 1, 0, 0)]);
  m.setBoneWeights([new Vector4(0.5, 0.5, 0, 0)]);
  m.addSubMesh(0, 1);
  m.uploadData(true);
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, m);
  const bone = root.createChild(),
    skin = new Skin("scaled");
  bone.transform.setScale(3, 1, 1);
  skin.bones = [bone, null!];
  skin.inverseBindMatrices = [new Matrix(), new Matrix()];
  r.skin = skin;
  c.setSkinnedConstraints({ backstopRadii: [1] });
  step();
  // M is diag(2,1,1), so the (1,1,0) normal transforms to (1,2,0).
  c.gravity.set(-500, -1000, 0);
  step();
  near(positions(r)[0], [0, 0, 0]);
});
it("falls back to world space safely when inertiaReference is destroyed mid-simulation", () => {
  const r = root.addComponent(MeshRenderer),
    c = fabric(r, mesh());
  const ref = root.createChild();
  c.inertiaReference = ref;
  c.inertiaScale = 0;
  step();
  ref.transform.position.x = 2;
  step();
  near(positions(r)[0], [2, 0, 0]);
  ref.destroy();
  expect(() => step()).not.toThrow();
  near(positions(r)[0], [2, 0, 0]);
});
it("spawns and resets skinned cloth at the current bone pose without catapulting from the renderer origin", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("offset");
  bone.transform.position.x = 5;
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.setSkinnedConstraints({ maxDistances: [0, 2, 2] });
  step();
  near(positions(r)[0], [5, 0, 0]);
  near(positions(r)[1], [6, 0, 0]);
  c.gravity.y = -50;
  step();
  expect(positions(r)[1].y).toBeLessThan(0);
  c.gravity.y = 0;
  bone.transform.position.x = 8;
  c.reset();
  near(positions(r)[0], [8, 0, 0]);
  near(positions(r)[1], [9, 0, 0]);
  step();
  near(positions(r)[1], [9, 0, 0]);
});

it("blends unconstrained skinned vertices when blendWeight < 1 and stays sparse at blendWeight === 1", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("blend");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.gravity.set(0, 0, 0);
  c.damping = 0;
  c.setSkinnedConstraints({ maxDistances: [0, 2, Infinity] });
  c.blendWeight = 0;
  step();
  expect(c["_session"]!.targets.length).toBe(3);
  bone.transform.position.x = 0.2;
  step();
  const atZero = positions(r);
  expect(atZero[0].x).toBeCloseTo(0.2, 4);
  expect(atZero[1].x).toBeCloseTo(1.2, 4);
  expect(atZero[2].x).toBeCloseTo(0.2, 4);

  // Switching to blendWeight === 1 drops back to sparse constrained targets only.
  c.blendWeight = 1;
  step();
  expect(c["_session"]!.targets.length).toBe(2);

  // Switching back to intermediate blendWeight expands targets on demand and blends the free vertex smoothly.
  c.blendWeight = 0.5;
  bone.transform.position.x = 0.6;
  step();
  expect(c["_session"]!.targets.length).toBe(3);
  const atHalf = positions(r);
  expect(atHalf[2].x).toBeGreaterThan(0.35);
  expect(atHalf[2].x).toBeLessThan(0.61);
});

it("applies same-frame addImpulse immediately after releasing pins or rigid skinned constraints", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("impulse");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.gravity.set(0, 0, 0);
  c.damping = 0;
  c.surfaceDensity = 6;
  c.solverFrequency = 240;
  c.setPins([{ vertex: 0, weight: 1 }]);
  c.setSkinnedConstraints({ maxDistances: [Infinity, 0, Infinity] });
  step(1 / 240);

  // Release both the pin on vertex 0 and the rigid skinned constraint on vertex 1, then apply impulse same frame.
  c.setPins([]);
  c.setSkinnedConstraints(null);
  c.addImpulse(new Vector3(1, 0, 0));
  step(1 / 240);
  const pts = positions(r);
  expect(pts[0].x).toBeCloseTo(1 / 240, 4);
  expect(pts[1].x - 1).toBeCloseTo(1 / 240, 4);
});

it("does not freeze soft-pinned vertices when blendWeight < 1 and keeps pin precedence at blendWeight === 1", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("soft-pin-blend");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.damping = 0;
  c.setPins([
    { vertex: 0, weight: 1 },
    { vertex: 1, weight: 0.5 }
  ]);
  c.setSkinnedConstraints({ maxDistances: [Infinity, 0.01, Infinity] });
  c.blendWeight = 0;
  step();

  bone.transform.position.x = 0.5;
  step();
  const atZero = positions(r);
  expect(atZero[0].x).toBeCloseTo(0, 4);
  expect(atZero[1].x).toBeCloseTo(1.5, 4);
  expect(atZero[2].x).toBeCloseTo(0.5, 4);

  c.blendWeight = 1;
  bone.transform.position.x = 0.2;
  step();
  expect(c["_session"]!.targets.length).toBe(0);

  bone.transform.position.x = 1.5;
  step();
  expect(positions(r)[1].x).toBeLessThan(1.1);
});

it("keeps the last valid constraints when a rejected edit is followed by blend expansion", () => {
  const r = root.addComponent(SkinnedMeshRenderer);
  const c = fabric(r, mesh(xyz, [0, 0, 0]));
  const skin = new Skin("constraints");
  const bone = root.createChild();
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.setSkinnedConstraints({ maxDistances: [0, Infinity, Infinity] });
  step();
  expect(() => c.setSkinnedConstraints({ maxDistances: [-1, Infinity, Infinity], backstopRadii: [0, 0, 1] })).toThrow(
    /Invalid cloth constraint/
  );
  bone.transform.position.x = 0.25;
  c.blendWeight = 0.5;
  step();
  near(positions(r)[0], [0.25, 0, 0]);
});

it.each([
  [false, false, false],
  [false, true, false],
  [true, false, true],
  [true, true, false]
])(
  "keeps Local anchors aligned on partial blend expansion (follow %s, constrained %s, late pin %s)",
  (follow, constrained, latePin) => {
    const reference = root.createChild();
    const r = root.addComponent(SkinnedMeshRenderer);
    const c = fabric(r, mesh(xyz, [0, 0, 0]));
    const skin = new Skin("local");
    const bone = (follow ? reference : root).createChild();
    skin.bones = [bone];
    skin.inverseBindMatrices = [new Matrix()];
    r.skin = skin;
    c.simulationSpace = ClothSimulationSpace.Local;
    c.inertiaReference = reference;
    const pins = [{ vertex: 1, target: bone, localPosition: new Vector3(1, 0, 0) }];
    if (!latePin) c.setPins(pins);
    if (constrained) c.setSkinnedConstraints({ maxDistances: [0, Infinity, Infinity] });
    step();
    reference.transform.position.x = 0.06;
    step(0.005);
    reference.transform.position.x = 0.12;
    if (latePin) c.setPins(pins);
    const animation = constrained ? 0.03 : 0;
    bone.transform.position.x = animation;
    c.blendWeight = 0;
    step(0.01);
    const check = (x: number) => {
      const [rigid, pin, added] = positions(r);
      near(rigid, [x, 0, 0]);
      near(pin, [1 + x, 0, 0]);
      near(added, [x, 1, 0]);
    };
    check(animation + (follow ? 0.08 : 0));
    c.setPins(pins);
    step();
    check(animation + (follow ? 0.12 * (1 - 1 / 9) : 0));
  }
);

it("snaps all targets uniformly when switching blendWeight from 1 to < 1 on a partial frame", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("blend-time-sync");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.solverFrequency = 240;
  c.damping = 0;
  c.setSkinnedConstraints({ maxDistances: [0, 2, Infinity] });
  c.blendWeight = 1;
  step(1 / 60);

  bone.transform.position.x = 0.8;
  c.blendWeight = 0;
  step(0.016);
  const p1 = positions(r);
  expect(p1[0].x).toBeCloseTo(0.8, 4);
  expect(p1[1].x - 1).toBeCloseTo(0.8, 4);
  expect(p1[2].x).toBeCloseTo(0.8, 4);
  expect(Math.abs(p1[0].x - p1[2].x)).toBeLessThan(1e-4);

  bone.transform.position.x = 1.6;
  step(0.016);
  const p2 = positions(r);
  expect(p2[0].x).toBeGreaterThan(1.3);
  expect(p2[0].x).toBeLessThan(1.59);
  expect(Math.abs(p2[0].x - p2[2].x)).toBeLessThan(1e-4);
  expect(Math.abs(p2[1].x - 1 - p2[0].x)).toBeLessThan(1e-4);
});

it.each([false, true])("uses cooked rest area for total mass until reset (skinned %s)", (skinned) => {
  const r = skinned ? root.addComponent(SkinnedMeshRenderer) : root.addComponent(MeshRenderer);
  const c = fabric(r, mesh(xyz, skinned ? [0, 0, 0] : undefined));
  const rest = skinned ? root.createChild() : root;
  if (r instanceof SkinnedMeshRenderer) {
    const skin = new Skin("mass");
    skin.bones = [rest];
    skin.inverseBindMatrices = [new Matrix()];
    r.skin = skin;
  }
  c.damping = 0;
  rest.transform.setScale(2, 2, 2);
  c.setTotalMass(3);
  expect(c.surfaceDensity).toBeCloseTo(1.5);
  step();
  rest.transform.setScale(1, 1, 1);
  c.setTotalMass(3);
  c.addImpulse(new Vector3(0, 0, 1));
  step();
  expect(positions(r)[0].z).toBeCloseTo(0.01, 5);
  c.reset();
  c.setTotalMass(3);
  expect(c.surfaceDensity).toBeCloseTo(6);
});

it("syncs same-frame setTotalMass and solverFrequency before addImpulse", () => {
  const r = root.addComponent(MeshRenderer),
    c = fabric(r, mesh());
  c.solverFrequency = 240;
  c.damping = 0;
  c.setTotalMass(3);
  step(1 / 240);

  c.setTotalMass(30);
  c.addImpulse(new Vector3(10, 0, 0));
  step(1 / 240);
  expect(positions(r)[0].x).toBeCloseTo(1 / 240, 4);

  c.solverFrequency = 120;
  c.addImpulse(new Vector3(10, 0, 0));
  step(1 / 120);
  expect(positions(r)[0].x).toBeCloseTo(1 / 240 + 2 / 120, 4);
});

it("keeps hard pins aligned with skinned targets on 1 -> 0 blend transition and preserves history when no slots are added", () => {
  const setup = (maxDistances: number[]) => {
    const child = root.createChild();
    const r = child.addComponent(SkinnedMeshRenderer),
      c = fabric(r, mesh(xyz, [0, 0, 0]));
    const bone = child.createChild(),
      skin = new Skin("pin-target-blend");
    skin.bones = [bone];
    skin.inverseBindMatrices = [new Matrix()];
    r.skin = skin;
    c.solverFrequency = 240;
    c.damping = 0;
    c.setPins([{ vertex: 0, weight: 1, target: bone }]);
    c.setSkinnedConstraints({ maxDistances });
    c.blendWeight = 1;
    step(1 / 60);
    return { r, c, bone };
  };

  // Sparse -> full expansion: both hard pin and targets snap together to current pose (0.032 m).
  const sparse = setup([Infinity, 0, Infinity]);
  sparse.bone.transform.position.x = 0.032;
  sparse.c.blendWeight = 0;
  step(0.016);
  const ps = positions(sparse.r);
  expect(ps[0].x).toBeCloseTo(0.032, 4);
  expect(ps[1].x - 1).toBeCloseTo(0.032, 4);
  expect(ps[2].x).toBeCloseTo(0.032, 4);

  // Already-full targets: no slots added, so pin and targets keep history and advance by consumed fraction (0.09375 m).
  const full = setup([Infinity, 0, 2]);
  full.bone.transform.position.x = 0.12;
  full.c.blendWeight = 0;
  step(0.016);
  const pf = positions(full.r);
  expect(pf[0].x).toBeCloseTo(0.09375, 4);
  expect(pf[1].x - 1).toBeCloseTo(0.09375, 4);
  expect(pf[2].x).toBeCloseTo(0.09375, 4);
});

it("sleeps stationary skinned cloth at blendWeight = 0 with zero GPU uploads and wakes immediately on bone motion", () => {
  const r = root.addComponent(SkinnedMeshRenderer),
    c = fabric(r, mesh(xyz, [0, 0, 0]));
  const bone = root.createChild(),
    skin = new Skin("zero-blend-sleep");
  skin.bones = [bone];
  skin.inverseBindMatrices = [new Matrix()];
  r.skin = skin;
  c.solverFrequency = 240;
  c.sleepThreshold = 0.1;
  c.blendWeight = 0;
  for (let i = 0; i < 30; i++) step(1 / 60);
  expect(c.isSleeping).toBe(true);

  const gpuBuf = c["_session"]!.resource;
  const uploadSpy = vi.spyOn(gpuBuf, "setData");
  for (let i = 0; i < 15; i++) step(1 / 60);
  expect(c.isSleeping).toBe(true);
  expect(uploadSpy).toHaveBeenCalledTimes(0);

  bone.transform.position.x = 0.25;
  step(1 / 60);
  expect(c.isSleeping).toBe(false);
  expect(uploadSpy).toHaveBeenCalledTimes(1);
  expect(positions(r)[0].x).toBeCloseTo(0.25, 4);
  expect(positions(r)[1].x).toBeCloseTo(1.25, 4);
});
