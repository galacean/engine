/**
 * @title UI Mask
 * @category UI
 */
import { Camera, Color, Sprite, Texture2D, TextureFormat, WebGLEngine } from "@galacean/engine";
import {
  CanvasRenderMode,
  Image,
  UIMask,
  SpriteMaskShape,
  UIMaskMode,
  Text,
  UICanvas,
  UITransform
} from "@galacean/engine-ui";
import { initScreenshot, updateForE2E } from "./.mockForE2E";

WebGLEngine.create({ canvas: "canvas" }).then((engine) => {
  engine.canvas.setAutoResolution();

  const scene = engine.sceneManager.activeScene;
  scene.background.solidColor = new Color(0.03, 0.04, 0.07, 1);
  const root = scene.createRootEntity("Root");

  const cameraEntity = root.createChild("Camera");
  cameraEntity.transform.setPosition(0, 0, 10);
  const camera = cameraEntity.addComponent(Camera);

  const canvasEntity = root.createChild("UICanvas");
  const uiCanvas = canvasEntity.addComponent(UICanvas);
  uiCanvas.renderMode = CanvasRenderMode.ScreenSpaceCamera;
  uiCanvas.camera = camera;
  uiCanvas.referenceResolution.set(1200, 800);

  const solidSprite = createSolidSprite(engine);

  // --- Left group: Inside ---
  const leftGroupEntity = canvasEntity.createChild("LeftGroup");
  const leftGroupTransform = leftGroupEntity.transform as UITransform;
  leftGroupTransform.setPosition(-300, 0, 0);

  // Sprite mask
  const maskEntity = leftGroupEntity.createChild("Mask");
  const maskTransform = maskEntity.transform as UITransform;
  maskTransform.size.set(300, 300);
  const mask = maskEntity.addComponent(UIMask);
  const shape = new SpriteMaskShape();
  shape.sprite = solidSprite;
  mask.shape = shape;

  // Image behind mask (Inside)
  const insideImageEntity = maskEntity.createChild("InsideImage");
  const insideImageTransform = insideImageEntity.transform as UITransform;
  insideImageTransform.size.set(500, 500);
  const insideImage = insideImageEntity.addComponent(Image);
  insideImage.sprite = solidSprite;
  insideImage.color.set(0.91, 0.3, 0.24, 1);

  // Label
  const leftLabelEntity = leftGroupEntity.createChild("Label");
  const leftLabelTransform = leftLabelEntity.transform as UITransform;
  leftLabelTransform.size.set(300, 60);
  leftLabelTransform.setPosition(0, -210, 0);
  const leftLabel = leftLabelEntity.addComponent(Text);
  leftLabel.text = "Inside";
  leftLabel.fontSize = 30;
  leftLabel.color.set(1, 1, 1, 1);

  // --- Right group: Outside ---
  const rightGroupEntity = canvasEntity.createChild("RightGroup");
  const rightGroupTransform = rightGroupEntity.transform as UITransform;
  rightGroupTransform.setPosition(300, 0, 0);

  // Sprite mask
  const maskEntity2 = rightGroupEntity.createChild("Mask");
  const maskTransform2 = maskEntity2.transform as UITransform;
  maskTransform2.size.set(300, 300);
  const mask2 = maskEntity2.addComponent(UIMask);
  const outsideShape = new SpriteMaskShape();
  outsideShape.sprite = solidSprite;
  mask2.shape = outsideShape;
  mask2.mode = UIMaskMode.VisibleOutside;

  // Image behind mask (Outside)
  const outsideImageEntity = maskEntity2.createChild("OutsideImage");
  const outsideImageTransform = outsideImageEntity.transform as UITransform;
  outsideImageTransform.size.set(500, 500);
  const outsideImage = outsideImageEntity.addComponent(Image);
  outsideImage.sprite = solidSprite;
  outsideImage.color.set(0.16, 0.5, 0.73, 1);

  // Label
  const rightLabelEntity = rightGroupEntity.createChild("Label");
  const rightLabelTransform = rightLabelEntity.transform as UITransform;
  rightLabelTransform.size.set(300, 60);
  rightLabelTransform.setPosition(0, -210, 0);
  const rightLabel = rightLabelEntity.addComponent(Text);
  rightLabel.text = "Outside";
  rightLabel.fontSize = 30;
  rightLabel.color.set(1, 1, 1, 1);

  updateForE2E(engine);
  initScreenshot(engine, camera);
});

function createSolidSprite(engine: WebGLEngine): Sprite {
  const texture = new Texture2D(engine, 1, 1, TextureFormat.R8G8B8A8_UNorm, false);
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  return new Sprite(engine, texture);
}
