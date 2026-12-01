/**
 * @title HDR Lens Flare
 * @category PostProcess
 */
import { WebGLEngine } from "@galacean/engine";
import { loadLensFlareAssets, setupLensFlareScene } from "./.lensFlareScene";
import { initScreenshot, updateForE2E } from "./.mockForE2E";

async function main(): Promise<void> {
  const width = 1200;
  const height = 800;
  const engine = await WebGLEngine.create({ canvas: "canvas" });
  engine.canvas.setResolution(width, height);
  const scene = engine.sceneManager.activeScene;
  const assets = await loadLensFlareAssets(engine);
  const { camera } = setupLensFlareScene(scene, ...assets);

  updateForE2E(engine);
  initScreenshot(engine, camera, width, height);
}

main();
