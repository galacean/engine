import {
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Camera,
  MeshRenderer,
  MeshTopology,
  ModelMesh,
  Plane,
  PrimitiveMesh,
  SkinnedMeshRenderer,
  Vector2,
  Vector3,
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
  ClothBoxCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider
} from "@galacean/engine-cloth";
import { bakeTopology } from "../../../packages/cloth/src/TopologyBaker";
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
  expect(() =>
    component.setPins([
      { vertex: 0, target: anchor },
      { vertex: 3, target: entity() }
    ])
  ).toThrow(/welded/);
  anchor.transform.position.x = 0.5;
  tick();
  v = vertices(renderer);
  expect(v[0]).toBeCloseTo(0.5, 5);
  expect([...v.slice(0, 3)]).toEqual([...v.slice(18, 21)]);
  component.weldVertices = false;
  tick();
  expect(vertices(renderer)[21 + 2]).not.toBeCloseTo(vertices(renderer)[3 + 2], 2);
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
  const old = ClothRuntime._api.memory.buffer;
  ClothRuntime._api.memory.grow(2);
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
    ? PrimitiveMesh.createPlane(engine, 2, 2, 2, 2)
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
  const memory = ClothRuntime._api.memory;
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
  component.setPins([], "colorRed");
  tick();
  expect(vertices(renderer)[0]).toBe(-1);
  root.transform.position.x = 1;
  tick();
  const output = vertices(renderer);
  expect(output[0]).toBeCloseTo(0, 5);
  expect(output[6]).toBeCloseTo(1 + 128 / 255, 5);
  expect(output[12]).toBeCloseTo(0, 5);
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
  expect(defaults.collisionMassScale).toBe(0);
  expect(defaults.compressionCompliance).toBeNull();
  expect(defaults.tetherStiffness).toBe(1);
  expect(defaults.angularInertia).toBe(1);
  expect(defaults.centrifugalInertia).toBe(1);
  expect(defaults.virtualParticles).toBe(false);
  expect(defaults.linearInertia).toEqual(new Vector3(1, 1, 1));

  // Virtual particles catch a small sphere at the quad center without touching vertices.
  const withoutVp = cloth(quad);
  const withVp = cloth(quad);
  withoutVp.component.gravity.set(0, 0, 0);
  withVp.component.gravity.set(0, 0, 0);
  withVp.component.virtualParticles = true;
  const s = entity().addComponent(ClothSphereCollider);
  s.radius = 0.1;
  s.entity.transform.setPosition(0, 0.02, 0);
  withoutVp.component.colliders = [s];
  withVp.component.colliders = [s];
  tick();
  expect(vertices(withoutVp.renderer)[1]).toBeCloseTo(0, 5);
  expect(vertices(withVp.renderer)[1]).toBeLessThan(-0.02);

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

it("resolves inter-cloth collision within matching groups and wakes sleeping cloths", () => {
  const sheetA = mesh(
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 0, 1]
    ],
    new Uint8Array([0, 1, 2])
  );
  const sheetB = mesh(
    [
      [0, 0.05, 0],
      [1, 0.05, 0],
      [0, 0.05, 1]
    ],
    new Uint8Array([0, 1, 2])
  );

  // Matching group separates A and B and wakes sleeping B.
  const a = cloth(sheetA).component;
  const b = cloth(sheetB).component;
  a.sleepWhenCulled = b.sleepWhenCulled = false;
  a.gravity.set(0, 0, 0);
  b.gravity.set(0, 0, 0);
  b.sleepThreshold = 0.1;
  for (let i = 0; i < 30; i++) {
    clock += 1000 / 60;
    engine.update();
  }
  expect(b.isSleeping).toBe(true);

  a.interCollisionDistance = 0.3;
  a.interCollisionStiffness = 1;
  a.interCollisionGroup = 7;
  b.interCollisionDistance = 0.3;
  b.interCollisionStiffness = 1;
  b.interCollisionGroup = 7;

  clock += 1000 / 60;
  engine.update();
  expect(b.isSleeping).toBe(false);
  const pa = vertices(a.renderer!);
  const pb = vertices(b.renderer!);
  expect(pb[1] - pa[1]).toBeGreaterThan(0.28);

  // Mismatched groups do not collide.
  const c = cloth(sheetA).component;
  const d = cloth(sheetB).component;
  c.sleepWhenCulled = d.sleepWhenCulled = false;
  c.gravity.set(0, 0, 0);
  d.gravity.set(0, 0, 0);
  c.interCollisionDistance = 0.3;
  c.interCollisionStiffness = 1;
  c.interCollisionGroup = 1;
  d.interCollisionDistance = 0.3;
  d.interCollisionStiffness = 1;
  d.interCollisionGroup = 2;
  clock += 1000 / 60;
  engine.update();
  expect(vertices(c.renderer!)[1]).toBeCloseTo(0, 5);
  expect(vertices(d.renderer!)[1]).toBeCloseTo(0.05, 5);
});

it("stops fast spheres from tunneling when continuousCollision is enabled", () => {
  const tri = mesh(
    [
      [0, 0, 0],
      [0.5, 0, 0],
      [0, 0, 0.5]
    ],
    new Uint8Array([0, 1, 2])
  );
  const makeTest = (ccd: boolean) => {
    const actor = cloth(tri);
    actor.component.sleepWhenCulled = false;
    actor.component.gravity.set(0, 0, 0);
    actor.component.solverFrequency = 60;
    actor.component.continuousCollision = ccd;
    const s = entity().addComponent(ClothSphereCollider);
    s.radius = 0.1;
    s.entity.transform.setPosition(0, 1, 0);
    actor.component.colliders = [s];
    return { actor, s };
  };

  const discrete = makeTest(false);
  const ccd = makeTest(true);
  clock += 1000 / 60;
  engine.update();

  // Sweep both spheres from y = +1 to y = -1 straight through y = 0 in a single 60 Hz substep.
  discrete.s.entity.transform.setPosition(0, -1, 0);
  ccd.s.entity.transform.setPosition(0, -1, 0);
  clock += 1000 / 60;
  engine.update();

  const discreteY = vertices(discrete.actor.renderer)[1];
  const ccdY = vertices(ccd.actor.renderer)[1];
  expect(Math.abs(discreteY)).toBeLessThan(0.01);
  expect(ccdY).toBeLessThan(-1.05);
});

it("supports ClothConvexCollider with non-uniform scale, moving friction, and partial substeps", () => {
  const pt = mesh(
    [
      [0.1, 0.2, 0],
      [2, 2, 0],
      [2, 2.5, 0]
    ],
    new Uint8Array([0, 1, 2])
  );
  const { component, renderer } = cloth(pt);
  component.sleepWhenCulled = false;
  component.gravity.set(0, 0, 0);
  component.stretchCompliance = 10;
  component.tetherSlack = 10;
  component.solverFrequency = 40;
  component.setPins([{ vertex: 1 }, { vertex: 2 }]);

  const convex = entity().addComponent(ClothConvexCollider);
  convex.friction = 0.8;
  convex.setPlanes([
    new Plane(new Vector3(1, 0, 0), -0.5),
    new Plane(new Vector3(-1, 0, 0), -0.5),
    new Plane(new Vector3(0, 1, 0), -0.5),
    new Plane(new Vector3(0, -1, 0), -0.5),
    new Plane(new Vector3(0, 0, 1), -0.5),
    new Plane(new Vector3(0, 0, -1), -0.5)
  ]);
  expect(convex.planes).toHaveLength(6);
  expect(convex.boundingRadius).toBe(Infinity);
  // Scale Y by 0.5 so +Y face moves from y = 0.5 to y = 0.25.
  convex.entity.transform.setScale(1, 0.5, 1);
  component.colliders = [convex];

  // Step 1/30 s at 40 Hz -> 1 step with t = 0.75 < 1 (exercises advanceHistory with boundingRadius = Infinity).
  clock += 1000 / 30;
  engine.update();
  let out = vertices(renderer);
  expect(out.every(Number.isFinite)).toBe(true);
  expect(out[1]).toBeCloseTo(0.25 + component.collisionMargin, 4);

  // Move collider along +X and slightly +Y on partial substep so contact persists and friction drags particle 0.
  convex.entity.transform.setPosition(0.3, 0.05, 0);
  clock += 1000 / 30;
  engine.update();
  out = vertices(renderer);
  expect(out.every(Number.isFinite)).toBe(true);
  expect(out[0]).toBeGreaterThan(0.11);
  // Far vertices outside convex half-spaces remain untouched.
  expect(out[6]).toBeCloseTo(2, 5);
  expect(out[7]).toBeCloseTo(2, 5);
});

it("clones ClothHeightfieldCollider without double-freeing WASM blobs and ignores destroyed colliders", () => {
  const { component, renderer } = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  component.sleepWhenCulled = false;
  component.gravity.set(0, -9.81, 0);

  const hfEntity = entity();
  const hf = hfEntity.addComponent(ClothHeightfieldCollider);
  hf.setHeights([0, 0, 0, 0], 2, 2, 4, 4);
  component.colliders = [hf];
  tick();

  // Cloning a used heightfield must give the clone an independent WASM blob so destroying the clone keeps original working.
  const hfCloneEnt = hfEntity.clone();
  engine.sceneManager.activeScene!.addRootEntity(hfCloneEnt);
  const hfClone = hfCloneEnt.getComponent(ClothHeightfieldCollider)!;
  component.colliders = [hf, hfClone];
  tick();
  hfCloneEnt.destroy();

  component.colliders = [hf];
  for (let i = 0; i < 4; i++) tick();
  expect(vertices(renderer)[1]).toBeGreaterThanOrEqual(-0.02);

  // Keeping a destroyed heightfield in cloth.colliders must not re-allocate a WASM blob on later ticks.
  hfEntity.destroy();
  const api = ClothRuntime._api;
  const blobCreate = vi.fn(api.cloth_blob_create);
  const spy = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue({
    ...api,
    cloth_blob_create: blobCreate
  });
  try {
    tick();
    tick();
    expect(blobCreate).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it("handles interCollisionFilter destroying or disabling the peer Cloth mid-callback", () => {
  const a = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  const b = cloth(PrimitiveMesh.createPlane(engine, 2, 2));
  a.component.sleepWhenCulled = b.component.sleepWhenCulled = false;
  a.component.interCollisionDistance = b.component.interCollisionDistance = 0.2;
  a.component.interCollisionStiffness = b.component.interCollisionStiffness = 0.5;
  a.component.interCollisionFilter = (other) => {
    other.enabled = false;
    return true;
  };
  expect(() => {
    tick();
    tick();
  }).not.toThrow();
  expect(b.renderer["_overridePrimitive"]).toBeNull();
});
