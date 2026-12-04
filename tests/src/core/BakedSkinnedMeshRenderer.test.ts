import {
  AnimationClip,
  AnimationVector3Curve,
  BakedAnimationTexture,
  BakedSkinnedMeshRenderer,
  BlinnPhongMaterial,
  DepthTextureMode,
  DirectLight,
  ShadowType,
  Camera,
  Color,
  Entity,
  Matrix,
  ModelMesh,
  PBRMaterial,
  Skin,
  SkinnedMeshRenderer,
  Transform,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine,
  WrapMode
} from "@galacean/engine";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let engine: WebGLEngine,
  root: Entity,
  gl: WebGL2RenderingContext,
  mesh: ModelMesh,
  material: UnlitMaterial,
  animation: BakedAnimationTexture;
let move: AnimationClip;
let source: SkinnedMeshRenderer;

beforeEach(async () => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  engine = await WebGLEngine.create({ canvas, graphicDeviceOptions: { preserveDrawingBuffer: true } });
  gl = canvas.getContext("webgl2")!;
  root = engine.sceneManager.activeScene.createRootEntity();
  engine.sceneManager.activeScene.background.solidColor = new Color(0, 0, 0, 1);
  const camera = root.createChild().addComponent(Camera);
  camera.entity.transform.setPosition(0, 0, 3);
  camera.isOrthographic = true;
  camera.orthographicSize = 1;
  camera.enableHDR = false;
  mesh = new ModelMesh(engine);
  const positions = [new Vector3(-0.09, -0.09, 0), new Vector3(0.09, -0.09, 0), new Vector3(0, 0.12, 0)];
  mesh.setPositions(positions);
  mesh.setNormals(positions.map(() => new Vector3(0, 0, 1)));
  mesh.setBoneIndices(positions.map(() => new Vector4(0, 1, 0, 0)));
  mesh.setBoneWeights(positions.map(() => new Vector4(0.5, 0.5, 0, 0)));
  mesh.setIndices(new Uint16Array([0, 1, 2]));
  mesh.addSubMesh(0, 3);
  mesh.bounds.min.set(-0.09, -0.09, 0);
  mesh.bounds.max.set(0.09, 0.12, 0);
  mesh.uploadData(false);
  const template = root.createChild();
  source = template.addComponent(SkinnedMeshRenderer);
  source.enabled = false;
  const skin = new Skin("skin");
  skin.bones = [template, template.createChild("limb")];
  skin.inverseBindMatrices = [new Matrix(), new Matrix()];
  source.skin = skin;
  source.mesh = mesh;
  move = new AnimationClip("move");
  const curve = new AnimationVector3Curve();
  curve.addKey({ time: 0, value: new Vector3() });
  curve.addKey({ time: 1.25, value: new Vector3(0, 1.5, 0) });
  move.addCurveBinding("limb", Transform, "position", curve);
  animation = BakedAnimationTexture.bake(template, source, [move, new AnimationClip("rest")], 2);
  material = new UnlitMaterial(engine);
});
afterEach(() => {
  vi.restoreAllMocks();
  engine.destroy();
});

function attach(x: number, time: number, asset = animation) {
  const r = root.createChild().addComponent(BakedSkinnedMeshRenderer);
  r.entity.transform.setPosition(x, 0, 0);
  r.mesh = mesh;
  r.setMaterial(material);
  r.bakedAnimation = asset;
  r.speed = 0;
  r.play("move");
  r.currentTime = time;
  return r;
}
function red(x: number, y: number) {
  const p = new Uint8Array(4);
  gl.readPixels(Math.round(64 + x * 64), Math.round(64 + y * 64), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
  expect(gl.getError()).toBe(gl.NO_ERROR);
  return p[0];
}
it("shares draws by texture, interpolates each instance, and draws a singleton normally", () => {
  const a = attach(-0.75, 0);
  const b = attach(-0.25, 0.625);
  const batch = vi.spyOn(gl, "drawElementsInstanced");
  const single = vi.spyOn(gl, "drawElements");
  engine.update();
  expect(batch.mock.calls.map((call) => call[4])).toEqual([2]);
  expect(single).toHaveBeenCalledTimes(0);
  expect(red(-0.75, 0)).toBe(255);
  expect(red(-0.25, 0.375)).toBe(255);
  expect(red(-0.25, 0)).toBe(0);
  b.enabled = false;
  batch.mockClear();
  engine.update();
  expect(batch).toHaveBeenCalledTimes(0);
  expect(single).toHaveBeenCalledTimes(1);
  expect(red(-0.75, 0)).toBe(255);
  expect(red(-0.25, 0.375)).toBe(0);
  b.enabled = true;
  const opposite = new AnimationClip("move");
  const curve = new AnimationVector3Curve();
  curve.addKey({ time: 0, value: new Vector3(0, -1, 0) });
  opposite.addCurveBinding("limb", Transform, "position", curve);
  const other = BakedAnimationTexture.bake(source.entity, source, [opposite]);
  attach(0.25, 0, other).priority = attach(0.75, 0, other).priority = 1;
  batch.mockClear();
  engine.update();
  expect(batch.mock.calls.map((call) => call[4])).toEqual([2, 2]);
  for (const x of [0.25, 0.75]) expect(red(x, -0.5)).toBe(255);
  expect(red(-0.25, 0.375)).toBe(255);
  expect(red(-0.75, 0)).toBe(255);
});
it("scrubs, wraps backwards, clamps exact ends and interrupts fades at destination time", () => {
  const r = attach(0, 0);
  const p = r.shaderData.getVector4("renderer_BakedSkinParam");
  r.bakedAnimation = null;
  expect(() => r.play("missing")).toThrow("missing");
  r.bakedAnimation = animation;
  r.update(1);
  expect([r.currentClipName, r.currentTime, p.x]).toEqual([null, 0, 0]);
  expect(() => r.crossFade("missing", 1)).toThrow("missing");
  r.crossFade("move", 1);
  r.currentTime = 1.25;
  expect([r.currentTime, p.x]).toEqual([0, 0]);
  r.crossFade("rest", 0);
  expect([r.currentClipName, p.x]).toEqual(["rest", 4]);
  r.play("move");
  r.speed = -1;
  r.update(0.25);
  expect(p.x).toBeCloseTo(2.4);
  r.wrapMode = WrapMode.Once;
  r.currentTime = 4;
  expect(p.x).toBe(3);
  r.update(2);
  expect(p.x).toBe(0);
  r.speed = 0;
  r.currentTime = 0.625;
  r.crossFade("rest", 1);
  expect([p.x, p.y, p.z]).toEqual([1.5, 4, 0]);
  r.update(0.5);
  expect(p.z).toBe(0.5);
  engine.time.timeScale = 0;
  engine.update();
  expect(red(0, 0.1875)).toBe(255);
  r.crossFade("move", 1, 0.5);
  expect([p.x, p.y, p.z]).toEqual([4, 1.5, 0]);
  r.update(1);
  expect([p.x, p.z, r.currentTime]).toEqual([1.5, 0, 0.625]);
  r.crossFade("rest", 1);
  r.currentTime = 0;
  expect([p.x, p.z, r.currentTime]).toEqual([4, 0, 0]);
});
it("keeps cloned playback, bounds and texture ownership independent", () => {
  const r = attach(0, 0.625);
  r.entity.transform.setPosition(0, -1.2, 0);
  const clone = r.entity.clone();
  root.addChild(clone);
  const c = clone.getComponent(BakedSkinnedMeshRenderer)!;
  expect(animation.refCount).toBe(2);
  expect(c.currentTime).toBe(0.625);
  expect(c.shaderData.getVector4("renderer_BakedSkinParam")).not.toBe(
    r.shaderData.getVector4("renderer_BakedSkinParam")
  );
  r.currentTime = 0;
  r.entity.destroy();
  engine.update();
  expect(red(0, -0.825)).toBe(255);
  expect(animation.refCount).toBe(1);
  const texture = animation._texture;
  c.bakedAnimation = null;
  engine.resourceManager.gc();
  engine.update();
  expect(animation.destroyed).toBe(true);
  expect(texture.destroyed).toBe(true);
});

it.each([
  ["PBR", PBRMaterial],
  ["BlinnPhong", BlinnPhongMaterial]
] as const)("renders the posed geometry with %s", (_, Type) => {
  const r = attach(0, 0.625);
  const m = new Type(engine);
  m.emissiveColor.set(1, 1, 1, 1);
  r.setMaterial(m);
  engine.update();
  expect(red(0, 0.375)).toBeGreaterThan(100);
  expect(red(0, 0)).toBe(0);
});

it("moves the depth and shadow silhouettes away from the bind-pose pixel", async () => {
  const scene = engine.sceneManager.activeScene;
  scene.shadowDistance = 6;
  const camera = root.getComponentsIncludeChildren(Camera, [])[0];
  camera.depthTextureMode = DepthTextureMode.PrePass;
  root.createChild().addComponent(DirectLight).shadowType = ShadowType.Hard;
  const r = attach(0, 0);
  engine.update();
  const shadowTexture = scene.shaderData.getTexture("scene_ShadowMap")!;
  const shadowMatrix = scene.shaderData.getFloatArray("scene_ShadowMatrices");
  const draw = gl.drawElements.bind(gl);
  let probeY = 0;
  const queries: WebGLQuery[] = [];
  vi.spyOn(gl, "drawElements").mockImplementation((...args) => {
    const [, , width, height] = gl.getParameter(gl.VIEWPORT);
    const shadow = width === shadowTexture.width;
    const x = Math.floor(width * (shadow ? shadowMatrix[12] : 0.5));
    const offscreen = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== null;
    const y = Math.floor(
      height * (shadow ? shadowMatrix[13] + shadowMatrix[5] * probeY : 0.5 + (offscreen ? -0.5 : 0.5) * probeY)
    );
    const scissor = gl.getParameter(gl.SCISSOR_BOX);
    const enabled = gl.isEnabled(gl.SCISSOR_TEST);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, 1, 1);
    const query = gl.createQuery()!;
    queries.push(query);
    gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
    draw(...args);
    gl.endQuery(gl.ANY_SAMPLES_PASSED);
    gl.scissor(scissor[0], scissor[1], scissor[2], scissor[3]);
    if (!enabled) gl.disable(gl.SCISSOR_TEST);
  });
  engine.update();
  r.currentTime = 0.625;
  engine.update();
  probeY = 0.375;
  engine.update();
  expect(queries.length).toBe(9);
  for (const [i, query] of queries.entries()) {
    await vi.waitFor(() => expect(gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)).toBe(true));
    expect(Boolean(gl.getQueryParameter(query, gl.QUERY_RESULT))).toBe(i < 3 || i >= 6);
    gl.deleteQuery(query);
  }
  expect(gl.getError()).toBe(gl.NO_ERROR);
});
