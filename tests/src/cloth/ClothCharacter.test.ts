import {
  AssetType,
  BlendShape,
  BoxColliderShape,
  CapsuleColliderShape,
  DynamicCollider,
  Entity,
  HitResult,
  Matrix,
  MeshRenderer,
  ModelMesh,
  PlaneColliderShape,
  PrefabResource,
  Ray,
  Skin,
  SkinnedMeshRenderer,
  SphereColliderShape,
  StaticCollider,
  Vector2,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { Cloth, ClothBoxCollider, ClothRuntime, ClothWindZone, ClothWindZoneMode } from "@galacean/engine-cloth";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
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
  const surface = cloth["_binding"]!;
  if (!("backend" in surface)) throw new Error("Expected a bound cloth surface.");
  const { words, addresses } = surface.backend["memory"].views;
  const base = addresses[1] >>> 2;
  return words.slice(base, base + surface.mesh.vertexCount * 4);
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
it("uses a directional zone's world forward, falloff and spherical radial flow", () => {
  const r = root.addComponent(MeshRenderer),
    c = fabric(r, mesh());
  const z = root.createChild().addComponent(ClothWindZone);
  c.drag = 1;
  c.windZones = [z];
  z.size.set(4, 4, 4);
  z.strength = 10;
  z.entity.transform.position.z = 1;
  z.falloff = 0.25;
  step();
  const full = positions(r)[0].z;
  expect(full).toBeLessThan(0);
  c.reset();
  z.falloff = 1;
  step();
  const half = positions(r)[0].z;
  expect(half).toBeLessThan(0);
  expect(half).toBeGreaterThan(full);
  c.reset();
  z.falloff = 2;
  step();
  expect(positions(r)[0].z).toBeCloseTo(half, 6);
  c.reset();
  z.entity.transform.position.set(1 / 3, 1 / 3, 0);
  step();
  expect(positions(r)[0].z).toBeCloseTo(full, 6);
  const radial = root.createChild().addComponent(ClothWindZone);
  radial.mode = ClothWindZoneMode.Spherical;
  radial.radius = 4;
  radial.strength = 10;
  radial.entity.transform.position.z = -1;
  c.windZones = [radial];
  c.reset();
  step();
  expect(positions(r)[0].z).toBeGreaterThan(0);
  for (const disabled of [true, false]) {
    radial.enabled = !disabled;
    radial.entity.transform.position.z = disabled ? -1 : -5;
    c.reset();
    step();
    expect(positions(r)[0].z).toBe(0);
  }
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
          windZones: [component(1, "ClothWindZone")],
          colliders: [component(1, "ClothBoxCollider")],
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
      { type: "ClothWindZone" },
      { type: "ClothBoxCollider" }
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
      expect(c.windZones[0]).toBe(child.getComponent(ClothWindZone));
      expect(c.colliders[0]).toBe(child.getComponent(ClothBoxCollider));
      return c;
    });
    expect([render.refCount, proxy.refCount]).toEqual([2, 2]);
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
    const { addresses, floats } = c["_binding"]["backend"]["memory"].views;
    const n = c["_binding"]["backend"]["colliderOwners"].length;
    for (let i = 0, p = (addresses[11] >>> 2) + 2; i < n; i++, p += 22)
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
  step();
  c.gravity.x = -1000;
  step();
  near(positions(r)[0], [0, 0, 0]);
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
  const { floats, addresses } = c["_binding"]["backend"]["memory"].views;
  expect(floats[(addresses[11] >>> 2) + 2]).toBeCloseTo(6);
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
