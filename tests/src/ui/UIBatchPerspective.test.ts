import { Camera, Sprite, Texture2D, WebGLEngine } from "@galacean/engine";
import { CanvasRenderMode, Image, UICanvas, UITransform } from "@galacean/engine-ui";
import { expect, it } from "vitest";

it("keeps UI hierarchy order when disjoint local rectangles overlap in perspective", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas });
  engine.canvas.setResolution(128, 128);
  const root = engine.sceneManager.activeScene.createRootEntity("root");
  const camera = root.createChild("camera").addComponent(Camera);
  camera.fieldOfView = 90;
  camera.farClipPlane = 512;
  camera.entity.transform.setPosition(64, 64, 128);
  const ui = root.createChild("canvas").addComponent(UICanvas);
  ui.renderMode = CanvasRenderMode.WorldSpace;
  ui.referenceResolutionPerUnit = 1;
  ui.entity.transform.setPosition(64, 64, 0);
  (ui.entity.transform as UITransform).size.set(128, 128);
  const textureA = new Texture2D(engine, 1, 1);
  const textureB = new Texture2D(engine, 1, 1);
  textureA.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  textureB.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  const spriteA = new Sprite(engine, textureA);
  const spriteB = new Sprite(engine, textureB);
  function addImage(sprite: Sprite, x: number, depth: number, width: number): Image {
    const image = ui.entity.createChild().addComponent(Image);
    const transform = image.entity.transform as UITransform;
    transform.size.set(width, width * 2);
    transform.setPosition(x, 0, depth);
    image.sprite = sprite;
    return image;
  }

  const back = addImage(spriteA, 32, 0, 12);
  const near = addImage(spriteB, 16, 64, 6);
  const front = addImage(spriteA, 32, 0, 12);
  engine.update();
  const order = () => ui._renderElements.map((element) => element.component.instanceId);
  expect(order()).toEqual([back.instanceId, near.instanceId, front.instanceId]);
  expect(ui._batchedRenderElements).toHaveLength(3);

  // From this camera the middle image is left of the other two. They can share a batch.
  const second = root.createChild("second camera").addComponent(Camera);
  second.fieldOfView = 90;
  second.farClipPlane = 512;
  second.entity.transform.setPosition(96, 64, 128);
  second.render();
  expect(order()).toEqual([back.instanceId, front.instanceId, near.instanceId]);
  expect(ui._batchedRenderElements).toHaveLength(2);

  near.entity.transform.position.x = 32;
  second.render();
  expect(order()).toEqual([back.instanceId, near.instanceId, front.instanceId]);
  expect(ui._batchedRenderElements).toHaveLength(3);

  near.entity.transform.position.z = 200;
  second.render();
  expect(order()).toEqual([back.instanceId, front.instanceId]);
  expect(ui._batchedRenderElements).toHaveLength(1);
  engine.destroy();
});

it("culls an image behind the eye with an oblique camera projection", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas });
  engine.canvas.setResolution(128, 128);
  const root = engine.sceneManager.activeScene.createRootEntity("root");
  const camera = root.createChild().addComponent(Camera);
  const oblique = camera.projectionMatrix.clone();
  oblique.elements[2] = 1;
  camera.projectionMatrix = oblique;
  const ui = root.createChild().addComponent(UICanvas);
  ui.renderMode = CanvasRenderMode.WorldSpace;
  const image = ui.entity.createChild().addComponent(Image);
  const transform = image.entity.transform as UITransform;
  transform.size.set(40, 40);
  transform.setPosition(0, 0, 2);
  image.sprite = new Sprite(engine, new Texture2D(engine, 1, 1));

  engine.update();
  expect(ui._renderElements).toHaveLength(0);
  engine.destroy();
});
