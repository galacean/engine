/**
 * @title Lens Flare Resolution
 * @category PostProcess
 */
import { Camera, Engine, LensFlareResolution, Scene, TextRenderer, WebGLEngine } from "@galacean/engine";
import { loadLensFlareAssets, setupLensFlareScene } from "./.lensFlareScene";
import { initScreenshot, updateForE2E } from "./.mockForE2E";

const views = [
  { label: "Half (1/2)", resolution: LensFlareResolution.Half },
  { label: "Quarter (1/4)", resolution: LensFlareResolution.Quarter }
];

async function main(): Promise<void> {
  const panelWidth = 600;
  const panelHeight = 400;
  const headerHeight = 40;
  const width = panelWidth * views.length;
  const height = panelHeight + headerHeight;
  const canvas = document.querySelector<HTMLCanvasElement>("#canvas")!;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const engine = await WebGLEngine.create({ canvas });
  engine.canvas.setResolution(width, height);

  const sceneManager = engine.sceneManager;
  const headerScene = sceneManager.activeScene;
  headerScene.background.solidColor.set(0.08, 0.11, 0.16, 1);
  const headerCameraNode = headerScene.createRootEntity("Header Camera");
  headerCameraNode.transform.setPosition(0, 0, 1);
  const headerCamera = headerCameraNode.addComponent(Camera);
  headerCamera.isOrthographic = true;
  const pixelsPerUnit = Engine._pixelsPerUnit;
  headerCamera.orthographicSize = height / (2 * pixelsPerUnit);

  const assets = await loadLensFlareAssets(engine);
  const cameras = views.map(({ label, resolution }, index) => {
    const scene = new Scene(engine, label);
    sceneManager.addScene(scene);
    const { camera, flare } = setupLensFlareScene(scene, ...assets);
    flare.resolution.value = resolution;
    camera.viewport.set(index / views.length, headerHeight / height, 1 / views.length, panelHeight / height);
    // Keep the panel's projection when initScreenshot sets the full target aspect ratio.
    camera.projectionMatrix = camera.projectionMatrix.clone();

    const labelNode = headerScene.createRootEntity(label);
    labelNode.transform.setPosition(
      ((index + 0.5) * panelWidth - width / 2) / pixelsPerUnit,
      panelHeight / (2 * pixelsPerUnit),
      0
    );
    const text = labelNode.addComponent(TextRenderer);
    text.text = label;
    text.fontSize = 18;
    return camera;
  });

  updateForE2E(engine);
  initScreenshot(engine, [headerCamera, ...cameras], width, height);
}

main();
