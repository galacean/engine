import {
  Camera,
  Entity,
  Matrix,
  PrimitiveMesh,
  RenderTarget,
  BlendShape,
  Blitter,
  BlinnPhongMaterial,
  DepthTextureMode,
  DirectLight,
  PBRMaterial,
  ShadowResolution,
  ShadowType,
  Vector3,
  PostProcessPass,
  Skin,
  SkinnedMeshRenderer,
  Texture2D,
  TextureFilterMode,
  UnlitMaterial,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, expect, it } from "vitest";

let engine: WebGLEngine;
afterEach(() => engine.destroy());

async function setup(budget = 256) {
  engine = await WebGLEngine.create({
    canvas: document.createElement("canvas"),
    graphicDeviceOptions: { _maxAllowSkinUniformVectorCount: budget }
  });
  const scene = engine.sceneManager.activeScene;
  scene.background.solidColor.set(0, 0, 0, 1);
  const root = scene.createRootEntity();
  const camera = root.createChild().addComponent(Camera);
  camera.entity.transform.setPosition(0, 0, 4);
  camera.isOrthographic = true;
  camera.orthographicSize = 2;
  const texture = new Texture2D(engine, 32, 32);
  camera.renderTarget = new RenderTarget(engine, 32, 32, texture);
  const renderer = root.createChild().addComponent(SkinnedMeshRenderer);
  const mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1, { keepMeshData: true });
  mesh.setBoneIndices(Array(mesh.vertexCount).fill(new Vector4(0, 1, 0, 1)));
  mesh.setBoneWeights(Array(mesh.vertexCount).fill(new Vector4(1, 0.25, 0.5, 0.25)));
  mesh.uploadData(false);
  renderer.mesh = mesh;
  renderer.setMaterial(new UnlitMaterial(engine));
  return { root, renderer, mesh, texture, camera };
}

function createSkin(count: number, bone: Entity) {
  const skin = new Skin("test");
  const bones = Array(count).fill(null);
  bones[0] = bone;
  skin.bones = bones;
  skin.inverseBindMatrices = Array.from({ length: count }, () => new Matrix());
  skin.inverseBindMatrices[0].elements[13] = 0.25;
  skin.inverseBindMatrices[1].elements[12] = -0.25;
  return skin;
}

it("preserves affine deformation across uniform, equal-size skin swap and texture paths", async () => {
  const { root, renderer, mesh, texture } = await setup();
  const pixels = () => {
    engine.update();
    const result = new Uint8Array(32 * 32 * 4);
    texture.getPixelBuffer(result);
    return result;
  };
  const bone = root.createChild();
  bone.transform.setPosition(0.5, 0.25, 0);
  bone.transform.setRotation(0, 0, 20);
  bone.transform.setScale(0.5, 1.25, 1);
  renderer.entity.transform.setPosition(0.125, 0, 0);
  renderer.skin = createSkin(52, bone);
  const unnormalized = pixels();
  expect(unnormalized.filter((v, i) => i % 4 === 0 && v > 0).length).toBeGreaterThan(0);
  mesh.setBoneWeights(Array(mesh.vertexCount).fill(new Vector4(0.5, 0.125, 0.25, 0.125)));
  mesh.uploadData(false);
  expect(pixels()).toEqual(unnormalized);

  for (const count of [52, 69, 70]) {
    const skin = createSkin(count, bone);
    skin.inverseBindMatrices[1].elements[12] = 1;
    renderer.skin = skin;
    const frame = pixels();
    expect(frame).not.toEqual(unnormalized);
    const packed = skin._skinMatrices;
    expect(packed.length).toBe(count * 12);
    for (const i of [0, 1]) {
      const expected = skin.inverseBindMatrices[i].clone();
      if (skin.bones[i]) Matrix.multiply(bone.transform.worldMatrix, expected, expected);
      Matrix.multiply(renderer.entity.getInvModelMatrix(), expected, expected);
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
          expect(packed[i * 12 + row * 4 + col]).toBeCloseTo(expected.elements[col * 4 + row], 6);
        }
      }
    }

    const data = renderer.shaderData;
    if (count <= 69) {
      expect(data.getFloatArray("renderer_JointMatrix")).toBe(packed);
      expect(data.getMacros().find((m) => m.name === "RENDERER_JOINTS_NUM")?.value).toBe("69");
    } else {
      const sampler = data.getTexture("renderer_JointSampler") as Texture2D;
      expect([sampler.width, sampler.height]).toEqual([3, 70]);
    }
    skin.inverseBindMatrices[1].elements[12] = -0.25;
    expect(pixels()).toEqual(unnormalized);
  }
});

it("uses a joint texture when fewer than three uniform vectors remain", async () => {
  const { root, renderer } = await setup(50);
  const skin = createSkin(2, root.createChild());
  skin.bones = [skin.bones[0]];
  renderer.skin = skin;
  engine.update();
  expect(renderer.shaderData.getTexture("renderer_JointSampler")?.width).toBe(3);
});

it("matches forward, depth and shadow pixels at the 52-morph joint budget boundary", async () => {
  const { root, renderer, mesh, texture, camera } = await setup();
  const scene = engine.sceneManager.activeScene;
  scene.shadowResolution = ShadowResolution.Low;
  scene.shadowDistance = 8;
  camera.isOrthographic = false;
  camera.farClipPlane = 8;
  camera.depthTextureMode = DepthTextureMode.PrePass;
  const light = root.createChild().addComponent(DirectLight);
  light.entity.transform.setRotation(-20, 30, 0);
  light.shadowType = ShadowType.Hard;
  const shape = new BlendShape("shift");
  shape.addFrame(1, Array(mesh.vertexCount).fill(new Vector3(0.25, 0, 0)));
  for (let i = 0; i < 52; i++) mesh.addBlendShape(shape);
  mesh.uploadData(false);
  renderer.blendShapeWeights[51] = -0.5;

  const bone = root.createChild();
  bone.transform.setPosition(0.25, 0.25, 0);
  const uniform = createSkin(60, bone);
  const jointTexture = createSkin(61, bone);
  const read = () => {
    const rgba = new Uint8Array(32 * 32 * 4);
    texture.getPixelBuffer(rgba);
    return rgba;
  };
  class CapturePasses extends PostProcessPass {
    images: Uint8Array[];

    override onRender(camera: Camera, source: Texture2D, destination: RenderTarget): void {
      Blitter.blitTexture(engine, source, camera.renderTarget);
      const forward = read();
      Blitter.blitTexture(
        engine,
        camera.shaderData.getTexture("camera_DepthTexture") as Texture2D,
        camera.renderTarget
      );
      const depth = read();
      const map = scene.shaderData.getTexture("scene_ShadowMap") as Texture2D;
      // Sample the raw depth values without hardware shadow filtering.
      const filter = map.filterMode;
      map.filterMode = TextureFilterMode.Point;
      Blitter.blitTexture(engine, map, camera.renderTarget);
      map.filterMode = filter;
      this.images = [forward, depth, read()];
      Blitter.blitTexture(engine, source, destination);
    }
  }
  const capture = new CapturePasses(engine);
  engine.addPostProcessPass(capture);
  camera.enablePostProcess = true;
  const render = (skin: Skin) => {
    renderer.skin = skin;
    engine.update();
    return capture.images;
  };
  for (const material of [new UnlitMaterial(engine), new BlinnPhongMaterial(engine), new PBRMaterial(engine)]) {
    renderer.setMaterial(material);
    const expected = render(uniform);
    expect(renderer.shaderData.getMacros().find((m) => m.name === "RENDERER_JOINTS_NUM")?.value).toBe("60");
    for (const [index, image] of expected.entries()) {
      expect(
        new Set(image.filter((_, i) => i % 4 === 0)).size,
        material.shader.name + " pass " + index
      ).toBeGreaterThan(1);
    }
    expect(render(jointTexture)).toEqual(expected);
    expect(renderer.shaderData.getTexture("renderer_JointSampler")?.width).toBe(3);
  }
});
