import {
  Buffer,
  BufferBindFlag,
  BufferMesh,
  BufferUsage,
  Camera,
  Color,
  Matrix,
  MeshRenderer,
  MeshTopology,
  ModelMesh,
  PrimitiveMesh,
  Scene,
  Skin,
  SkinnedMeshRenderer,
  Vector2,
  Vector3,
  Vector4,
  VertexAttribute,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import {
  Cloth,
  ClothRuntime,
  ClothPlaneCollider,
  ClothSphereCollider,
  ClothCapsuleCollider,
  ClothBoxCollider
} from "@galacean/engine-cloth";
import { bakeTopology } from "../../../packages/cloth/src/TopologyBaker";
import type { WasmClothBackend } from "../../../packages/cloth/src/WasmClothBackend";
import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";

let engine: HeadlessEngine;
let clock: number;
beforeAll(() => ClothRuntime.initialize());
beforeEach(async () => {
  clock = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  engine = await HeadlessEngine.create();
});
afterEach(() => {
  engine.destroy();
  vi.restoreAllMocks();
});

function tick() {
  clock += 1000 / 240;
  engine.update();
}
function entity() {
  return engine.sceneManager.activeScene!.createRootEntity();
}
function mesh(points: number[][], indices?: Uint8Array | Uint16Array | Uint32Array, topology = MeshTopology.Triangles) {
  const m = new ModelMesh(engine);
  m.setPositions(points.map(([x, y, z]) => new Vector3(x, y, z)));
  if (indices) m.setIndices(indices);
  m.uploadData(true);
  m.addSubMesh(0, indices?.length ?? points.length, topology);
  return m;
}
function cloth(m: ModelMesh) {
  const root = entity(),
    renderer = root.addComponent(MeshRenderer);
  renderer.mesh = m;
  const component = root.addComponent(Cloth);
  component.gravity.set(0, 0, 0);
  return { root, renderer, component };
}
function vertices(renderer: MeshRenderer) {
  const primitive = renderer["_overridePrimitive"]!;
  const slot = primitive._vertexElementMap.POSITION.bindingIndex;
  const buffer = primitive.vertexBufferBindings[slot]!.buffer;
  const result = new Float32Array(buffer.byteLength / 4);
  buffer.getData(result);
  return result;
}

it.each([false, true])("continues simulating without rendering support (active camera %s)", (withCamera) => {
  const { renderer, component } = cloth(
    mesh([
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0]
    ])
  );
  if (withCamera) {
    const camera = entity().addComponent(Camera);
    expect(camera.pixelViewport.width).toBeGreaterThan(0);
    expect(camera.pixelViewport.height).toBeGreaterThan(0);
  }
  component.gravity.y = -9.81;
  tick();
  const initial = vertices(renderer)[1];
  tick();
  tick();
  tick();
  expect(vertices(renderer)[1]).toBeLessThan(initial);
  expect(renderer._renderFrameCount).toBeUndefined();
});

it("welds UV seams, preserves hard normal groups and rejects competing welded anchors", () => {
  const m = new ModelMesh(engine);
  const points = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 0],
    [0, 0, 1],
    [1, 0, 0]
  ];
  m.setPositions(points.map(([x, y, z]) => new Vector3(x, y, z)));
  const diagonal = new Vector3(0, Math.SQRT1_2, Math.SQRT1_2);
  m.setNormals([
    diagonal,
    new Vector3(0, 0, 1),
    new Vector3(0, 0, 1),
    diagonal,
    new Vector3(0, 1, 0),
    new Vector3(0, 1, 0)
  ]);
  m.setUVs([
    new Vector2(0, 0),
    new Vector2(1, 0),
    new Vector2(0, 1),
    new Vector2(1, 1),
    new Vector2(0, 1),
    new Vector2(1, 0)
  ]);
  m.uploadData(true);
  m.addSubMesh(0, 6);
  const { component, renderer } = cloth(m);
  const anchor = entity();
  component.setPins([{ vertex: 0, target: anchor }]);
  tick();
  let v = vertices(renderer);
  expect(v[4]).toBeCloseTo(Math.SQRT1_2, 5);
  expect([...v.slice(3, 6)]).toEqual([...v.slice(21, 24)]);
  expect([...v.slice(9, 12)]).toEqual([0, 0, 1]);
  expect([...v.slice(33, 36)]).toEqual([0, 1, 0]);
  const rejected = entity();
  expect(() =>
    component.setPins([
      { vertex: 0, target: anchor },
      { vertex: 3, target: rejected }
    ])
  ).toThrow(/welded/);
  rejected.transform.position.x = 2;
  anchor.transform.position.x = 0.5;
  tick();
  v = vertices(renderer);
  expect(v[0]).toBeCloseTo(0.5, 5);
  expect([...v.slice(0, 3)]).toEqual([...v.slice(18, 21)]);
  component.enabled = false;
  component.enabled = true;
  tick();
  expect(vertices(renderer)[0]).toBeCloseTo(0.5, 5);
  component.weldVertices = false;
  tick();
  v = vertices(renderer);
  expect(v[23]).not.toBeCloseTo(v[5], 2);
  expect(v[0]).toBeCloseTo(0.5, 5);
  expect(v[18]).toBeCloseTo(0, 5);
});

it("sets total mass from welded, non-indexed simulation triangles", () => {
  const a = new Vector3(0, 0, 0);
  const b = new Vector3(1, 0, 0);
  const c = new Vector3(0, 1, 0);
  const d = new Vector3(1, 1, 0);
  const patch = new ModelMesh(engine);
  patch.setPositions([a, b, c, b, d, c]);
  const uvOrigin = new Vector2();
  const uvX = new Vector2(1, 0);
  const uvY = new Vector2(0, 1);
  patch.setUVs([uvOrigin, uvX, uvY, uvOrigin, uvY, uvX]);
  patch.addSubMesh(0, 6);
  patch.uploadData(true);
  const { component } = cloth(patch);
  expect(patch.vertexCount).toBe(6);
  expect(component.particleCount).toBe(4);
  component.setTotalMass(2);
  expect(component.surfaceDensity).toBe(2);
});

it("sets total mass from the selected proxy submesh even when the other faces share its vertices", () => {
  const proxy = mesh(
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ],
    new Uint16Array([0, 2, 1, 0, 1, 3, 2, 1, 2, 3])
  );
  proxy.subMesh!.count = 3;
  proxy.addSubMesh(3, 4, MeshTopology.TriangleFan);
  proxy.addSubMesh(7, 3);
  const { component } = cloth(PrimitiveMesh.createPlane(engine, 4, 4));
  component.proxyMesh = proxy;
  component.subMeshIndex = 1;
  component.setTotalMass(2);
  expect(component.surfaceDensity).toBe(2);
});

it.each([false, true])("applies impulses with the selected submesh mass (sheared proxy %s)", (shearedProxy) => {
  const points = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0]
  ];
  const reference = cloth(mesh(points)).component;
  const joined = mesh([...points, [0, -2, 0]], new Uint16Array([1, 0, 3, 0, 1, 2]));
  joined.subMesh!.count = 3;
  joined.addSubMesh(3, 3);
  const selected = cloth(shearedProxy ? mesh(points) : joined).component;
  selected.subMeshIndex = 1;
  if (shearedProxy) {
    selected.proxyMesh = joined;
    const parent = entity();
    parent.transform.setScale(2, 1, 1);
    selected.entity.parent = parent;
    selected.entity.transform.setRotation(0, 0, 45);
  }
  for (const component of [reference, selected]) {
    component.setTotalMass(2);
    component.damping = component.drag = component.lift = 0;
  }
  tick();
  const impulse = new Vector3(0, 0, 1);
  reference.addImpulse(impulse);
  selected.addImpulse(impulse);
  tick();
  const point = new Vector3();
  expect(reference.readVertex(0, point)).toBe(true);
  const displacement = point.z;
  expect(displacement).toBeCloseTo(1.5 / 240, 6);
  expect(selected.readVertex(0, point)).toBe(true);
  expect(point.z).toBeCloseTo(displacement, 6);
});

it("keeps a proxy vertex bound to the same closest face across submeshes", () => {
  const proxy = mesh(
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ],
    new Uint16Array([0, 1, 2, 0, 3, 1])
  );
  proxy.subMesh!.count = 3;
  proxy.addSubMesh(3, 3);
  const { component } = cloth(
    mesh([
      [0.25, 0.125, 0.125],
      [0.5, 0.125, 0.125],
      [0.25, 0.25, 0.25]
    ])
  );
  component.proxyMesh = proxy;
  component.subMeshIndex = 1;
  component.setPins([{ vertex: 0 }, { vertex: 1 }]);
  tick();
  const before = new Vector3();
  const after = new Vector3();
  expect(component.readVertex(0, before)).toBe(true);
  expect(component.setVertexPosition(3, new Vector3(0, 1, 1))).toBe(true);
  tick();
  expect(component.readVertex(0, after)).toBe(true);
  expect(Vector3.distance(before, after)).toBeCloseTo(0, 6);
});

it("reads each released buffer once, keeps static streams and survives shared WASM memory growth", () => {
  const m = PrimitiveMesh.createPlane(engine, 2, 2);
  const buffers = new Set(m.vertexBufferBindings.map((b) => b!.buffer));
  buffers.add(m._primitive.indexBufferBinding!.buffer);
  const reads = [...buffers].filter((b) => !b.readable).map((b) => vi.spyOn(b, "getData"));
  expect(reads.length).toBeGreaterThan(0);
  const { component, renderer } = cloth(m);
  tick();
  reads.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
  const p = renderer["_overridePrimitive"]!;
  expect(p.indexBufferBinding).toBe(m._primitive.indexBufferBinding);
  expect(p._vertexElementMap.TEXCOORD_0).toBe(m._primitive._vertexElementMap.TEXCOORD_0);
  expect(p._vertexElementMap.POSITION.bindingIndex).not.toBe(m._primitive._vertexElementMap.POSITION.bindingIndex);
  expect(p._vertexElementMap.TANGENT).toBeTruthy();
  const memory = (ClothRuntime.backend as WasmClothBackend)._kernel.memory;
  const old = memory.buffer;
  memory.grow(2);
  expect(old.byteLength).toBe(0);
  const gravity = component.gravity;
  component.gravity = new Vector3(0, -20, 0);
  expect(component.gravity).toBe(gravity);
  tick();
  expect(vertices(renderer)[1]).toBeLessThan(0);
  reads.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
});

it.each([false, true])("reads the published render stream after reset and teleport, proxy tangents %s", (proxy) => {
  const render = proxy
    ? PrimitiveMesh.createPlane(engine, 2, 2, { widthSegments: 2 })
    : mesh([
        [0, 0, 0],
        [1, 0.25, 0],
        [0, 1, 1]
      ]);
  const { component, renderer, root } = cloth(render);
  if (proxy) component.proxyMesh = PrimitiveMesh.createPlane(engine, 2, 2);
  const count = render.vertexCount;
  const stride = proxy ? 10 : 6;
  const points = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const point = new Vector3();
  const normal = new Vector3();
  const check = () => {
    const stream = vertices(renderer);
    expect(stream.length).toBe(count * stride);
    expect(component.readVertices(points, normals)).toBe(count);
    for (let i = 0; i < count; i++) {
      expect(component.readVertex(i, point, normal)).toBe(true);
      const p = stream.slice(i * stride, i * stride + 3);
      const n = stream.slice(i * stride + 3, i * stride + 6);
      expect(points.slice(i * 3, i * 3 + 3)).toEqual(p);
      expect(normals.slice(i * 3, i * 3 + 3)).toEqual(n);
      expect(point).toEqual(new Vector3().copyFromArray(p));
      expect(normal).toEqual(new Vector3().copyFromArray(n));
    }
  };
  expect(component.readVertex(0, point)).toBe(false);
  expect(component.readVertices(points)).toBe(0);
  tick();
  check();
  root.transform.setPosition(2, 3, -1);
  component.reset();
  check();
  root.transform.setRotation(27, 18, 42);
  root.transform.setPosition(6, 2, -5);
  component.teleport();
  check();

  point.set(7, 8, 9);
  normal.set(4, 5, 6);
  for (const i of [-1, NaN, 0.5, count]) {
    expect(component.readVertex(i, point, normal)).toBe(false);
    expect(point).toEqual(new Vector3(7, 8, 9));
    expect(normal).toEqual(new Vector3(4, 5, 6));
  }
  const short = new Float32Array(count * 3 - 1).fill(99);
  points.fill(123);
  normals.fill(456);
  expect(() => component.readVertices(points, short)).toThrow(RangeError);
  expect(() => component.readVertices(short, normals)).toThrow(RangeError);
  expect(points.every((x) => x === 123)).toBe(true);
  expect(normals.every((x) => x === 456)).toBe(true);
  expect(short.every((x) => x === 99)).toBe(true);
  renderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
  expect(component.readVertex(0, point, normal)).toBe(false);
  expect(component.readVertices(short, short)).toBe(0);
});

it("reacquires detached readback views when binding more cloths grows shared memory", () => {
  const { component, renderer } = cloth(
    mesh([
      [0, 1, 0],
      [1, 2, 0],
      [0, 0, 3]
    ])
  );
  tick();
  const expected = vertices(renderer);
  const memory = (ClothRuntime.backend as WasmClothBackend)._kernel.memory;
  const old = memory.buffer;
  const dense = PrimitiveMesh.createPlane(engine, 1, 1, { widthSegments: 32, depthSegments: 32 });
  for (let i = 0; i < 32 && memory.buffer === old; i++) {
    cloth(dense);
    engine.sceneManager.activeScene!._updateRendering(0);
  }
  expect(old.byteLength).toBe(0);
  const p = new Vector3();
  const n = new Vector3();
  const points = new Float32Array(9);
  expect(component.readVertex(1, p, n)).toBe(true);
  expect(p).toEqual(new Vector3().copyFromArray(expected, 6));
  expect(n).toEqual(new Vector3().copyFromArray(expected, 9));
  expect(component.readVertices(points)).toBe(3);
  expect(points).toEqual(Float32Array.of(...expected.slice(0, 3), ...expected.slice(6, 9), ...expected.slice(12, 15)));
});

it("applies live maxSpeed to gravity and aerodynamic prediction", () => {
  const { component, renderer } = cloth(
    mesh([
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0]
    ])
  );
  const h = 1 / 240;
  const scene = engine.sceneManager.activeScene!;
  scene._updateRendering(0);
  const rest = vertices(renderer);
  expect(component.maxSpeed).toBe(Infinity);
  component.gravity.y = -20;
  component.windVelocity.z = 30;
  component.drag = 1;
  for (const speed of [0, -2]) {
    component.maxSpeed = speed;
    scene._updateRendering(2 * h);
    expect(vertices(renderer)).toEqual(rest);
  }
  component.maxSpeed = 0.5;
  scene._updateRendering(h);
  const [x, y, z] = vertices(renderer);
  expect(y).toBeLessThan(0);
  expect(z).toBeGreaterThan(0);
  expect(Math.hypot(x, y, z)).toBeCloseTo(0.5 * h, 7);
});

it.each([
  [Uint8Array, MeshTopology.Triangles, [0, 1, 2, 2, 1, 3]],
  [Uint16Array, MeshTopology.TriangleStrip, [0, 1, 2, 3]],
  [Uint32Array, MeshTopology.TriangleFan, [0, 1, 3, 2]],
  [Uint8Array, MeshTopology.TriangleStrip, [0, 1, 2, 255, 2, 1, 3]]
] as const)("decodes %s indices and triangle topology %s", (Type, topology, indices) => {
  const { renderer } = cloth(
    mesh(
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [1, 1, 0]
      ],
      new Type(indices),
      topology
    )
  );
  tick();
  const output = vertices(renderer);
  for (let i = 0; i < 4; i++) expect([...output.slice(i * 6 + 3, i * 6 + 6)]).toEqual([0, 0, 1]);
});

it("uses the current layout and GPU data when the same buffer backs multiple live cloths", () => {
  const m = new ModelMesh(engine);
  const data = new Float32Array([0, 0, 0, 10, 0, 0, 1, 0, 0, 11, 0, 0, 0, 1, 0, 10, 1, 0]);
  const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, data);
  m.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
  m.addSubMesh(0, 3);
  const bind = (stride: number) => {
    m.setVertexBufferBinding(buffer, stride);
    const { component } = cloth(m);
    component.addImpulse(new Vector3());
    const positions = new Float32Array(m.vertexCount * 3);
    expect(component.readVertices(positions)).toBe(m.vertexCount);
    return positions;
  };
  expect(bind(24)).toEqual(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  expect(bind(12)).toEqual(data);
  for (let i = 0; i < data.length; i += 3) data[i] += 20;
  const source = new Buffer(engine, BufferBindFlag.VertexBuffer, data);
  buffer.copyFromBuffer(source, 0, 0, data.byteLength);
  source.destroy();
  expect(bind(12)).toEqual(data);
});

it.each([false, true])("invalidates live cloth after copying positions into a buffer (readable %s)", (readable) => {
  const m = new ModelMesh(engine);
  const data = Float32Array.of(0, 2, 0, 1, 2, 0, 0, 2, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, data, BufferUsage.Dynamic, readable);
  m.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
  m.setVertexBufferBinding(buffer, 12);
  m.addSubMesh(0, 6);
  const { component } = cloth(m);
  tick();
  expect(component.particleCount).toBe(6);
  const source = new Buffer(engine, BufferBindFlag.VertexBuffer, data.subarray(0, 3));
  buffer.copyFromBuffer(source, 0, 36, 12);
  source.destroy();
  expect(component.particleCount).toBe(5);
  expect(cloth(m).component.particleCount).toBe(5);
});

it.each([false, true])("rebuilds welded particles on same-size upload (prepared proxy %s)", (proxy) => {
  const m = new ModelMesh(engine);
  const points = [0, 1, 2, 3, 4, 5].map((x) => new Vector3(x, x % 3 === 2 ? 1 : 0, 0));
  m.setPositions(points);
  m.addSubMesh(0, 6);
  m.uploadData(false);
  const { component } = cloth(proxy ? mesh(points.map(({ x, y, z }) => [x, y, z])) : m);
  if (proxy) {
    component.proxyMesh = m;
    component.setPins([{ vertex: 5 }]);
  } else component.addImpulse(new Vector3());
  points[3].copyFrom(points[1]);
  m.setPositions(points);
  m.uploadData(false);
  if (proxy) tick();
  expect(component.particleCount).toBe(5);
  if (!proxy) component.setPins([{ vertex: 5, weight: 0.5 }]);
  const pos = new Vector3();
  expect(component.readVertex(5, pos)).toBe(true);
  expect(pos.x).toBe(5);
});

it("reuses a prepared mesh without publishing stale constraints during backend creation", () => {
  const m = new ModelMesh(engine);
  m.setPositions([new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
  m.setBoneIndices([new Vector4(), new Vector4(), new Vector4()]);
  m.setBoneWeights(Array.from({ length: 3 }, () => new Vector4(1, 0, 0, 0)));
  m.addSubMesh(0, 3);
  m.uploadData(true);
  const root = entity();
  const renderer = root.addComponent(SkinnedMeshRenderer);
  renderer.mesh = m;
  const skin = new Skin("binding");
  skin.bones = [root.createChild()];
  skin.inverseBindMatrices = [new Matrix()];
  renderer.skin = skin;
  const c = root.addComponent(Cloth);
  const reads = vi.spyOn(m.vertexBufferBindings[0]!.buffer, "getData");
  const backend = ClothRuntime.backend!;
  const create = backend.createInstance.bind(backend);
  vi.spyOn(backend, "createInstance").mockImplementationOnce((desc) => {
    c.setSkinnedConstraints({ maxDistances: [0, 0, 0] });
    return create(desc);
  });
  c.addImpulse(new Vector3());
  c.addImpulse(new Vector3(0, 1, 0));
  tick();
  expect(vertices(renderer)[1]).toBeCloseTo(0, 5);
  expect(reads).toHaveBeenCalledTimes(1);

  // A pinned vertex needs no normal. A rejected backstop on a free vertex must not retain the bake.
  c.setPins([{ vertex: 0 }]);
  c.setSkinnedConstraints({ backstopRadii: [1, 0, 0] });
  expect(() => c.setSkinnedConstraints({ backstopRadii: [1, 1, 0] })).toThrow(/NORMAL/);
  c.enabled = false;
  reads.mockClear();
  c.enabled = true;
  tick();
  expect(reads).toHaveBeenCalledTimes(1);

  // A failed pin removal after a mesh update must leave the previous declaration usable.
  m.addSubMesh(0, 0);
  expect(() => c.setPins([])).toThrow(/NORMAL/);
  c.setSkinnedConstraints({ backstopRadii: [1, 0, 0] });
  tick();
  c.blendWeight = 0.5;
  tick();
});

it("rewelds a skinned seam when influences or backstop normals change", () => {
  const m = new ModelMesh(engine);
  // A custom stream can lose NORMAL without rebinding or writing its bytes.
  m.setVertexElements([new VertexElement(VertexAttribute.Normal, 0, VertexElementFormat.Vector3, 0)]);
  m.setVertexBufferBinding(new Buffer(engine, BufferBindFlag.VertexBuffer, 6 * 12, BufferUsage.Dynamic, true), 12);
  m.setPositions([
    new Vector3(),
    new Vector3(1, 0, 0),
    new Vector3(0, 1, 0),
    new Vector3(),
    new Vector3(-1, 0, 0),
    new Vector3(0, -1, 0)
  ]);
  const joints = Array.from({ length: 6 }, () => new Vector4(0, 1, 0, 0));
  const weights = joints.map(() => new Vector4(1, 0, 0, 0));
  const normals = joints.map(() => new Vector3(0, 0, 1));
  m.setNormals(normals);
  m.setBoneIndices(joints);
  m.setBoneWeights(weights);
  m.addSubMesh(0, 3);
  m.addSubMesh(3, 3);
  m.uploadData(false);
  const root = entity();
  const renderer = root.addComponent(SkinnedMeshRenderer);
  renderer.mesh = m;
  const skin = new Skin("seam");
  skin.bones = [root.createChild(), root.createChild()];
  skin.inverseBindMatrices = [new Matrix(), new Matrix()];
  renderer.skin = skin;
  const c = root.addComponent(Cloth);
  c.subMeshIndex = 0;
  const backstop = { backstopRadii: new Float32Array(6).fill(0.05) };
  c.setSkinnedConstraints(backstop);
  expect(c.particleCount).toBe(5);
  joints[3].set(1, 0, 0, 0);
  m.setBoneIndices(joints);
  m.uploadData(false);
  expect(c.particleCount).toBe(6);
  weights[3].set(0, 1, 0, 0);
  m.setBoneWeights(weights);
  m.uploadData(false);
  expect(c.particleCount).toBe(5);
  normals[3].set(1, 0, 0);
  m.setNormals(normals);
  m.uploadData(false);
  expect(c.particleCount).toBe(6);
  tick();

  // Disabling the backstop joins vertices 0 and 3. A rejected join must keep both particles live.
  const point = new Vector3();
  const anchor = root.createChild();
  c.setPins([{ vertex: 0 }, { vertex: 3, target: root.createChild() }]);
  expect(() => c.setSkinnedConstraints(null)).toThrow(/welded particle/);
  expect(c.particleCount).toBe(6);
  expect(c.readVertex(3, point)).toBe(true);
  c.setPins([{ vertex: 3, target: anchor }]);
  // An inactive pin binds only on a successful join, at the target's latest position.
  expect(() => c.setSkinnedConstraints({ maxDistances: [0, 1, 1, 1, 1, 1] })).toThrow(/vertices 0 and 3/);
  expect(c.readVertex(3, point)).toBe(true);
  anchor.transform.position.x = 2;
  c.setSkinnedConstraints(null);
  const creates = vi.spyOn(ClothRuntime.backend!, "createInstance");
  tick();
  expect(c.particleCount).toBe(5);

  expect(c.readVertex(0, point)).toBe(true);
  expect(point.x).toBeCloseTo(0);

  // A backend can request the replacement while the old weld is being released.
  const previous = creates.mock.results[0].value;
  const destroy = previous.destroy.bind(previous);
  vi.spyOn(previous, "destroy").mockImplementationOnce(() => {
    destroy();
    c.addImpulse(new Vector3());
  });
  c.setSkinnedConstraints(backstop);
  expect(c.readVertex(0, new Vector3())).toBe(true);
  tick();
  expect(c.particleCount).toBe(6);
  m.setNormals(null);
  m.uploadData(false);
  expect(c.particleCount).toBe(5);
});

it("preserves motion when animated colors, secondary UVs and normals are unused by the bake", () => {
  const normals = [new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1)];
  const m = new ModelMesh(engine);
  const colors = [new Color(), new Color(), new Color()];
  const uv = [new Vector2(), new Vector2(), new Vector2()];
  m.setPositions([new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
  m.setNormals(normals);
  m.setColors(colors);
  m.setUVs(uv, 1);
  m.addSubMesh(0, 3);
  m.uploadData(false);
  const { component } = cloth(m);
  component.gravity.y = -9.81;
  const pos = new Vector3();
  const { buffer, stride } = m.vertexBufferBindings[0]!;
  const colorOffset = m.getVertexElement(VertexAttribute.Color)!.offset;
  for (let i = 0; i < 10; i++) {
    normals[0].x = colors[0].g = uv[0].x = i / 10;
    m.setNormals(normals);
    m.setColors(colors);
    m.setUVs(uv, 1);
    m.uploadData(false);
    buffer.setData(Float32Array.of(i / 10), stride + colorOffset);
    tick();
  }
  expect(component.readVertex(0, pos)).toBe(true);
  expect(pos.y).toBeLessThan(-0.005);
  buffer.setData(buffer.data!.subarray(0, 12), stride);
  expect(component.particleCount).toBe(2);
});

it.each([false, true])("samples the latest uploaded colorRed on setPins (proxy %s)", (proxy) => {
  const m = new ModelMesh(engine);
  const points = [new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 0, 1)];
  const colors = (pin: number) => points.map((_, i) => new Color(i === pin ? 1 : 0, 0, 0));
  m.setPositions(points);
  m.setColors(colors(0));
  m.addSubMesh(0, 3);
  m.uploadData(false);
  const { component } = cloth(proxy ? mesh(points.map(({ x, y, z }) => [x, y, z])) : m);
  if (proxy) component.proxyMesh = m;
  tick();
  m.setColors(colors(1));
  m.uploadData(false);
  component.setPins([], "colorRed");
  component.gravity.y = -9.81;
  for (let i = 0; i < 10; i++) tick();
  const pos = new Vector3();
  expect(component.readVertex(0, pos)).toBe(true);
  expect(pos.y).toBeLessThan(-0.005);
  expect(component.readVertex(1, pos)).toBe(true);
  expect(pos.y).toBeCloseTo(0, 6);
});

it("transfers renderer ownership before the previous scene updates", () => {
  const { root, renderer, component } = cloth(PrimitiveMesh.createPlane(engine, 1, 1));
  component.enabled = false;
  const other = entity();
  other.addComponent(MeshRenderer);
  other.addComponent(Cloth).renderer = renderer;
  tick();
  const next = new Scene(engine);
  engine.sceneManager.addScene(0, next);
  next.addRootEntity(root);
  component.enabled = true;
  tick();
  expect(component.readVertex(0, new Vector3())).toBe(true);
});

it("updates both simulation and draw indices when the uploaded index buffer grows", () => {
  const m = new ModelMesh(engine);
  m.setPositions([new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(1, 1, 0)]);
  m.setIndices(Uint16Array.of(0, 1, 2));
  m.addSubMesh(0, 3);
  m.uploadData(false);
  const { renderer, component } = cloth(m);
  tick();
  const oldIndex = m._primitive.indexBufferBinding!.buffer;
  m.setIndices(Uint16Array.of(0, 1, 2, 1, 3, 2));
  m.subMeshes[0].count = 6;
  m.uploadData(false);
  expect(component.getConstraintEdges()).toContain(3);
  component.reset();
  expect(component.readVertex(0, new Vector3())).toBe(true);
  tick();
  expect(component.getConstraintEdges()).toContain(3);
  expect(oldIndex.destroyed).toBe(true);
  expect(renderer["_overridePrimitive"]!.indexBufferBinding).toBe(m._primitive.indexBufferBinding);
  // Draw ranges can also change without another index upload.
  m.subMeshes[0].count = 3;
  expect(component.getConstraintEdges()).not.toContain(3);
  m.subMeshes[0].start = 3;
  expect(component.getConstraintEdges()).toContain(3);
});

it("decodes signed-normalized positions, non-indexed triangles and separate colorRed soft weights", () => {
  const m = new ModelMesh(engine);
  m.setVertexElements([
    new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.NormalizedByte4, 0),
    new VertexElement(VertexAttribute.Color, 0, VertexElementFormat.NormalizedUByte4, 1)
  ]);
  m.setVertexBufferBinding(
    new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Int8Array([-128, 0, 0, 0, 127, 0, 0, 0, 0, 127, 0, 0]),
      BufferUsage.Static
    ),
    4,
    0
  );
  m.setVertexBufferBinding(
    new Buffer(engine, BufferBindFlag.VertexBuffer, new Uint8Array([255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0])),
    4,
    1
  );
  m.addSubMesh(0, 3);
  const { root, component, renderer } = cloth(m);
  component.stretchCompliance = 1e12;
  component.tetherSlack = 100;
  const readColors = vi.spyOn(m.vertexBufferBindings[1]!.buffer, "getData");
  expect(component.particleCount).toBe(3);
  expect(readColors).not.toHaveBeenCalled();
  component.setPins([], "colorRed");
  tick();
  expect(vertices(renderer)[0]).toBe(-1);
  root.transform.position.x = 1;
  tick();
  const output = vertices(renderer);
  expect(output[0]).toBeCloseTo(0, 5);
  expect(output[6]).toBeCloseTo(1 + 128 / 255, 5);
  expect(output[12]).toBeCloseTo(0, 5);
  expect(readColors).toHaveBeenCalledTimes(1);
});

it("selects hard anchors by world-space geodesic length instead of hop count", () => {
  const m = mesh(
    [
      [0, 0, 0],
      [0, 1, 0],
      [0, 2, 0],
      [1, 2, 0],
      [0.5, 1, 0],
      [1, 3, 0]
    ],
    new Uint8Array([0, 1, 4, 1, 2, 4, 2, 3, 5])
  );
  const { root, renderer, component } = cloth(m);
  root.transform.setScale(4, 0.5, 1);
  const moving = entity();
  component.stretchCompliance = component.bendCompliance = 1e12;
  component.tetherSlack = 0;
  component.setPins([{ vertex: 0, target: moving }, { vertex: 3 }]);
  tick();
  moving.transform.setPosition(-10, 0, 0);
  tick();
  const output = vertices(renderer);
  // Two edges to 0 span one world unit. The single edge to 3 spans four.
  expect(Math.hypot(output[12] + 10, output[13])).toBeCloseTo(1, 5);
});

it("remaps a cloned renderer, dynamic pin and collider without sharing either simulated stream", () => {
  const m = PrimitiveMesh.createPlane(engine, 2, 2);
  const { root, component, renderer } = cloth(m);
  const anchor = root.createChild("anchor");
  const plane = anchor.addComponent(ClothPlaneCollider);
  plane.offset.y = -4;
  component.renderer = renderer;
  const list = [plane];
  component.colliders = list;
  list.length = 0;
  component.setPins([{ vertex: 0, target: anchor }]);
  tick();
  const clone = root.clone();
  engine.sceneManager.activeScene!.addRootEntity(clone);
  const other = clone.getComponent(Cloth)!;
  const target = clone.getChild(0)!;
  expect(other.renderer).toBe(clone.getComponent(MeshRenderer));
  expect(other.colliders[0]).toBe(target.getComponent(ClothPlaneCollider));
  expect(other.renderer!.mesh).toBe(m);
  target.transform.position.x = 4;
  tick();
  expect(vertices(other.renderer!)[0]).toBeCloseTo(3, 5);
  expect(vertices(renderer)[0]).toBeCloseTo(-1, 5);
  expect(other.renderer!["_overridePrimitive"]).not.toBe(renderer["_overridePrimitive"]);
  const snapshot = vertices(renderer);
  clone.destroy();
  tick();
  expect(vertices(renderer)).toEqual(snapshot);
});

it("releases only exclusive resources on disable, mesh reassignment and destruction", () => {
  const m = PrimitiveMesh.createPlane(engine, 2, 2);
  const { component, renderer } = cloth(m);
  const staticBuffer = m.vertexBufferBindings[0]!.buffer;
  const originalRefs = staticBuffer.refCount;
  tick();
  function stream() {
    const primitive = renderer["_overridePrimitive"]!;
    return [
      primitive,
      primitive.vertexBufferBindings[primitive._vertexElementMap.POSITION.bindingIndex]!.buffer
    ] as const;
  }
  const [p, b] = stream();
  expect([p.refCount, b.refCount, staticBuffer.refCount]).toEqual([1, 1, originalRefs + 1]);
  engine.resourceManager.gc();
  expect(b.destroyed).toBe(false);
  component.enabled = false;
  expect(renderer["_overridePrimitive"]).toBeNull();
  expect([p.destroyed, b.destroyed, staticBuffer.refCount]).toEqual([true, true, originalRefs]);
  component.enabled = true;
  tick();
  const [p2, b2] = stream();
  const next = PrimitiveMesh.createPlane(engine, 6, 6);
  renderer.mesh = next;
  expect(renderer["_overridePrimitive"]).toBeNull();
  expect(renderer.bounds.min.x).toBe(-3);
  tick();
  expect([p2.destroyed, b2.destroyed, staticBuffer.destroyed]).toEqual([true, true, false]);
  const [p3, b3] = stream();
  component.destroy();
  expect([p3.destroyed, b3.destroyed, renderer.mesh]).toEqual([true, true, next]);
});

it("queries and drives the replacement mesh before the next frame", () => {
  const { component, renderer } = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  tick();
  renderer.mesh = PrimitiveMesh.createPlane(engine, 4, 4, { widthSegments: 2 });
  expect(component.particleCount).toBe(9);
  component.setTotalMass(16);
  expect(component.surfaceDensity).toBeCloseTo(1);
  expect(component.setVertexPosition(8, new Vector3(2, 0, 2))).toBe(true);
  tick();
  renderer.mesh = PrimitiveMesh.createPlane(engine, 2, 2);
  component.addImpulse(new Vector3(0, 1, 0));
  tick();
  expect(vertices(renderer)[1]).toBeGreaterThan(0);
});

it("drops retired bindings from all cloths without destroying a third user's buffer", () => {
  const m = new ModelMesh(engine);
  m.setPositions([new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
  m.addSubMesh(0, 3);
  m.uploadData(false);
  const shared = m.vertexBufferBindings[0]!;
  const other = new BufferMesh(engine);
  other.setVertexBufferBinding(shared);
  entity().addComponent(MeshRenderer).mesh = other;
  const a = cloth(m);
  const b = cloth(m);
  tick();
  m.setColors([new Color(), new Color(), new Color()]);
  m.uploadData(false);
  expect(shared.buffer.refCount).toBe(1);
  expect(shared.buffer.destroyed).toBe(false);
  expect(a.renderer["_overridePrimitive"]).toBeNull();
  expect(b.renderer["_overridePrimitive"]).toBeNull();
  tick();
  expect(a.component.readVertex(0, new Vector3())).toBe(true);
  expect(b.component.readVertex(0, new Vector3())).toBe(true);
});

it.each([false, true])("rebinds resized simulation meshes before reading stale vertices (proxy %s)", (proxy) => {
  const m = new ModelMesh(engine);
  const points = [new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0)];
  m.setPositions(points);
  m.addSubMesh(0, 3);
  m.uploadData(false);
  const { component } = cloth(proxy ? mesh(points.map(({ x, y, z }) => [x, y, z])) : m);
  if (proxy) component.proxyMesh = m;
  tick();
  const oldVertices = m.vertexBufferBindings[0]!.buffer;
  m.setPositions([...points, new Vector3(0, 0, 1), new Vector3(1, 0, 1), new Vector3(0, 1, 1)]);
  m.addSubMesh(3, 3);
  m.uploadData(false);
  const positions = new Float32Array(18);
  expect(component.readVertices(positions)).toBe(0);
  expect(component.readVertex(0, new Vector3())).toBe(false);
  tick();
  expect(component.particleCount).toBe(6);
  expect(oldVertices.destroyed).toBe(true);
  expect(component.readVertices(positions)).toBe(proxy ? 3 : 6);
  if (proxy) expect(component.setVertexPosition(5, points[0])).toBe(true);
  else expect(positions[17]).toBe(1);
});

it.each([false, true])("keeps instant commands inactive until the cloth returns (detached %s)", (detached) => {
  const { component, renderer, root } = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  const scene = root.scene!;
  tick();
  if (detached) scene.removeRootEntity(root);
  else component.enabled = false;
  component.setPins([{ vertex: 0 }]);
  component.addImpulse(new Vector3(0, 1, 0));
  expect(component.setVertexPosition(0, new Vector3())).toBe(false);
  component.reset();
  root.transform.position.x = 10;
  expect(renderer.bounds.min.x).toBe(9);
  expect(component.readVertex(0, new Vector3())).toBe(false);
  if (detached) scene.addRootEntity(root);
  else component.enabled = true;
  tick();
  expect(component.setVertexPosition(1, new Vector3())).toBe(true);
  expect(vertices(renderer)[0]).toBeCloseTo(9, 5);
});

it("samples only enabled colliders in the active scene and reinitializes their previous pose on re-entry", () => {
  const { component, renderer } = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  const plane = entity().addComponent(ClothPlaneCollider);
  plane.offset.y = 1;
  const other = entity().addComponent(ClothPlaneCollider);
  other.offset.y = 100;
  engine.sceneManager.activeScene!.removeRootEntity(other.entity);
  plane.enabled = false;
  component.colliders = [other, plane];
  tick();
  expect(vertices(renderer)[1]).toBe(0);
  plane.enabled = true;
  tick();
  expect(vertices(renderer)[1]).toBeCloseTo(1.01, 5);
  other.entity.destroy();
});

it("requires an explicit static renderer on ambiguous entities and rejects line topology", () => {
  const root = entity();
  const skin = root.addComponent(SkinnedMeshRenderer);
  const component = root.addComponent(Cloth);
  expect(component.renderer).toBe(skin);
  const r = root.addComponent(MeshRenderer);
  expect(component.renderer).toBeNull();
  expect(() => tick()).toThrow(/explicitly/);
  component.renderer = r;
  r.mesh = mesh(
    [
      [0, 0, 0],
      [1, 0, 0]
    ],
    new Uint8Array([0, 1]),
    MeshTopology.Lines
  );
  expect(() => engine.sceneManager.activeScene!._updateRendering(1 / 60)).toThrow(/triangle/);
  expect(r["_overridePrimitive"]).toBeNull();
});

it("captures target-local offsets and rejects conflicting pins at declaration, before the first update", () => {
  const m = mesh([
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 0],
    [0, 1, 0],
    [-1, 0, 0]
  ]);
  const { component, renderer } = cloth(m);
  const source = m.vertexBufferBindings[0]!.buffer;
  const read = vi.spyOn(source, "getData");
  const anchor = entity();
  anchor.transform.position.x = 1;
  expect(() =>
    component.setPins([
      { vertex: 0, target: anchor },
      { vertex: 3, target: entity() }
    ])
  ).toThrow(/welded/);
  component.setPins([{ vertex: 0, target: anchor }]);
  anchor.transform.position.x = 3;
  tick();
  expect(vertices(renderer)[0]).toBeCloseTo(2, 5);
  expect(read).toHaveBeenCalledTimes(1);
  const second = entity();
  second.transform.setPosition(30, 0, 0);
  component.setPins([{ vertex: 0, target: second }]);
  second.transform.position.x = 31;
  tick();
  expect(vertices(renderer)[0]).toBeCloseTo(3, 5);
});

it("rebuilds rest geometry and drops velocity on explicit reset and clearInertia", () => {
  const { component, renderer, root } = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  component.gravity.y = -9;
  tick();
  tick();
  tick();
  const falling = vertices(renderer)[1];
  expect(falling).toBeLessThan(0);
  component.gravity.y = 0;
  component.clearInertia();
  tick();
  expect(vertices(renderer)[1]).toBe(falling);
  root.transform.setPosition(5, 6, 0);
  root.transform.setScale(-2, 1, 1);
  component.reset();
  expect(vertices(renderer)[1]).toBe(6);
  expect(renderer.bounds.min.x).toBe(3);
  expect(renderer.bounds.max.x).toBe(7);
});

it("samples scaled sphere offsets, both capsule endpoint radii, rotated box extents and the plane's local normal", () => {
  const make = (point: number[]) => cloth(mesh([point, [8, 8, 8], [-8, 8, 8]]));
  const sphereCase = make([2.5, 0, 0]);
  const sphere = entity().addComponent(ClothSphereCollider);
  sphere.entity.transform.setScale(2, 1, 3);
  sphere.offset.x = 1;
  sphereCase.component.colliders = [sphere];
  const capsuleCase = make([0.1, 0, 0]);
  const capsule = entity().addComponent(ClothCapsuleCollider);
  capsule.radius = 0.25;
  capsule.height = 2;
  capsuleCase.component.colliders = [capsule];
  const boxCase = make([0, 1.8, 0]);
  const box = entity().addComponent(ClothBoxCollider);
  box.entity.transform.setRotation(0, 0, 90);
  box.size = new Vector3(4, 1, 2);
  boxCase.component.colliders = [box];
  const planeCase = make([0, 0, 0]);
  const plane = entity().addComponent(ClothPlaneCollider);
  plane.entity.transform.setRotation(0, 0, -90);
  plane.offset.y = 1;
  planeCase.component.colliders = [plane];
  tick();
  expect(vertices(sphereCase.renderer)[0]).toBeCloseTo(3.51, 5);
  expect(vertices(boxCase.renderer)[1]).toBeCloseTo(2.01, 5);
  expect(vertices(planeCase.renderer)[0]).toBeCloseTo(1.01, 5);
  expect(vertices(capsuleCase.renderer)[0]).toBeCloseTo(0.26, 5);
  capsule.endRadius = 1.25;
  capsuleCase.component.reset();
  tick();
  const result = vertices(capsuleCase.renderer);
  expect(Math.sqrt(0.75) * result[0] - 0.5 * (result[1] + 1)).toBeCloseTo(0.26, 5);
});

it("survives destroying a dynamic pin target entity without throwing", () => {
  const m = PrimitiveMesh.createPlane(engine, 2, 2);
  const { component, renderer } = cloth(m);
  const anchor = entity();
  anchor.transform.setPosition(0, 0, 0);
  component.setPins([{ vertex: 0, target: anchor }]);
  tick();
  anchor.transform.position.x = 2;
  tick();
  const pinnedX = vertices(renderer)[0];
  expect(pinnedX).toBeCloseTo(1, 5);
  anchor.destroy();
  expect(() => {
    tick();
    component.clearInertia();
    component.reset();
    tick();
  }).not.toThrow();
  expect(vertices(renderer).every(Number.isFinite)).toBe(true);
});

it("preserves pin and collider history across skipped sub-frequency frames", () => {
  const m = mesh(
    [
      [0, -0.5, 0],
      [4, -0.5, 0],
      [4, -0.5, 4]
    ],
    new Uint8Array([0, 1, 2])
  );
  const { component, renderer } = cloth(m);
  const plane = entity().addComponent(ClothPlaneCollider);
  plane.friction = 1;
  component.colliders = [plane];
  component.gravity.y = -10;
  const anchor = entity();
  component.setPins([{ vertex: 2, target: anchor }]);

  // First frame at 240 Hz initializes collider history at x = 0 and creates dynamic VBO.
  tick();
  const p = renderer["_overridePrimitive"]!;
  const buffer = p.vertexBufferBindings[p._vertexElementMap.POSITION.bindingIndex]!.buffer;
  const uploadSpy = vi.spyOn(buffer, "setData");

  // Switch to 30 Hz (1/30 s per step); 4 ticks = 1/60 s each.
  component.solverFrequency = 30;
  // Frame 1 (1/60 s): steps === 0 -> skips step & GPU upload, moves plane x=0 -> x=0.4 and anchor z=0 -> z=0.5.
  plane.entity.transform.position.x = 0.4;
  anchor.transform.position.z = 0.5;
  for (let i = 0; i < 4; i++) tick();
  expect(uploadSpy).not.toHaveBeenCalled();

  // Frame 2 (1/60 s): accumulated 1/30 s -> steps === 1 -> interpolates from pre-Frame-1 pose (x=0 -> x=0.4) and uploads once.
  for (let i = 0; i < 4; i++) tick();
  expect(uploadSpy).toHaveBeenCalledTimes(1);
  const out = vertices(renderer);
  // Friction against the moving plane must drag particle 0 along +X (only possible if pre-Frame-1 history was preserved).
  expect(out[0]).toBeGreaterThan(0.005);
  expect(out[12 + 2]).toBeCloseTo(4.5, 5);
});

it("bakes symmetric quad cross-diagonals with collinear 2-hop bending and unstructured fallback", () => {
  const flat3x3 = PrimitiveMesh.createPlane(engine, 2, 2, { widthSegments: 2, depthSegments: 2 });
  const topo = bakeTopology(flat3x3, true);
  // 12 grid edges + 8 symmetric cross-diagonals = 20 stretch edges; 3+3+2 = 8 collinear 2-hop bends.
  expect(topo.stretch.length / 2).toBe(20);
  expect(topo.bend.length / 2).toBe(8);

  const foldedDiamond = mesh(
    [
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1]
    ],
    new Uint8Array([0, 2, 1, 1, 2, 3])
  );
  const foldedTopo = bakeTopology(foldedDiamond, true);
  expect(foldedTopo.stretch.length / 2).toBe(5);
  expect(foldedTopo.bend).toEqual([0, 3]);
});

it("exposes phase 3 physical controls through the public Cloth component", () => {
  const quad = mesh(
    [
      [-1, 0, 0],
      [1, 0, 0],
      [0, 0, 1],
      [0, 0, -1]
    ],
    new Uint8Array([0, 1, 2, 0, 3, 1])
  );

  const defaults = cloth(quad).component;
  expect(defaults.compressionCompliance).toBeNull();
  expect(defaults.tetherStiffness).toBe(1);
  expect(defaults.angularInertia).toBe(1);
  expect(defaults.centrifugalInertia).toBe(1);
  expect(defaults.linearInertia).toEqual(new Vector3(1, 1, 1));

  // Decoupled angularInertia tracks reference rotation even when inertiaScale === 1.
  const spin = cloth(quad);
  spin.component.gravity.set(0, 0, 0);
  spin.component.angularInertia = 0;
  tick();
  spin.root.transform.setRotation(0, 0, 90);
  tick();
  const rotated = vertices(spin.renderer);
  expect(Math.abs(rotated[0])).toBeLessThan(0.1);
  expect(Math.abs(rotated[1])).toBeGreaterThan(0.9);
});

it("supports stillness auto-sleep, skips uploads while asleep, and wakes on wakeup or input changes", () => {
  const m = mesh(
    [
      [0, 0, 0],
      [0, -1, 0],
      [1, 0, 0]
    ],
    new Uint8Array([0, 1, 2])
  );
  const { component, renderer } = cloth(m);
  component.sleepWhenCulled = false;
  component.setPins([{ vertex: 0 }, { vertex: 2 }]);
  component.damping = 12;
  component.sleepThreshold = 0.05;
  expect(component.isSleeping).toBe(false);

  // Settle for > 0.4 s at 60 Hz steps (dt = 1/60).
  for (let i = 0; i < 45; i++) {
    clock += 1000 / 60;
    engine.update();
  }
  expect(component.isSleeping).toBe(true);

  const primitive = renderer["_overridePrimitive"]!;
  const buffer = primitive.vertexBufferBindings[primitive._vertexElementMap.POSITION.bindingIndex]!.buffer;
  const uploadSpy = vi.spyOn(buffer, "setData");
  clock += 1000 / 60;
  engine.update();
  expect(uploadSpy).not.toHaveBeenCalled();
  expect(component.isSleeping).toBe(true);

  // A round trip between frames clears the renderer's override, not the simulation.
  renderer.mesh = PrimitiveMesh.createPlane(engine, 2, 2);
  renderer.mesh = m;
  tick();
  expect(component.isSleeping).toBe(true);
  expect(renderer["_overridePrimitive"]).toBe(primitive);
  uploadSpy.mockClear();

  // Explicit wakeUp immediately clears sleeping and resumes simulation.
  component.wakeUp();
  expect(component.isSleeping).toBe(false);
  clock += 1000 / 60;
  engine.update();
  expect(uploadSpy).toHaveBeenCalledTimes(1);

  // Re-sleep, then wake automatically when changing gravity or colliders.
  for (let i = 0; i < 40; i++) {
    clock += 1000 / 60;
    engine.update();
  }
  expect(component.isSleeping).toBe(true);
  uploadSpy.mockClear();
  component.gravity.set(0, -15, 0);
  clock += 1000 / 60;
  engine.update();
  expect(component.isSleeping).toBe(false);
  expect(uploadSpy).toHaveBeenCalledTimes(1);
});

it("resolves self-collision while respecting rest distances and pins", () => {
  // Hinge strip along X: (0,0)-(1,0)-(0.1,0.04) folded via rest length 1.0 on edge (1,2).
  const m = mesh(
    [
      [0, 0, 0],
      [0.12, 0, 0],
      [1.12, 0, 0],
      [0.5, 1, 0]
    ],
    new Uint8Array([0, 1, 3, 1, 2, 3])
  );
  // Start with compliant springs so particle 2 folds near particle 1 if posed at rest,
  // or better: compare a cloth with high rest separation forced together by gravity + plane.
  const withoutSelf = cloth(m);
  const withSelf = cloth(m);
  for (const actor of [withoutSelf.component, withSelf.component]) {
    actor.sleepWhenCulled = false;
    actor.stretchCompliance = 1;
    actor.bendCompliance = 1;
    actor.tetherSlack = 10;
    actor.gravity.set(0, 0, 0);
    actor.setPins([{ vertex: 0 }]);
  }
  withSelf.component.selfCollisionDistance = 0.25;
  withSelf.component.selfCollisionStiffness = 1;

  // Use a moving pin at vertex 2 to sweep vertex 2 close to vertex 1 after creation.
  // Actually pin vertex 2 with a soft weight or move via sphere collider onto vertex 1!
  const pusher = entity().addComponent(ClothSphereCollider);
  pusher.radius = 0.4;
  pusher.entity.transform.setPosition(1.48, 0.02, 0);
  withoutSelf.component.colliders = [pusher];
  withSelf.component.colliders = [pusher];
  tick();
  for (let x = 1.4; x >= 0.5; x -= 0.1) {
    pusher.entity.transform.setPosition(x, 0.02, 0);
    tick();
  }
  pusher.entity.transform.setPosition(5, 5, 0);
  tick();

  const a = vertices(withoutSelf.renderer);
  const b = vertices(withSelf.renderer);
  const distA = Math.hypot(a[12] - a[6], a[13] - a[7], a[14] - a[8]);
  const distB = Math.hypot(b[12] - b[6], b[13] - b[7], b[14] - b[8]);
  expect(distA).toBeLessThan(0.15);
  expect(distB).toBeGreaterThan(0.2);
  // Pinned vertex 0 stayed at origin.
  expect(b[0]).toBeCloseTo(0, 5);
  expect(b[1]).toBeCloseTo(0, 5);
});

it("keeps the sphere sweep across a pin edit and discards it on teleport", () => {
  const tri = mesh(
    [
      [0, 0, 0],
      [0.5, 0, 0],
      [0, 0, 0.5]
    ],
    new Uint8Array([0, 1, 2])
  );
  const sphere = entity().addComponent(ClothSphereCollider);
  sphere.radius = 0.1;
  sphere.entity.transform.setPosition(0, 1, 0);
  const makeTest = (ccd: boolean) => {
    const actor = cloth(tri);
    actor.component.sleepWhenCulled = false;
    actor.component.solverFrequency = 60;
    actor.component.continuousCollision = ccd;
    actor.component.colliders = [sphere];
    return actor;
  };
  const discrete = makeTest(false);
  const ccd = makeTest(true);
  const edited = makeTest(true);
  const teleported = makeTest(true);
  clock += 1000 / 60;
  engine.update();

  // The sphere crosses vertex 0 in one substep. A soft pin on vertex 2 adds no tether.
  sphere.entity.transform.setPosition(0, -1, 0);
  edited.component.setPins([{ vertex: 2, weight: 0.5 }]);
  teleported.component.teleport();
  clock += 1000 / 60;
  engine.update();

  const y = vertices(ccd.renderer)[1];
  expect(y).toBeCloseTo(-1.11, 5);
  expect(vertices(edited.renderer)[1]).toBeCloseTo(y, 5);
  expect(vertices(discrete.renderer)[1]).toBeCloseTo(0, 5);
  expect(vertices(teleported.renderer)[1]).toBeCloseTo(0, 5);
});

it("keeps the initial pose and releases cancelled bindings when backend creation reenters", () => {
  const m = mesh([[0, 0, 0], [1, 0, 0], [0, 0, 1]]);
  const a = cloth(m);
  const b = cloth(m);
  a.root.transform.setPosition(2, 0, 0);
  a.root.transform.setRotation(0, 0, 90);
  b.root.transform.setPosition(6, 0, 0);
  const backend = ClothRuntime.backend!;
  const create = backend.createInstanceFromFabric.bind(backend);
  const spy = vi.spyOn(backend, "createInstanceFromFabric");
  try {
    spy.mockImplementationOnce((fabric, pins) => {
      b.component.addImpulse(new Vector3());
      return create(fabric, pins);
    });
    a.component.addImpulse(new Vector3());
    const p = new Vector3();
    expect(a.component.readVertex(1, p)).toBe(true);
    expect(p.x).toBeCloseTo(2);
    expect(p.y).toBeCloseTo(1);

    const c = cloth(m).component;
    spy.mockImplementationOnce((fabric, pins) => {
      c.enabled = false;
      return create(fabric, pins);
    });
    expect(c.setVertexPosition(0, p)).toBe(false);
    c.destroy();
    expect(b.component.readVertex(1, p)).toBe(true);
    expect(p.x).toBeCloseTo(7);
  } finally {
    spy.mockRestore();
  }
});

it("applies compression compliance independently to cloths sharing the same rest shape", () => {
  const m = mesh([[0, 0, 0], [1, 0, 0], [0, 0, 1]]);
  const soft = cloth(m).component;
  const stiff = cloth(m).component;
  for (const c of [soft, stiff]) {
    c.drag = c.lift = c.tetherStiffness = 0;
    c.setPins([{ vertex: 0 }, { vertex: 2 }]);
    c.setVertexPosition(1, new Vector3(0.5, 0, 0));
  }
  soft.compressionCompliance = 0.05;
  tick();
  const p = new Vector3();
  expect(soft.readVertex(1, p)).toBe(true);
  expect(p.x).toBeLessThan(0.7);
  expect(stiff.readVertex(1, p)).toBe(true);
  expect(p.x).toBeGreaterThan(0.9);
});

it("keeps a two-corner sheet symmetric under vertex renumbering and preserves vertex IDs when unpinned", () => {
  const count = 9 * 7;
  function sheet(id: (i: number) => number, late = false) {
    const positions: number[][] = [];
    const triangles: number[] = [];
    for (let i = 0; i < count; i++) {
      const col = i % 9,
        row = Math.floor(i / 9);
      positions[id(i)] = [(col - 4) / 8, 0, row / 8];
      if (row === 6 || col === 8) continue;
      const b = i + 1,
        c = i + 9,
        d = c + 1;
      triangles.push(...(col < 4 ? [i, c, b, b, c, d] : [i, c, d, i, d, b]).map(id));
    }
    const m = new ModelMesh(engine);
    m.setPositions(positions.map(([x, y, z]) => new Vector3(x, y, z)));
    if (late) m.setTangents(positions.map(() => new Vector4(0, 0, 1, 1)));
    m.setIndices(new Uint16Array(triangles));
    m.addSubMesh(0, triangles.length);
    m.uploadData(true);
    const { component, root } = cloth(m);
    root.transform.setRotation(30, 0, 0);
    component.gravity.y = -9.81;
    component.tetherSlack = 0;
    if (late) component.setVertexPosition(id(0), new Vector3());
    component.setPins([{ vertex: id(0) }, { vertex: id(8) }]);
    if (late) component.reset();
    return component;
  }
  const shuffle = (i: number) => (i * 17 + 5) % count;
  const a = sheet((i) => i),
    b = sheet(shuffle, true);
  const far = entity();
  far.transform.setPosition(10, 0, 0);
  b.colliders = [far.addComponent(ClothSphereCollider)];
  const edges = b.getConstraintEdges();
  for (let i = 0; i < 80; i++) tick();
  const p = new Vector3(),
    q = new Vector3();
  for (let i = 0; i < count; i++) {
    expect(a.readVertex(i, p)).toBe(true);
    expect(b.readVertex(shuffle(i), q)).toBe(true);
    expect(Vector3.distance(p, q)).toBe(0);
    if (i % 9 === 4) expect(p.x).toBe(0);
  }
  expect(p.y).toBeLessThan(-0.1);
  b.readVertex(shuffle(58), q);
  b.setPins([]);
  tick();
  b.readVertex(shuffle(58), p);
  expect(Vector3.distance(p, q)).toBeLessThan(0.03);
  b.setPins([{ vertex: shuffle(54) }, { vertex: shuffle(62) }]);
  b.setVertexPosition(shuffle(4), new Vector3(0, 0.3, 0));
  tick();
  b.readVertex(shuffle(4), p);
  expect(p.y).toBeGreaterThan(0);
  b.readVertex(shuffle(54), p);
  expect(p.x).toBe(-0.5);
  expect(p.z).toBeCloseTo(0.75 * Math.cos(Math.PI / 6), 5);
  expect(b.getConstraintEdges()).toEqual(edges);
});
