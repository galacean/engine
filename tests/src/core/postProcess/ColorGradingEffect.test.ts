import {
  BlendMode,
  Blitter,
  BloomDownScaleMode,
  BloomEffect,
  Camera,
  Color,
  ColorGradingEffect,
  Layer,
  Matrix,
  MeshRenderer,
  MSAASamples,
  ParticleMaterial,
  ParticleRenderer,
  PostProcess,
  PostProcessPass,
  PostProcessPassEvent,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  Texture2D,
  TextureFormat,
  TonemappingEffect,
  TonemappingMode,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import {
  computeWhiteBalanceGains,
  computeWhiteBalanceMatrix
} from "@galacean/engine-core/src/postProcess/WhiteBalance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SIZE = 64;

function readCenterPixel(pixels: Uint8Array, size = SIZE): [number, number, number] {
  const cx = size >> 1;
  const cy = size >> 1;
  const idx = (cy * size + cx) * 4;
  return [pixels[idx], pixels[idx + 1], pixels[idx + 2]];
}

function applyWhiteBalanceReference(rgb: [number, number, number], wb: Vector3): [number, number, number] {
  const [r, g, b] = rgb;
  const l = (0.390405 * r + 0.549941 * g + 0.00892632 * b) * wb.x;
  const m = (0.0708416 * r + 0.963172 * g + 0.00135775 * b) * wb.y;
  const s = (0.0231082 * r + 0.128021 * g + 0.936245 * b) * wb.z;
  return [
    2.85847 * l - 1.62879 * m - 0.024891 * s,
    -0.210182 * l + 1.1582 * m + 0.000324281 * s,
    -0.041812 * l - 0.118169 * m + 1.06867 * s
  ];
}

function createFloatGradingScene(engine: WebGLEngine) {
  const scene = new Scene(engine);
  engine.sceneManager.activeScene = scene;

  const cameraEntity = scene.createRootEntity("Camera");
  const camera = cameraEntity.addComponent(Camera);
  camera.enableHDR = true;
  camera.isAlphaOutputRequired = true;
  camera.enablePostProcess = true;
  camera.msaaSamples = MSAASamples.None;
  cameraEntity.transform.setPosition(0, 0, 10);
  cameraEntity.transform.lookAt(new Vector3(0, 0, 0));

  const colorTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R32G32B32A32_SFloat, false, false);
  const rt = new RenderTarget(engine, SIZE, SIZE, colorTex, TextureFormat.Depth24, 1);
  camera.renderTarget = rt;

  const post = scene.createRootEntity("Post").addComponent(PostProcess);
  post.isGlobal = true;
  const grading = post.addEffect(ColorGradingEffect)!;
  const pixels = new Float32Array(SIZE * SIZE * 4);
  const readCenterFloat = (): [number, number, number, number] => {
    const cx = SIZE >> 1;
    const cy = SIZE >> 1;
    const idx = (cy * SIZE + cx) * 4;
    return [pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]];
  };
  const renderCenter = () => {
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    return readCenterFloat();
  };
  return { scene, camera, post, grading, rt, colorTex, pixels, readCenterFloat, renderCenter };
}

function createParticleGradingScene(engine: WebGLEngine) {
  const fixture = createFloatGradingScene(engine);
  const { scene, rt, renderCenter } = fixture;
  const particle = scene.createRootEntity("Particle").addComponent(ParticleRenderer);
  const material = new ParticleMaterial(engine);
  material.blendMode = BlendMode.Additive;
  material.baseColor.set(0.36, 0.16, 0.6, 0.5);
  particle.setMaterial(material);
  const { generator } = particle;
  generator.emission.rateOverTime.constant = 0;
  generator.emission.shape = null;
  generator.main.startSpeed.constant = 0;
  generator.main.startLifetime.constant = 60;
  generator.main.startSize.constant = 2;
  generator.emit(1);

  const measureLight = (alpha: number) => {
    scene.background.solidColor.a = alpha;
    material.baseColor.a = 0;
    const background = renderCenter();
    material.baseColor.a = 0.5;
    const lit = renderCenter();
    expect(lit[3]).toBeCloseTo(background[3], 3);
    return lit.slice(0, 3).map((value, i) => value - background[i]);
  };
  const verifyAlphaRamp = () => {
    const opaque = measureLight(1);
    for (const alpha of [0.5, 0.1, 0.01, 0]) {
      const light = measureLight(alpha);
      for (let i = 0; i < 3; i++) expect(light[i]).toBeCloseTo(opaque[i], 3);
    }
    return opaque;
  };
  return {
    ...fixture,
    material,
    verifyAlphaRamp,
    destroy() {
      scene.destroy();
      material.destroy();
      rt.destroy(true);
    }
  };
}

function addTranslucentScreen(scene: Scene) {
  const { engine } = scene;
  const screen = scene.createRootEntity("Translucent screen");
  const screenRenderer = screen.addComponent(MeshRenderer);
  screenRenderer.mesh = PrimitiveMesh.createPlane(engine, 8, 8);
  screen.transform.setRotation(90, 0, 0);
  const surface = new UnlitMaterial(engine);
  surface.isTransparent = true;
  surface.baseColor.set(0.18, 0.18, 0.18, 0.5);
  screenRenderer.setMaterial(surface);
  return { screen, screenRenderer, surface };
}

describe("ColorGradingEffect", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    engine = await WebGLEngine.create({ canvas });
  });

  afterAll(() => {
    engine.destroy();
  });

  it("exposes the parameter defaults, clamps slider values, and skips neutral grading", () => {
    const effect = new ColorGradingEffect();
    // All-zero defaults are a no-op so mobile skips extra post-process work
    expect(effect.isValid()).toBe(false);
    expect(effect.postExposure.value).toBe(0);
    expect(effect.temperature.value).toBe(0);
    expect(effect.tint.value).toBe(0);
    expect(effect.contrast.value).toBe(0);
    expect(effect.saturation.value).toBe(0);

    effect.postExposure.value = 20;
    expect(effect.postExposure.value).toBe(10);
    expect(effect.isValid()).toBe(true);

    effect.enabled = false;
    expect(effect.isValid()).toBe(false);
    effect.enabled = true;
    effect.postExposure.value = 0;
    expect(effect.isValid()).toBe(false);

    effect.saturation.value = -200;
    expect(effect.saturation.value).toBe(-100);
    expect(effect.isValid()).toBe(true);
  });

  it("precomputes a white-balance matrix matching per-channel LMS adaptation", () => {
    const neutral = computeWhiteBalanceGains(0, 0, new Vector3());
    expect(neutral.x).toBeCloseTo(1, 3);
    expect(neutral.y).toBeCloseTo(1, 3);
    expect(neutral.z).toBeCloseTo(1, 3);

    const identityMat = computeWhiteBalanceMatrix(0, 0, new Matrix());
    expect(Array.from(identityMat.elements)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

    const warm = computeWhiteBalanceGains(60, 0, new Vector3());
    const cool = computeWhiteBalanceGains(-60, 0, new Vector3());
    expect(warm.x).toBeGreaterThan(warm.z);
    expect(cool.z).toBeGreaterThan(cool.x);

    // Verify pre-multiplied 3x3 matrix matches two-step linearToLMS -> scale -> lmsToLinear
    const sample: [number, number, number] = [0.42, 0.27, 0.13];
    for (const [temp, tint] of [
      [60, -25],
      [-55, 40],
      [0, 50]
    ] as const) {
      const wb = computeWhiteBalanceGains(temp, tint, new Vector3());
      const mat = computeWhiteBalanceMatrix(temp, tint, new Matrix());
      const e = mat.elements;
      const matResult: [number, number, number] = [
        e[0] * sample[0] + e[4] * sample[1] + e[8] * sample[2],
        e[1] * sample[0] + e[5] * sample[1] + e[9] * sample[2],
        e[2] * sample[0] + e[6] * sample[1] + e[10] * sample[2]
      ];
      const refResult = applyWhiteBalanceReference(sample, wb);
      expect(matResult[0]).toBeCloseTo(refResult[0], 5);
      expect(matResult[1]).toBeCloseTo(refResult[1], 5);
      expect(matResult[2]).toBeCloseTo(refResult[2], 5);
    }
  });

  it("applies postExposure, white balance, LogC contrast, and saturation in the Uber pass", () => {
    const scene = new Scene(engine);
    engine.sceneManager.activeScene = scene;
    scene.background.solidColor = new Color(0.25, 0.15, 0.08, 1);

    const camera = scene.createRootEntity("Camera").addComponent(Camera);
    camera.enableHDR = true;
    camera.enablePostProcess = true;
    camera.msaaSamples = MSAASamples.None;

    const colorTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, true);
    const rt = new RenderTarget(engine, SIZE, SIZE, colorTex, TextureFormat.Depth24, 1);
    camera.renderTarget = rt;

    const post = scene.createRootEntity("Post").addComponent(PostProcess);
    post.isGlobal = true;
    const grading = post.addEffect(ColorGradingEffect)!;
    const pixels = new Uint8Array(SIZE * SIZE * 4);

    // Baseline with default (inactive) grading
    engine.update();
    expect((scene.postProcessManager as any)._isValid()).toBe(false);
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const base = readCenterPixel(pixels);
    expect(base[0]).toBeGreaterThan(base[1]);
    expect(base[1]).toBeGreaterThan(base[2]);

    // +1 EV exposure increases luminance
    grading.postExposure.value = 1;
    engine.update();
    expect((scene.postProcessManager as any)._isValid()).toBe(true);
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const exposed = readCenterPixel(pixels);
    expect(exposed[0]).toBeGreaterThan(base[0] + 20);
    grading.postExposure.value = 0;

    // Saturation = -100 produces monochrome grayscale
    grading.saturation.value = -100;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const mono = readCenterPixel(pixels);
    expect(Math.max(...mono) - Math.min(...mono)).toBeLessThanOrEqual(2);
    grading.saturation.value = 0;

    // Warm temperature boosts red relative to blue; cool does the reverse
    grading.temperature.value = 80;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const warm = readCenterPixel(pixels);
    grading.temperature.value = -80;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const cool = readCenterPixel(pixels);
    expect(warm[0] - warm[2]).toBeGreaterThan(cool[0] - cool[2] + 30);
    grading.temperature.value = 0;

    // LogC contrast preserves 18% middle gray while expanding highlights and preserving dark shadow detail
    scene.background.solidColor = new Color(0.18, 0.18, 0.18, 1);
    grading.contrast.value = 0;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const midGrayBase = readCenterPixel(pixels)[0];
    grading.contrast.value = 80;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const midGrayHighContrast = readCenterPixel(pixels)[0];
    expect(Math.abs(midGrayHighContrast - midGrayBase)).toBeLessThanOrEqual(1);

    // Shadow value 0.04 at +50 contrast must NOT clip to dead black (linear contrast would crush < 0.06 to 0)
    scene.background.solidColor = new Color(0.04, 0.04, 0.04, 1);
    grading.contrast.value = 50;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const shadowHighContrast = readCenterPixel(pixels)[0];
    expect(shadowHighContrast).toBeGreaterThan(15);

    // Highlight value 0.40 at +80 contrast brightens noticeably
    scene.background.solidColor = new Color(0.4, 0.4, 0.4, 1);
    grading.contrast.value = 0;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const highlightBase = readCenterPixel(pixels)[0];
    grading.contrast.value = 80;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const highlightBoosted = readCenterPixel(pixels)[0];
    expect(highlightBoosted).toBeGreaterThan(highlightBase + 10);

    // Pure black stays pure black under positive contrast (no NaN from log2)
    scene.background.solidColor = new Color(0, 0, 0, 1);
    grading.contrast.value = 50;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    expect(readCenterPixel(pixels)).toEqual([0, 0, 0]);
    grading.contrast.value = 0;

    // Post-exposure applies after Bloom composite in UberPost without coupling BloomPrefilter
    scene.background.solidColor = new Color(0.4, 0.4, 0.4, 1);
    const bloom = post.addEffect(BloomEffect)!;
    bloom.downScale.value = BloomDownScaleMode.Quarter;
    bloom.threshold.value = 0.2;
    bloom.intensity.value = 0.5;
    grading.postExposure.value = -1;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const darkExposed = readCenterPixel(pixels)[0];
    grading.postExposure.value = 1;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const brightExposed = readCenterPixel(pixels)[0];
    expect(brightExposed).toBeGreaterThan(darkExposed + 50);

    const gl = (engine as any)._hardwareRenderer.gl as WebGL2RenderingContext;
    expect(gl.getError()).toBe(gl.NO_ERROR);

    rt.destroy(true);
    scene.destroy();
  });

  it("uses the camera's blended slider values to grade the image", () => {
    const { scene, camera, grading, renderCenter, rt } = createFloatGradingScene(engine);
    try {
      scene.background.solidColor.set(0.24, 0.15, 0.08, 1);
      camera.postProcessMask = Layer.Layer0;
      grading.postExposure.value = 1;
      grading.temperature.value = 40;
      grading.tint.value = -20;
      grading.contrast.value = 25;
      grading.saturation.value = -30;
      const expectedBlend = renderCenter();

      const overlay = scene.createRootEntity("White balance and exposure").addComponent(PostProcess);
      overlay.layer = Layer.Layer1;
      overlay.priority = 1;
      const overrides = overlay.addEffect(ColorGradingEffect)!;
      overrides.postExposure.value = grading.postExposure.value;
      overrides.temperature.value = grading.temperature.value;
      overrides.tint.enabled = false;
      overrides.contrast.enabled = false;
      overrides.saturation.enabled = false;

      grading.postExposure.value = -1;
      grading.temperature.value = -40;
      const base = renderCenter();
      expect(base[0]).toBeLessThan(expectedBlend[0]);
      camera.postProcessMask = Layer.Layer0 | Layer.Layer1;
      expect(renderCenter()).toEqual(expectedBlend);
      camera.postProcessMask = Layer.Layer0;
      expect(renderCenter()).toEqual(base);
    } finally {
      scene.destroy();
      rt.destroy(true);
    }
  });

  it("keeps additive particle light independent of a solid background's coverage", () => {
    const { scene, grading, verifyAlphaRamp, destroy } = createParticleGradingScene(engine);
    try {
      scene.background.solidColor.set(0, 0, 0, 1);
      grading.contrast.value = 25;
      const light = verifyAlphaRamp();
      expect(light[0]).toBeCloseTo(0.18, 3);
      expect(light[2]).toBeGreaterThan(light[0]);
      expect(light[1]).toBeLessThan(light[0]);
      grading.contrast.value = -50;
      expect(verifyAlphaRamp()[0]).toBeGreaterThan(0);

      scene.background.solidColor.set(0.125, 0.0625, 0.25, 1);
      verifyAlphaRamp();
    } finally {
      destroy();
    }
  });

  it("preserves the visibility and bloom of particles interleaved with transparent surfaces", () => {
    const { scene, post, grading, material, renderCenter, verifyAlphaRamp, destroy } =
      createParticleGradingScene(engine);
    const { screen, screenRenderer, surface } = addTranslucentScreen(scene);
    const dirt = new Texture2D(engine, 1, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    dirt.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
    try {
      scene.background.solidColor.set(0, 0, 0, 1);
      grading.contrast.value = 100;
      material.baseColor.a = 0;
      scene.background.solidColor.a = 0;
      const surfaceOnly = renderCenter();
      expect(surfaceOnly[0]).toBeCloseTo(0.09, 3);
      expect(surfaceOnly[3]).toBeCloseTo(0.5, 3);

      grading.contrast.value = 25;
      screenRenderer.priority = -1;
      const inFront = verifyAlphaRamp();
      screenRenderer.priority = 1;
      const behind = verifyAlphaRamp();
      expect(behind[0]).toBeGreaterThan(0);
      expect(behind[0]).toBeLessThan(inFront[0]);

      const bloom = post.addEffect(BloomEffect)!;
      bloom.threshold.value = 0.05;
      bloom.intensity.value = 1;
      expect(verifyAlphaRamp()[0]).toBeGreaterThan(behind[0]);
      bloom.highQualityFiltering.value = true;
      const filtered = verifyAlphaRamp()[0];
      bloom.dirtTexture.value = dirt;
      bloom.dirtIntensity.value = 1;
      expect(verifyAlphaRamp()[0]).toBeGreaterThan(filtered);
      bloom.dirtTexture.value = null;
      expect(verifyAlphaRamp()[0]).toBeCloseTo(filtered, 3);
      bloom.enabled = false;

      // Opaque geometry at the edge of the viewport precedes an additive-only transparent queue.
      surface.isTransparent = false;
      screen.transform.setPosition(5, 0, 0);
      expect(verifyAlphaRamp()[0]).toBeCloseTo(0.18, 3);

      expect(engine._hardwareRenderer.gl.getError()).toBe(WebGL2RenderingContext.NO_ERROR);
    } finally {
      destroy();
      surface.destroy();
      dirt.destroy();
    }
  });

  it("preserves additive particle light through multisampled surface coverage", () => {
    const { scene, camera, grading, destroy } = createParticleGradingScene(engine);
    const { screenRenderer, surface } = addTranslucentScreen(scene);
    scene.background.solidColor.set(0, 0, 0, 1);
    screenRenderer.priority = 1;
    grading.contrast.value = 25;
    const msColor = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    const msTarget = new RenderTarget(engine, SIZE, SIZE, msColor, TextureFormat.Depth24Stencil8, MSAASamples.FourX);
    try {
      camera.renderTarget = msTarget;
      expect(msTarget.antiAliasing).toBeGreaterThan(1);
      surface.baseColor.set(0, 0, 0, 0.5);
      const bytes = new Uint8Array(SIZE * SIZE * 4);
      const readMSAA = (alpha: number) => {
        scene.background.solidColor.a = alpha;
        engine.update();
        msColor.getPixelBuffer(0, 0, SIZE, SIZE, 0, bytes);
        return readCenterPixel(bytes);
      };
      const opaqueMSAA = readMSAA(1);
      expect(opaqueMSAA[0]).toBeGreaterThan(0);
      expect(readMSAA(0)).toEqual(opaqueMSAA);
      expect(engine._hardwareRenderer.gl.getError()).toBe(WebGL2RenderingContext.NO_ERROR);
    } finally {
      camera.renderTarget = null;
      msTarget.destroy(true);
      destroy();
      surface.destroy();
    }
  });

  it("grades the composited output of custom passes before Uber", () => {
    const { scene, grading, verifyAlphaRamp, destroy } = createParticleGradingScene(engine);
    scene.background.solidColor.set(0, 0, 0, 1);
    grading.contrast.value = 25;
    // Two preceding passes can ping-pong the image back to the original forward texture.
    // The texture now contains a finished composite, even when its identity matches.
    class CopyPass extends PostProcessPass {
      onRender(camera: Camera, source: Texture2D, target: RenderTarget | null): void {
        Blitter.blitTexture(camera.engine, source, target);
      }
    }
    const copies = [new CopyPass(engine), new CopyPass(engine)];
    try {
      for (const copy of copies) {
        copy.event = PostProcessPassEvent.BeforeUber;
        engine.addPostProcessPass(copy);
      }
      expect(verifyAlphaRamp()[0]).toBeCloseTo(0.18, 3);
    } finally {
      for (const copy of copies) copy.destroy();
      destroy();
    }
  });

  it("preserves premultiplied alpha, zero-alpha bloom, and high-EV HDR precision in a float RT", () => {
    const { scene, post, grading, rt, colorTex, pixels, readCenterFloat } = createFloatGradingScene(engine);

    // 1. Opaque 18% middle gray at +100 contrast remains ~0.18
    scene.background.solidColor = new Color(0.18, 0.18, 0.18, 1);
    grading.contrast.value = 100;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const opaqueMid = readCenterFloat();
    expect(opaqueMid[0]).toBeCloseTo(0.18, 2);
    expect(opaqueMid[3]).toBeCloseTo(1, 3);

    scene.background.solidColor = new Color(0.18, 0.18, 0.18, 0.5);
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const semiMid = readCenterFloat();
    expect(semiMid[0]).toBeCloseTo(opaqueMid[0] * 0.5, 3);
    expect(semiMid[3]).toBeCloseTo(0.5, 3);

    // 3. Fully transparent black (0, 0, 0, 0) at -100 contrast stays (0, 0, 0, 0) (not lifted to 0.18)
    scene.background.solidColor = new Color(0, 0, 0, 0);
    grading.contrast.value = -100;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const zeroAlpha = readCenterFloat();
    expect(zeroAlpha[0]).toBeCloseTo(0, 4);
    expect(zeroAlpha[1]).toBeCloseTo(0, 4);
    expect(zeroAlpha[2]).toBeCloseTo(0, 4);
    expect(zeroAlpha[3]).toBeCloseTo(0, 4);

    // 4. Additive Bloom in zero-alpha regions is preserved smoothly under negative and positive contrast
    const brightEntity = scene.createRootEntity("BrightCube");
    const brightRenderer = brightEntity.addComponent(MeshRenderer);
    brightRenderer.mesh = PrimitiveMesh.createCuboid(engine, 2, 2, 2);
    const brightMat = new UnlitMaterial(engine);
    brightMat.baseColor = new Color(8, 6, 4, 1);
    brightRenderer.setMaterial(brightMat);

    const bloom = post.addEffect(BloomEffect)!;
    bloom.downScale.value = BloomDownScaleMode.Half;
    bloom.threshold.value = 0.8;
    bloom.intensity.value = 1.0;

    for (const contrastValue of [-100, -50, 100]) {
      grading.contrast.value = contrastValue;
      engine.update();
      colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
      let maxZeroAlphaBloom = 0;
      for (let i = 0; i < SIZE * SIZE; i++) {
        const a = pixels[i * 4 + 3];
        if (a < 1e-3) {
          maxZeroAlphaBloom = Math.max(maxZeroAlphaBloom, pixels[i * 4]);
        }
      }
      expect(maxZeroAlphaBloom).toBeGreaterThan(0.05);
    }

    brightEntity.destroy();
    brightMat.destroy();
    bloom.enabled = false;

    // 5. Extreme HDR (100.0) + +10 EV stays finite through white balance and ACES tonemapping
    scene.background.solidColor = new Color(100, 80, 60, 1);
    grading.contrast.value = 0;
    grading.postExposure.value = 10;
    grading.temperature.value = 25;
    post.addEffect(TonemappingEffect)!.mode.value = TonemappingMode.ACES;
    engine.update();
    colorTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, pixels);
    const hdrPeak = readCenterFloat();
    expect(Number.isFinite(hdrPeak[0])).toBe(true);
    expect(Number.isFinite(hdrPeak[1])).toBe(true);
    expect(Number.isFinite(hdrPeak[2])).toBe(true);
    expect(hdrPeak[0]).toBeGreaterThan(0.95);

    const gl = (engine as any)._hardwareRenderer.gl as WebGL2RenderingContext;
    expect(gl.getError()).toBe(gl.NO_ERROR);

    rt.destroy(true);
    scene.destroy();
  });
});
