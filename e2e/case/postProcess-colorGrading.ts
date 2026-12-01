/**
 * @title Color Grading
 * @category PostProcess
 */
import {
  BackgroundMode,
  BackgroundTextureFillMode,
  Camera,
  ColorGradingEffect,
  PostProcess,
  Texture2D,
  TextureFilterMode,
  WebGLEngine
} from "@galacean/engine";
import { initScreenshot, updateForE2E } from "./.mockForE2E";

WebGLEngine.create({ canvas: "canvas" }).then((engine) => {
  const scene = engine.sceneManager.scenes[0];
  const bands = [
    [1, 1, 1],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ];
  const steps = 8;
  const pixels = new Uint8Array(steps * bands.length * 4);
  bands.forEach(([r, g, b], row) => {
    for (let i = 0; i < steps; i++) {
      const level = Math.round((255 * i) / (steps - 1));
      pixels.set([r * level, g * level, b * level, 255], (row * steps + i) * 4);
    }
  });
  const chart = new Texture2D(engine, steps, bands.length, undefined, false);
  chart.filterMode = TextureFilterMode.Point;
  chart.setPixelBuffer(pixels);
  scene.background.mode = BackgroundMode.Texture;
  scene.background.textureFillMode = BackgroundTextureFillMode.Fill;
  scene.background.texture = chart;

  // The left camera shows the source chart. The right camera grades the same input.
  const cameras = [false, true].map((enablePostProcess, index) => {
    const camera = scene.createRootEntity().addComponent(Camera);
    camera.enableHDR = true;
    camera.enablePostProcess = enablePostProcess;
    camera.viewport.set(index / 2, 0, 0.5, 1);
    return camera;
  });
  const volume = scene.createRootEntity().addComponent(PostProcess);
  const grading = volume.addEffect(ColorGradingEffect)!;
  grading.postExposure.value = 0.5;
  grading.temperature.value = 0.45;
  grading.tint.value = 0.25;
  grading.contrast.value = 1.25;
  grading.saturation.value = 0.55;

  updateForE2E(engine);
  initScreenshot(engine, cameras, 512, 128);
});
