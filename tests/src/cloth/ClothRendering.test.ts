import {
  Buffer,
  Camera,
  Color,
  DirectLight,
  EngineEventType,
  MeshRenderer,
  ModelMesh,
  SkinnedMeshRenderer,
  Skin,
  Matrix,
  PBRMaterial,
  PrimitiveMesh,
  RenderFace,
  Script,
  ShadowType,
  UnlitMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { Cloth, ClothRuntime } from "@galacean/engine-cloth";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { beforeEach, afterEach, beforeAll, expect, it, vi } from "vitest";

let engine: WebGLEngine;
let camera: Camera;
let canvas: HTMLCanvasElement;
let time: number;
beforeAll(() => ClothRuntime.initialize());
beforeEach(async () => {
  canvas = document.createElement("canvas");
  canvas.width = canvas.height = 96;
  time = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  engine = await WebGLEngine.create({
    canvas,
    shaderCompiler: new ShaderCompiler(),
    graphicDeviceOptions: { preserveDrawingBuffer: true }
  });
  const scene = engine.sceneManager.activeScene!;
  scene.background.solidColor = new Color(0, 0, 0, 1);
  const eye = scene.createRootEntity();
  eye.transform.setPosition(0, 0, 4);
  camera = eye.addComponent(Camera);
  camera.isOrthographic = true;
  camera.orthographicSize = 2;
  camera.enableHDR = false;
});
afterEach(() => {
  engine.destroy();
  vi.restoreAllMocks();
});
function tick() {
  time += 1000 / 60;
  engine.update();
}
function makeCloth(skinned = false, mesh = PrimitiveMesh.createPlane(engine, 1.6, 1.6)) {
  const entity = engine.sceneManager.activeScene!.createRootEntity();
  entity.transform.setRotation(90, 0, 0);
  const renderer = entity.addComponent(skinned ? SkinnedMeshRenderer : MeshRenderer);
  if (renderer instanceof SkinnedMeshRenderer) {
    const skin = new Skin("caster");
    skin.rootBone = entity;
    skin.bones = [entity];
    skin.inverseBindMatrices = [new Matrix()];
    renderer.skin = skin;
  }
  renderer.mesh = mesh;
  renderer.setMaterial(new UnlitMaterial(engine));
  const cloth = entity.addComponent(Cloth);
  cloth.gravity.set(0, 0, 0);
  return { entity, renderer, cloth };
}
function pixel(x = 48) {
  const gl = canvas.getContext("webgl2")!;
  const color = new Uint8Array(4);
  gl.readPixels(x, 48, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, color);
  expect(gl.getError()).toBe(gl.NO_ERROR);
  return [...color.slice(0, 3)];
}
function buffer(renderer: MeshRenderer) {
  const p = renderer["_overridePrimitive"]!;
  return p.vertexBufferBindings[p._vertexElementMap.POSITION.bindingIndex]!.buffer;
}
function vertices(stream: Buffer): Float32Array {
  const data = new Float32Array(stream.byteLength / 4);
  stream.getData(data);
  return data;
}

it("refreshes the drawn attributes when colors and tangents trade the same space", () => {
  const mesh = new ModelMesh(engine);
  mesh.setPositions([new Vector3(-1, 0, 1), new Vector3(1, 0, 1), new Vector3(0, 0, -1)]);
  mesh.setUVs([new Vector2(), new Vector2(1, 0), new Vector2(0, 1)]);
  mesh.addSubMesh(0, 3);
  mesh.uploadData(false);
  const colors = Array(3).fill(new Color(0, 0, 1, 1));
  mesh.setColors(colors);
  mesh.uploadData(false);
  const { renderer } = makeCloth(false, mesh);
  renderer.enableVertexColor = true;
  renderer.setMaterial(new PBRMaterial(engine));
  engine.sceneManager.activeScene!.createRootEntity().addComponent(DirectLight);
  tick();
  const blue = pixel();
  expect(blue[2]).toBeGreaterThan(blue[0] + 50);

  mesh.setColors(null);
  mesh.setTangents(Array(3).fill(new Vector4(1, 0, 0, 1)));
  mesh.uploadData(false);
  tick();
  expect(Math.min(...pixel())).toBeGreaterThan(50);

  mesh.setTangents(null);
  mesh.setColors(colors);
  mesh.uploadData(false);
  tick();
  expect(pixel()).toEqual(blue);
});

it("renders a mirrored, translated cloth once in world space with front-face culling and Charlie sheen", () => {
  const { entity, renderer, cloth } = makeCloth();
  entity.transform.setPosition(1, 0, 0);
  entity.transform.setScale(-1, 1, 1);
  const light = engine.sceneManager.activeScene!.createRootEntity();
  light.transform.setRotation(0, 65, 0);
  light.addComponent(DirectLight);
  const velvet = new PBRMaterial(engine);
  velvet.baseColor.set(0.1, 0.09, 0.08, 1);
  velvet.sheenColor.set(0, 0, 1, 1);
  velvet.sheenRoughness = 1;
  velvet.renderFace = RenderFace.Front;
  renderer.setMaterial(velvet);
  cloth.enabled = false;
  tick();
  const reference = pixel(72);
  expect(Math.max(...reference)).toBeGreaterThan(10);
  cloth.enabled = true;
  tick();
  const shaded = pixel(72);
  shaded.forEach((v, i) => expect(Math.abs(v - reference[i])).toBeLessThanOrEqual(2));
  expect(pixel(46)).toEqual([0, 0, 0]);
  expect(renderer.bounds.min.x).toBeCloseTo(0.2, 5);
  velvet.renderFace = RenderFace.Double;
  velvet.sheenColor.set(0, 0, 0, 1);
  tick();
  expect(shaded[2]).toBeGreaterThan(pixel(72)[2] + 2);
});

it("publishes once when spawned offscreen, then resumes after a camera sees it", () => {
  const { entity, renderer, cloth } = makeCloth();
  entity.transform.position.x = 15;
  cloth.gravity.y = -8;
  const upload = vi.spyOn(Buffer.prototype, "setData");
  tick();
  const stream = buffer(renderer);
  const uploads = () => upload.mock.contexts.filter((context) => context === stream).length;
  const initial = vertices(stream);
  expect(uploads()).toBe(1);
  expect(pixel()).toEqual([0, 0, 0]);
  tick();
  tick();
  tick();
  expect(uploads()).toBe(1);
  expect(vertices(stream)).toEqual(initial);

  camera.entity.transform.position.x = 15;
  tick();
  expect(uploads()).toBe(1);
  expect(Math.max(...pixel())).toBeGreaterThan(100);
  tick();
  expect(uploads()).toBe(2);
  expect(vertices(stream)[1]).toBeLessThan(initial[1]);
});

it("keeps simulating when a second active camera sees the cloth", () => {
  const { entity, renderer, cloth } = makeCloth();
  entity.transform.position.x = 15;
  cloth.gravity.y = -8;
  const eye = engine.sceneManager.activeScene!.createRootEntity();
  eye.transform.setPosition(15, 0, 4);
  const second = eye.addComponent(Camera);
  second.isOrthographic = true;
  second.orthographicSize = 2;
  second.enableHDR = false;
  second.priority = 1;
  tick();
  expect(camera._frustum.intersectsBox(renderer.bounds)).toBe(false);
  expect(Math.max(...pixel())).toBeGreaterThan(100);
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(2);
});

it("keeps simulating when only the shadow pass sees the cloth", () => {
  const scene = engine.sceneManager.activeScene!;
  scene.shadowDistance = 8;
  const light = scene.createRootEntity();
  light.transform.setRotation(0, 55, 0);
  light.addComponent(DirectLight).shadowType = ShadowType.Hard;
  const receiver = makeCloth();
  receiver.entity.transform.setScale(3, 1, 3);
  receiver.renderer.castShadows = false;
  receiver.renderer.setMaterial(new PBRMaterial(engine));
  const { entity, renderer, cloth } = makeCloth();
  entity.transform.setScale(0.5, 1, 0.5);
  entity.transform.setPosition(2.8, 0, 1.5);
  cloth.gravity.y = -2;

  tick();
  expect(camera._frustum.intersectsBox(renderer.bounds)).toBe(false);
  expect(renderer._renderFrameCount).toBe(engine.time.frameCount);
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(renderer._renderFrameCount).toBe(engine.time.frameCount);

  renderer.castShadows = false;
  const lastShadowFrame = engine.time.frameCount;
  tick();
  tick();
  expect(renderer._renderFrameCount).toBe(lastShadowFrame);
  expect(upload).toHaveBeenCalledTimes(3);
});

it("updates bounds when an anchor moves cloth that has never been seen", () => {
  const { entity, renderer, cloth } = makeCloth();
  entity.transform.position.x = 15;
  const anchor = engine.sceneManager.activeScene!.createRootEntity();
  cloth.setPins([0, 1, 2, 3].map((vertex) => ({ vertex, target: anchor })));
  tick();
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  expect(upload).not.toHaveBeenCalled();
  anchor.transform.position.x = 2;
  tick();
  expect(upload).toHaveBeenCalledTimes(1);
  expect(renderer.bounds.max.x).toBeCloseTo(17.8, 4);
  expect(renderer._renderFrameCount).toBeUndefined();
  tick();
  expect(upload).toHaveBeenCalledTimes(1);
});

it("can opt out of culling sleep before the first update", () => {
  const { entity, renderer, cloth } = makeCloth();
  entity.transform.position.x = 15;
  cloth.gravity.y = -8;
  cloth.sleepWhenCulled = false;
  tick();
  const stream = buffer(renderer);
  const initial = vertices(stream);
  const upload = vi.spyOn(stream, "setData");
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(vertices(stream)[1]).toBeLessThan(initial[1]);
  expect(renderer._renderFrameCount).toBeUndefined();
});

it("waits for a renderable camera before sleeping and resets that observation when rendering stops", () => {
  const { entity, renderer } = makeCloth();
  entity.transform.position.x = 15;
  camera.enabled = false;
  tick();
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  expect(upload).toHaveBeenCalledTimes(1);
  camera.viewport.z = 0;
  camera.enabled = true;
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(3);
  camera.viewport.z = 1;
  tick(); // Give the camera one render after its viewport becomes nonzero.
  tick();
  expect(upload).toHaveBeenCalledTimes(4);
  camera.viewport.w = 0;
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(6);
  camera.viewport.w = 1;
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(7);
});

it("sleeps offscreen, then wakes in the frame a late-update anchor pulls the fabric into view", () => {
  const { renderer, cloth } = makeCloth();
  const anchor = engine.sceneManager.activeScene!.createRootEntity();
  let x = 0;
  class MoveAnchor extends Script {
    override onLateUpdate(): void {
      this.entity.transform.position.x = x;
    }
  }
  anchor.addComponent(MoveAnchor);
  cloth.setPins([0, 1, 2, 3].map((vertex) => ({ vertex, target: anchor })));
  tick();
  expect(Math.max(...pixel())).toBeGreaterThan(100);
  x = 15;
  tick();
  tick();
  tick();
  expect(pixel()).toEqual([0, 0, 0]);
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  tick();
  expect(upload).not.toHaveBeenCalled();
  // One movement can span multiple display frames when the solver runs at a lower rate; skipped frames skip GPU upload.
  cloth.solverFrequency = 30;
  x = 0;
  tick();
  tick();
  expect(upload).toHaveBeenCalledTimes(1);
  expect(Math.max(...pixel())).toBeGreaterThan(100);
  expect(renderer.bounds.max.x).toBeCloseTo(0.8, 4);
});

it("preserves world-space simulated pose when an unpinned sleeping cloth owner moves until explicit reset", () => {
  const { entity, renderer, cloth } = makeCloth();
  cloth.gravity.y = -2;
  tick();
  camera.entity.transform.position.x = 15;
  tick();
  tick();
  tick();
  const sleepingY = renderer.bounds.min.y;
  expect(sleepingY).toBeLessThan(-0.8);
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  expect(upload).not.toHaveBeenCalled();
  entity.transform.position.x = 15;
  tick();
  expect(upload).not.toHaveBeenCalled();
  expect(renderer.bounds.min.y).toBeCloseTo(sleepingY, 5);
  expect(renderer.bounds.max.x).toBeCloseTo(0.8, 4);
  cloth.reset();
  tick();
  expect(renderer.bounds.max.x).toBeCloseTo(15.8, 4);
  expect(Math.max(...pixel())).toBeGreaterThan(100);
});

it("restores active and sleeping cloth and rebuilds only the plane whose geometry changed", async () => {
  const active = makeCloth();
  const sleeping = makeCloth();
  const plane = PrimitiveMesh.createPlane(engine, 2, 2, { keepMeshData: true });
  const points = plane.getPositions()!;
  points[1].copyFrom(points[0]);
  plane.setPositions(points);
  const originalIndices = plane.getIndices()!;
  plane.setIndices(Uint32Array.from(originalIndices));
  plane.uploadData(false);
  const edited = makeCloth(false, plane);
  edited.entity.transform.position.x = -15;
  active.cloth.gravity.y = -5;
  sleeping.cloth.setPins([0, 1, 2, 3].map((vertex) => ({ vertex })));
  tick();
  sleeping.entity.transform.position.x = 15;
  tick();
  tick();
  tick();
  const buffers = [buffer(active.renderer), buffer(sleeping.renderer)];
  const read = () => buffers.map(vertices);
  const sleepingUpload = vi.spyOn(buffers[1], "setData");
  tick();
  expect(sleepingUpload).not.toHaveBeenCalled();
  const before = read();
  const activeY = active.renderer.bounds.min.y;
  expect(activeY).toBeLessThan(-0.8);
  expect(edited.cloth.particleCount).toBe(3);
  expect(sleeping.renderer.bounds.min.x).toBeGreaterThan(14);
  const lost = new Promise((resolve) => engine.once(EngineEventType.DeviceLost, resolve));
  engine.forceLoseDevice();
  await lost;
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const restored = new Promise((resolve) => engine.once(EngineEventType.DeviceRestored, resolve));
  engine.forceRestoreDevice();
  await restored;
  // Deleting an old-context program can leave INVALID_OPERATION on the restored context.
  const gl = canvas.getContext("webgl2")!;
  expect([gl.NO_ERROR, gl.INVALID_OPERATION]).toContain(gl.getError());
  expect(read()).toEqual(before);
  expect(sleepingUpload).toHaveBeenCalledTimes(1);
  tick();
  expect(active.renderer.bounds.min.y).toBeLessThan(activeY);
  expect(edited.cloth.particleCount).toBe(4);
  expect(plane.getIndices()).toEqual(originalIndices);
  expect(Math.max(...pixel())).toBeGreaterThan(100);
  expect(sleepingUpload).toHaveBeenCalledTimes(1);
}, 15000);

it.each([false, true])("casts and receives a shadow with world-space streams (skinned caster %s)", (skinned) => {
  const scene = engine.sceneManager.activeScene!;
  scene.shadowDistance = 8;
  const light = scene.createRootEntity();
  light.transform.setRotation(0, 55, 0);
  light.addComponent(DirectLight).shadowType = ShadowType.Hard;
  const receiver = makeCloth();
  receiver.entity.transform.setScale(3, 1, 3);
  receiver.renderer.castShadows = false;
  const material = new PBRMaterial(engine);
  material.roughness = 1;
  receiver.renderer.setMaterial(material);
  const caster = makeCloth(skinned);
  caster.entity.transform.setScale(0.5, 1, 0.5);
  caster.entity.transform.setPosition(0.5, 0, 0.75);
  caster.renderer.receiveShadows = false;
  function image() {
    tick();
    const gl = canvas.getContext("webgl2")!;
    const bytes = new Uint8Array(96 * 96 * 4);
    gl.readPixels(0, 0, 96, 96, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    expect(gl.getError()).toBe(0);
    return bytes;
  }
  const shadowed = image();
  caster.renderer.castShadows = false;
  const lit = image();
  let darker = 0;
  for (let i = 0; i < lit.length; i += 4) if (lit[i] - shadowed[i] > 20) darker++;
  expect(darker).toBeGreaterThan(60);
  caster.renderer.castShadows = true;
  receiver.renderer.receiveShadows = false;
  expect(image()).toEqual(lit);
});

it("wakes offscreen cloth when its inertia reference moves into view", () => {
  const { entity, renderer, cloth } = makeCloth();
  cloth.inertiaScale = 0;
  tick();
  entity.transform.position.x = 15;
  tick();
  tick();
  tick();
  const upload = vi.spyOn(buffer(renderer), "setData");
  tick();
  expect(upload).not.toHaveBeenCalled();
  expect(renderer.isCulled).toBe(true);
  entity.transform.position.x = 0;
  tick();
  expect(upload).toHaveBeenCalledTimes(1);
  expect(Math.max(...pixel())).toBeGreaterThan(100);
});

it("keeps a visible cloth moving when the last camera stops rendering", () => {
  const { renderer, cloth } = makeCloth();
  cloth.gravity.y = -8;
  tick();
  expect(Math.max(...pixel())).toBeGreaterThan(100);
  camera.enabled = false;
  tick();
  const y = renderer.bounds.min.y;
  tick();
  expect(renderer.bounds.min.y).toBeLessThan(y);
  camera.enabled = true;
  tick();
  expect(cloth.isSleeping).toBe(false);
});

it("allows only one active cloth to own a renderer at a time", () => {
  const { entity, renderer, cloth } = makeCloth();
  tick();
  const original = buffer(renderer);
  const other = entity.addComponent(Cloth);
  expect(() => other.addImpulse(other.gravity)).toThrow(/one active Cloth/);
  other.enabled = false;
  expect(buffer(renderer)).toBe(original);
  cloth.enabled = false;
  other.enabled = true;
  tick();
  expect(buffer(renderer)).not.toBe(original);
});
