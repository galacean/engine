import {
  AmbientOcclusionQuality,
  Camera,
  Material,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  RenderTarget,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  WebGLEngine
} from "@galacean/engine";
import { expect, it, onTestFinished } from "vitest";

it("ignores background SAO on transmissive PBR surfaces while retaining material occlusion", async () => {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const engine = await WebGLEngine.create({ canvas });
  onTestFinished(() => engine.destroy());

  const scene = engine.sceneManager.activeScene!;
  scene.ambientLight.diffuseSolidColor.set(1, 1, 1, 1);
  const ao = scene.ambientOcclusion;
  ao.quality = AmbientOcclusionQuality.High;
  ao.radius = 1.2;
  ao.intensity = 2.5;

  const camera = scene.createRootEntity("Camera").addComponent(Camera);
  camera.entity.transform.setPosition(0, 0, 6);
  camera.opaqueTextureEnabled = true;
  const color = new Texture2D(engine, size, size, TextureFormat.R8G8B8A8_UNorm, false, false);
  camera.renderTarget = new RenderTarget(engine, size, size, color);

  const plane = PrimitiveMesh.createPlane(engine, 4, 4);
  function addPlane(material: Material, z: number): MeshRenderer {
    const entity = scene.createRootEntity("Plane");
    entity.transform.setPosition(0, 0, z);
    entity.transform.setRotation(90, 0, 0);
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = plane;
    renderer.setMaterial(material);
    return renderer;
  }

  function centerRed(texture: Texture2D): number {
    const pixel = new Uint8Array(4);
    texture.getPixelBuffer(texture.width >> 1, texture.height >> 1, 1, 1, pixel);
    return pixel[0];
  }

  function render(saoEnabled: boolean): number {
    ao.enabled = saoEnabled;
    engine.update();
    return centerRed(color);
  }

  // The box occludes the plane next to the center pixel without covering it.
  const black = new UnlitMaterial(engine);
  black.baseColor.set(0, 0, 0, 1);
  const box = scene.createRootEntity("Occluder").addComponent(MeshRenderer);
  box.entity.transform.setPosition(0.42, 0, 0.18);
  box.mesh = PrimitiveMesh.createCuboid(engine, 0.6, 2.2, 0.32);
  box.setMaterial(black);

  const pbr = new PBRMaterial(engine);
  pbr.metallic = 0;
  const receiver = addPlane(pbr, 0);
  const opaque = render(false);
  expect(render(true)).toBeLessThan(opaque * 0.9);

  // Preserve the background depth. Black contributes no transmitted light, isolating the glass surface.
  receiver.setMaterial(black);
  pbr.transmission = 0.5;
  addPlane(pbr, 1);
  const glass = render(false);
  expect(glass).to.be.closeTo(opaque * 0.5, 1);
  expect(render(true)).to.be.closeTo(glass, 1);
  const backgroundAO = camera.shaderData.getTexture("camera_AOTexture") as Texture2D;
  expect(centerRed(backgroundAO)).toBeLessThan(255 * 0.9);

  const occlusion = new Texture2D(engine, 1, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
  occlusion.setPixelBuffer(new Uint8Array([192, 255, 255, 255]));
  pbr.occlusionTexture = occlusion;
  expect(render(true)).to.be.closeTo(glass * (192 / 255), 1);
});
