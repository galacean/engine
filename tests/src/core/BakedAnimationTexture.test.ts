import {
  AnimationClip,
  AnimationFloatCurve,
  AnimationVector3Curve,
  AnimationQuaternionCurve,
  BakedAnimationTexture,
  Camera,
  Matrix,
  ModelMesh,
  Quaternion,
  Script,
  Skin,
  SkinnedMeshRenderer,
  Transform,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, beforeEach, expect, it } from "vitest";

let engine: WebGLEngine;
beforeEach(async () => {
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
});
afterEach(() => engine.destroy());

function pixels(asset: BakedAnimationTexture) {
  const texture = asset._texture;
  const result = new Float32Array(texture.width * texture.height * 4);
  texture.getPixelBuffer(result);
  return result;
}

it("matches live two-bone skinning in the initial root space without dispatching source bindings", () => {
  const parent = engine.sceneManager.activeScene.createRootEntity();
  parent.transform.setPosition(2, 1, -1);
  parent.transform.setRotation(0, 20, 35);
  const root = parent.createChild("model");
  root.transform.setPosition(1, 0, 0);
  const arm = root.createChild("Armature");
  arm.transform.setRotation(-90, 0, 0);
  arm.transform.setScale(0.01, 0.01, 0.01);
  const limb = arm.createChild("limb");
  limb.transform.setPosition(1, 2, 3);
  const source = root.addComponent(SkinnedMeshRenderer);
  const mesh = new ModelMesh(engine);
  mesh.setPositions([new Vector3()]);
  mesh.setBoneIndices([new Vector4(0, 1, 0, 0)]);
  mesh.setBoneWeights([new Vector4(0.25, 0.75, 0, 0)]);
  source.mesh = mesh;
  source.setMaterial(new UnlitMaterial(engine));
  const skin = new Skin("rig");
  skin.bones = [arm, limb];
  skin.inverseBindMatrices = skin.bones.map((b) =>
    b.transform.worldMatrix.clone().invert().multiply(root.transform.worldMatrix)
  );
  source.skin = skin;
  class Listener extends Script {
    calls = 0;
    set value(v: number) {
      this.calls++;
    }
  }
  const listener = root.addComponent(Listener);
  const a = new AnimationClip("a");
  const b = new AnimationClip("b");
  const motion = new AnimationVector3Curve();
  motion.addKey({ time: 0, value: new Vector3(1, 0, 0) });
  motion.addKey({ time: 1, value: new Vector3(2, 1, 0) });
  a.addCurveBinding("", Transform, "position", motion);
  const euler = new AnimationVector3Curve();
  euler.addKey({ time: 0, value: new Vector3(5, 10, 30) });
  euler.addKey({ time: 1, value: new Vector3(40, 30, 20) });
  a.addCurveBinding("Armature/limb", Transform, "rotation", euler);
  const quat = new AnimationQuaternionCurve();
  quat.addKey({ time: 0, value: new Quaternion() });
  quat.addKey({ time: 1, value: new Quaternion(0, 0, 1, 0) });
  b.addCurveBinding("Armature/limb", Transform, "rotationQuaternion", quat);
  const scale = new AnimationVector3Curve();
  scale.addKey({ time: 0, value: new Vector3(1, 1, 1) });
  scale.addKey({ time: 1, value: new Vector3(2, 3, 4) });
  b.addCurveBinding("Armature/limb", Transform, "scale", scale);
  const other = new AnimationFloatCurve();
  other.addKey({ time: 0, value: 0.25 });
  a.addCurveBinding("", Listener, "value", other);
  a.addCurveBinding("", SkinnedMeshRenderer, "getMaterial().baseColor.r", other);
  const flags = [root, arm, limb].map((node) => node.transform.registerWorldChangeFlag());
  flags.forEach((flag) => (flag.flag = false));
  const initial = root.transform.worldMatrix.clone().invert();
  const data = pixels(BakedAnimationTexture.bake(root, source, [a, b], 2));
  const swapped = pixels(BakedAnimationTexture.bake(root, source, [b, a], 2));
  expect(data.slice(0, 72)).toEqual(swapped.slice(72));
  expect(data.slice(72)).toEqual(swapped.slice(0, 72));
  expect(data.some((n) => n !== 0)).toBe(true);
  expect(flags.map((flag) => flag.flag)).toEqual([false, false, false]);
  expect(listener.calls).toBe(0);
  expect((source.getMaterial() as UnlitMaterial).baseColor.r).toBe(1);
  // Advance the live renderer once per sample. Its palette is relative to the animated
  // model, so restore its live model matrix before comparing in the initial root space.
  const camera = parent.createChild().addComponent(Camera);
  camera.enableFrustumCulling = false;
  const liveClip = new AnimationClip("live");
  liveClip.addCurveBinding("", Transform, "position", motion);
  liveClip.addCurveBinding("Armature/limb", Transform, "rotation", euler);
  const baselineRoot = root.transform.position.clone();
  for (let f = 0; f < 6; f++) {
    if (f === 3) root.transform.position = baselineRoot;
    (f < 3 ? liveClip : b).sampleAnimation(root, (f % 3) / 2);
    engine.update();
    for (let bone = 0; bone < 2; bone++) {
      const live = new Matrix();
      live.copyFromArray(skin._skinMatrices, bone * 16);
      const expected = initial.clone().multiply(root.transform.worldMatrix).multiply(live).elements;
      for (let row = 0; row < 3; row++)
        for (let col = 0; col < 4; col++)
          expect(data[(f * 2 + bone) * 12 + row * 4 + col]).toBeCloseTo(expected[col * 4 + row], 4);
    }
  }
});

it("rejects invalid assets and identifies the oversized texture or unsupported binding", () => {
  const root = engine.sceneManager.activeScene.createRootEntity();
  const source = root.addComponent(SkinnedMeshRenderer);
  const clip = new AnimationClip("run");
  const bake = (clips = [clip], rate = 30) => BakedAnimationTexture.bake(root, source, clips, rate);
  expect(() => bake()).toThrow(/mesh/i);
  source.mesh = new ModelMesh(engine);
  source.skin = new Skin("empty");
  expect(() => bake()).toThrow(/bones/i);
  source.skin.bones = [root];
  source.skin.inverseBindMatrices = [new Matrix()];
  expect(() => bake([])).toThrow(/clip/i);
  expect(() => bake([clip, clip])).toThrow("run");
  for (const rate of [0, -1, Infinity, NaN]) expect(() => bake([clip], rate)).toThrow("frameRate");
  const curve = new AnimationVector3Curve();
  curve.addKey({ time: 1, value: new Vector3() });
  clip.addCurveBinding("", Transform, "worldPosition", curve);
  expect(() => bake()).toThrow("worldPosition");
  const limit = engine._hardwareRenderer.capability.maxTextureSize;
  expect(() => bake([clip], limit)).toThrow(`3x${limit + 1}, device limit is ${limit}`);
  source.skin.bones = Array(Math.ceil((limit + 1) / 3)).fill(root);
  expect(() => bake()).toThrow(`${source.skin.bones.length * 3}x31, device limit is ${limit}`);
});

it("keeps missing joints in initial root space and owns its texture before renderer binding", () => {
  const root = engine.sceneManager.activeScene.createRootEntity();
  root.transform.setPosition(3, 4, 5);
  const r = root.addComponent(SkinnedMeshRenderer);
  r.mesh = new ModelMesh(engine);
  r.skin = new Skin("partial");
  r.skin.bones = [null!];
  r.skin.inverseBindMatrices = [new Matrix()];
  const clip = new AnimationClip("rest");
  const asset = BakedAnimationTexture.bake(root, r, [clip]);
  expect(asset.clipNames).toEqual(["rest"]);
  expect(Array.from(pixels(asset))).toEqual([1, 0, 0, -3, 0, 1, 0, -4, 0, 0, 1, -5]);
  expect(asset._texture.destroy()).toBe(false);
  expect(asset.destroy()).toBe(true);
  engine.update();
  expect(asset._texture.destroyed).toBe(true);
  r.skin.bones = [engine.sceneManager.activeScene.createRootEntity("outside")];
  expect(() => BakedAnimationTexture.bake(root, r, [clip])).toThrow("outside");
});
