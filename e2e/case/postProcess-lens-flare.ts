/**
 * @title HDR Lens Flare Resolution
 * @category PostProcess
 */
import {
  AmbientLight,
  AssetType,
  BackgroundMode,
  Camera,
  DirectLight,
  Engine,
  GLTFResource,
  LensFlareEffect,
  LensFlareResolution,
  PostProcess,
  PrimitiveMesh,
  Scene,
  SkyBoxMaterial,
  TextRenderer,
  TonemappingEffect,
  TonemappingMode,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { initScreenshot, updateForE2E } from "./.mockForE2E";

const views = [
  { label: "Half (1/2)", resolution: LensFlareResolution.Half },
  { label: "Quarter (1/4)", resolution: LensFlareResolution.Quarter }
];

async function main(): Promise<void> {
  const panelWidth = 1200;
  const panelHeight = 800;
  const headerHeight = 80;
  const width = panelWidth * views.length;
  const height = panelHeight + headerHeight;
  const canvas = document.querySelector<HTMLCanvasElement>("#canvas")!;
  canvas.style.width = "min(100vw, 100%)";
  canvas.style.height = "auto";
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

  const [helmet, ambientLight] = await Promise.all([
    engine.resourceManager.load<GLTFResource>(
      "https://gw.alipayobjects.com/os/bmw-prod/a1da72a4-023e-4bb1-9629-0f4b0f6b6fc4.glb"
    ),
    engine.resourceManager.load<AmbientLight>({
      type: AssetType.AmbientLight,
      url: "https://mdn.alipayobjects.com/oasis_be/afts/file/A*eRJ8QKzf5zAAAAAAgBAAAAgAekp5AQ/ambient.ambLight"
    })
  ]);
  const cameras = views.map(({ label, resolution }, index) => {
    const scene = new Scene(engine, label);
    sceneManager.addScene(scene);
    const { camera, flare } = setupLensFlareScene(scene, helmet, ambientLight);
    flare.resolution.value = resolution;
    camera.viewport.set(index / views.length, headerHeight / height, 1 / views.length, panelHeight / height);

    const labelNode = headerScene.createRootEntity(label);
    labelNode.transform.setPosition(
      ((index + 0.5) * panelWidth - width / 2) / pixelsPerUnit,
      panelHeight / (2 * pixelsPerUnit),
      0
    );
    const text = labelNode.addComponent(TextRenderer);
    text.text = label;
    text.fontSize = 36;
    return camera;
  });

  updateForE2E(engine);
  initScreenshot(engine, [headerCamera, ...cameras], width, height, false, false, 1, { overrideAspectRatio: false });
}

function setupLensFlareScene(scene: Scene, helmet: GLTFResource, ambientLight: AmbientLight) {
  scene.ambientLight = ambientLight;

  const turntable = scene.createRootEntity("Helmet and camera");
  turntable.addChild(helmet.instantiateSceneRoot());
  const cameraNode = turntable.createChild("Camera");
  cameraNode.transform.setPosition(-2.18, 0.02, 3.54);
  cameraNode.transform.lookAt(new Vector3(-1.05, 0.08, 0));
  const camera = cameraNode.addComponent(Camera);
  camera.fieldOfView = 39;
  camera.enableHDR = true;
  camera.enablePostProcess = true;
  turntable.transform.setRotation(0, -23, 0);

  const sunNode = scene.createRootEntity("Sun");
  sunNode.transform.setPosition(0.587, 0.057, -0.808);
  sunNode.transform.lookAt(new Vector3());
  const sun = sunNode.addComponent(DirectLight);
  sun.color.set(1, 0.86, 0.68, 1);
  sun.intensity = 2;
  scene.sun = sun;

  const skyMaterial = new SkyBoxMaterial(scene.engine);
  skyMaterial.texture = ambientLight.specularTexture;
  scene.background.mode = BackgroundMode.Sky;
  scene.background.sky.mesh = PrimitiveMesh.createCuboid(scene.engine, 1, 1, 1);
  scene.background.sky.material = skyMaterial;

  const postProcess = scene.createRootEntity("Post Process").addComponent(PostProcess);
  const flare = postProcess.addEffect(LensFlareEffect);
  flare.intensity.value = new URLSearchParams(window.location.search).get("flare") === "off" ? 0 : 0.66;
  flare.threshold.value = 1.65;
  flare.ghostIntensity.value = 0.06;
  flare.ghostSpacing.value = 0.85;
  flare.chromaticAberration.value = 0.009;
  flare.haloIntensity.value = 1;
  flare.haloRadius.value = 0.47;
  flare.haloThickness.value = 0.22;
  flare.starburstIntensity.value = 0.18;
  flare.streakIntensity.value = 0.09;
  flare.streakLength.value = 0.17;
  postProcess.addEffect(TonemappingEffect).mode.value = TonemappingMode.ACES;

  return { camera, flare };
}

main();
