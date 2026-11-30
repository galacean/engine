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
  PostProcessUberPass,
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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const SIZE = 64;

function referenceContrast(linear: number, slider: number): number {
  const log = (x: number) => Math.log2(x / 0.18 + 0.047996);
  const aroundGray = log(0.18) + (1 + slider / 100) * (log(linear) - log(0.18));
  return Math.max(0, 0.18 * (2 ** aroundGray - 0.047996));
}

function readFloatCenter(texture: Texture2D): Float32Array {
  const pixel = new Float32Array(4);
  texture.getPixelBuffer(SIZE >> 1, SIZE >> 1, 1, 1, 0, pixel);
  return pixel;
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
  const renderCenter = () => {
    engine.update();
    return readFloatCenter(colorTex);
  };
  return { scene, camera, post, grading, rt, colorTex, renderCenter };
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
    return Array.from(lit.subarray(0, 3), (value, i) => value - background[i]);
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
    measureLight,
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
    const renderRGB = () => {
      engine.update();
      const pixel = new Uint8Array(4);
      colorTex.getPixelBuffer(SIZE >> 1, SIZE >> 1, 1, 1, 0, pixel);
      return Array.from(pixel.subarray(0, 3));
    };

    // Baseline with default (inactive) grading
    const base = renderRGB();
    expect(scene.postProcessManager._isValid()).toBe(false);
    expect(base[0]).toBeGreaterThan(base[1]);
    expect(base[1]).toBeGreaterThan(base[2]);

    // +1 EV exposure increases luminance
    grading.postExposure.value = 1;
    const exposed = renderRGB();
    expect(scene.postProcessManager._isValid()).toBe(true);
    expect(exposed[0]).toBeGreaterThan(base[0] + 20);
    grading.postExposure.value = 0;

    // Saturation = -100 produces monochrome grayscale
    grading.saturation.value = -100;
    const mono = renderRGB();
    expect(Math.max(...mono) - Math.min(...mono)).toBeLessThanOrEqual(2);
    grading.saturation.value = 0;

    // Warm temperature boosts red relative to blue; cool does the reverse
    grading.temperature.value = 80;
    const warm = renderRGB();
    grading.temperature.value = -80;
    const cool = renderRGB();
    expect(warm[0] - warm[2]).toBeGreaterThan(cool[0] - cool[2] + 30);
    grading.temperature.value = 0;

    // LogC contrast preserves 18% middle gray while expanding highlights and preserving dark shadow detail
    scene.background.solidColor = new Color(0.18, 0.18, 0.18, 1);
    grading.contrast.value = 0;
    const midGrayBase = renderRGB()[0];
    grading.contrast.value = 80;
    const midGrayHighContrast = renderRGB()[0];
    expect(Math.abs(midGrayHighContrast - midGrayBase)).toBeLessThanOrEqual(1);

    // Shadow value 0.04 at +50 contrast must NOT clip to dead black (linear contrast would crush < 0.06 to 0)
    scene.background.solidColor = new Color(0.04, 0.04, 0.04, 1);
    grading.contrast.value = 50;
    const shadowHighContrast = renderRGB()[0];
    expect(shadowHighContrast).toBeGreaterThan(15);

    // Highlight value 0.40 at +80 contrast brightens noticeably
    scene.background.solidColor = new Color(0.4, 0.4, 0.4, 1);
    grading.contrast.value = 0;
    const highlightBase = renderRGB()[0];
    grading.contrast.value = 80;
    const highlightBoosted = renderRGB()[0];
    expect(highlightBoosted).toBeGreaterThan(highlightBase + 10);

    // Pure black stays pure black under positive contrast (no NaN from log2)
    scene.background.solidColor = new Color(0, 0, 0, 1);
    grading.contrast.value = 50;
    expect(renderRGB()).toEqual([0, 0, 0]);
    grading.contrast.value = 0;

    // Post-exposure applies after Bloom composite in UberPost without coupling BloomPrefilter
    scene.background.solidColor = new Color(0.4, 0.4, 0.4, 1);
    const bloom = post.addEffect(BloomEffect)!;
    bloom.downScale.value = BloomDownScaleMode.Quarter;
    bloom.threshold.value = 0.2;
    bloom.intensity.value = 0.5;
    grading.postExposure.value = -1;
    const darkExposed = renderRGB()[0];
    grading.postExposure.value = 1;
    const brightExposed = renderRGB()[0];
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

  it("isolates GPU tint and exposure for two cameras sharing the Uber material in either render order", () => {
    const { scene, camera, grading, colorTex, rt } = createFloatGradingScene(engine);
    const second = scene.createRootEntity("Second camera").addComponent(Camera);
    const secondColor = new Texture2D(engine, SIZE, SIZE, TextureFormat.R32G32B32A32_SFloat, false, false);
    const secondTarget = new RenderTarget(engine, SIZE, SIZE, secondColor);
    const uber = vi.spyOn(PostProcessUberPass.prototype, "onRender");
    try {
      scene.background.solidColor.set(0.25, 0.25, 0.25, 1);
      camera.postProcessMask = Layer.Layer0;
      second.postProcessMask = Layer.Layer1;
      second.priority = camera.priority + 1;
      second.enablePostProcess = true;
      second.enableHDR = true;
      second.isAlphaOutputRequired = true;
      second.renderTarget = secondTarget;
      const volume = scene.createRootEntity("Second camera volume").addComponent(PostProcess);
      volume.layer = Layer.Layer1;
      const secondGrading = volume.addEffect(ColorGradingEffect)!;
      // Keep Uber active on the second camera even when its grading is disabled.
      const bloom = volume.addEffect(BloomEffect)!;
      bloom.intensity.value = 1;
      bloom.threshold.value = 10;

      const expectGraded = (target: Texture2D, tint: number, ev: number) => {
        const gains = computeWhiteBalanceGains(0, tint, new Vector3());
        const expected = applyWhiteBalanceReference([0.25, 0.25, 0.25], gains);
        const actual = readFloatCenter(target);
        expected.forEach((channel, i) => expect(actual[i]).toBeCloseTo(channel * 2 ** ev, 3));
        expect(actual[3]).toBe(1);
        return actual;
      };
      grading.tint.value = 60;
      secondGrading.tint.value = -60;
      secondGrading.postExposure.value = 1;
      engine.update();
      expect(uber.mock.calls.map(([view]) => view.entity.name)).toEqual([camera.entity.name, second.entity.name]);
      const magenta = expectGraded(colorTex, 60, 0);
      const green = expectGraded(secondColor, -60, 1);
      expect(magenta[0]).toBeGreaterThan(magenta[1]);
      expect(green[1]).toBeGreaterThan(green[0]);

      uber.mockClear();
      camera.priority = second.priority + 1;
      grading.postExposure.value = -1;
      engine.update();
      expect(uber.mock.calls.map(([view]) => view.entity.name)).toEqual([second.entity.name, camera.entity.name]);
      expectGraded(colorTex, 60, -1);
      expect(readFloatCenter(secondColor)).toEqual(green);

      secondGrading.enabled = false;
      engine.update();
      expectGraded(secondColor, 0, 0);
      expectGraded(colorTex, 60, -1);
    } finally {
      uber.mockRestore();
      scene.destroy();
      rt.destroy(true);
      secondTarget.destroy(true);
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
    const { scene, post, grading, material, renderCenter, measureLight, verifyAlphaRamp, destroy } =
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
      expect(surfaceOnly[0]).toBeCloseTo(referenceContrast(0.18 * 0.5, 100), 3);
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
      const filtered = measureLight(0)[0];
      bloom.dirtTexture.value = dirt;
      bloom.dirtIntensity.value = 1;
      expect(measureLight(0)[0]).toBeGreaterThan(filtered);
      bloom.dirtTexture.value = null;
      expect(measureLight(0)[0]).toBeCloseTo(filtered, 3);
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

  it("grades an opaque frame with mixed draw queues without replaying scene draws or bloom at 4x MSAA", () => {
    const { scene, camera, post, grading, destroy } = createParticleGradingScene(engine);
    const { surface } = addTranslucentScreen(scene);
    camera.renderTarget = null;
    camera.enableHDR = false;
    camera.isAlphaOutputRequired = false;
    camera.msaaSamples = MSAASamples.FourX;
    scene.background.solidColor.set(0, 0, 0, 1);
    const bloom = post.addEffect(BloomEffect)!;
    bloom.threshold.value = 0.05;
    bloom.intensity.value = 1;
    engine.update();

    const draw = vi.spyOn(engine._hardwareRenderer, "drawPrimitive");
    const blit = vi.spyOn(Blitter, "blitTexture");
    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    const renderFrame = () => {
      draw.mockClear();
      blit.mockClear();
      allocate.mockClear();
      engine.update();
      const calls = blit.mock.calls;
      return {
        sceneDraws: draw.mock.calls.length - calls.length,
        bloomDraws: calls.filter((call) => call[5]?.shader.name === BloomEffect.SHADER_NAME).length,
        bloomPrefilters: calls.filter((call) => call[5]?.shader.name === BloomEffect.SHADER_NAME && call[6] === 0)
          .length,
        uberDraws: calls.filter((call) => call[5]?.shader.name === PostProcessUberPass.UBER_SHADER_NAME).length,
        msaaTargets: allocate.mock.calls.filter((call) => call[7] === MSAASamples.FourX).length
      };
    };
    const readFrame = () => {
      const gl = engine._hardwareRenderer.gl;
      const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      return rgba;
    };
    try {
      const control = renderFrame();
      const original = readFrame();
      expect(control.sceneDraws).toBeGreaterThanOrEqual(2);
      expect(control.bloomDraws).toBeGreaterThan(1);
      expect(control.bloomPrefilters).toBe(1);
      expect(control.uberDraws).toBe(1);
      expect(control.msaaTargets).toBe(1);
      grading.contrast.value = 25;
      const active = renderFrame();
      expect(active).toEqual(control);
      const graded = readFrame();
      expect(graded.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
      expect(graded.some((v, i) => i % 4 !== 3 && v !== original[i])).toBe(true);
    } finally {
      draw.mockRestore();
      blit.mockRestore();
      allocate.mockRestore();
      destroy();
      surface.destroy();
    }
  });

  it("grades the resolved coverage of a 4x MSAA edge in front of an additive particle", () => {
    const { scene, camera, grading, material, destroy } = createParticleGradingScene(engine);
    const { screen, screenRenderer, surface } = addTranslucentScreen(scene);
    const msColor = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    const msTarget = new RenderTarget(engine, SIZE, SIZE, msColor, TextureFormat.Depth24Stencil8, MSAASamples.FourX);
    try {
      camera.renderTarget = msTarget;
      expect(msTarget.antiAliasing).toBe(MSAASamples.FourX);
      camera.isOrthographic = true;
      camera.orthographicSize = 4;
      // The screen's left edge bisects the center pixel in this orthographic view.
      const pixelWidth = (2 * camera.orthographicSize) / SIZE;
      screen.transform.setPosition(4 + pixelWidth / 2, 0, 0);
      surface.baseColor.set(0, 0, 0, 1);
      screenRenderer.priority = 1;
      scene.background.solidColor.set(0, 0, 0, 0);
      const render = () => {
        engine.update();
        const rgba = new Uint8Array(4);
        msColor.getPixelBuffer(SIZE >> 1, SIZE >> 1, 1, 1, 0, rgba);
        return Array.from(rgba, (value) => value / 255);
      };

      screenRenderer.enabled = false;
      const open = render();
      expect(open[0]).toBeGreaterThan(0.15);
      expect(open[3]).toBe(0);
      screenRenderer.enabled = true;
      const edge = render();
      expect(edge[3]).toBeCloseTo(0.5, 2);
      expect(edge[0]).toBeCloseTo(open[0] * (1 - edge[3]), 2);
      grading.contrast.value = 50;
      const graded = render();
      expect(graded[3]).toBe(edge[3]);
      expect(graded[0]).toBeLessThan(edge[0]);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(graded[i] - referenceContrast(edge[i], 50))).toBeLessThan(2 / 255);
      }
      scene.background.solidColor.a = 1;
      const opaque = render();
      expect(opaque.slice(0, 3)).toEqual(graded.slice(0, 3));
      expect(opaque[3]).toBe(1);
      material.baseColor.a = 0;
      expect(render()).toEqual([0, 0, 0, 1]);
    } finally {
      camera.renderTarget = null;
      msTarget.destroy(true);
      destroy();
      surface.destroy();
    }
  });

  it("grades the RGBA written by a custom pass through a ping-pong copy", () => {
    const { scene, grading, renderCenter, rt } = createFloatGradingScene(engine);
    const replacement = new Texture2D(engine, 1, 1, TextureFormat.R32G32B32A32_SFloat, false, false);
    const input = new Float32Array([0.125, 0.0625, 0.25, 0.5]);
    replacement.setPixelBuffer(input);
    const backdrop = new Color(0.25, 0.125, 0.0625, 1);
    scene.background.solidColor = backdrop;
    class ReplacePass extends PostProcessPass {
      onRender(camera: Camera, source: Texture2D, target: RenderTarget | null): void {
        Blitter.blitTexture(camera.engine, replacement, target);
      }
    }
    class CopyPass extends PostProcessPass {
      onRender(camera: Camera, source: Texture2D, target: RenderTarget | null): void {
        Blitter.blitTexture(camera.engine, source, target);
      }
    }
    const replace = new ReplacePass(engine);
    const copy = new CopyPass(engine);
    const copied = vi.spyOn(copy, "onRender");
    try {
      replace.event = PostProcessPassEvent.BeforeUber;
      copy.event = PostProcessPassEvent.BeforeUber + 1;
      engine.addPostProcessPass(replace);
      engine.addPostProcessPass(copy);
      expect(renderCenter()).toEqual(input);
      grading.contrast.value = 50;
      const graded = renderCenter();
      const uncovered = 1 - input[3];
      [backdrop.r, backdrop.g, backdrop.b].forEach((bg, i) => {
        const expected = referenceContrast(input[i] + uncovered * bg, 50) - uncovered * referenceContrast(bg, 50);
        expect(graded[i]).toBeCloseTo(expected, 3);
      });
      expect(graded[3]).toBe(input[3]);
      expect(graded[2]).toBeGreaterThan(input[2]);
      replace.isActive = false;
      const original = renderCenter();
      expect(original[2]).toBeCloseTo(referenceContrast(backdrop.b, 50), 3);
      expect(original[3]).toBe(1);
      expect(copied).toHaveBeenCalledTimes(3);
    } finally {
      copied.mockRestore();
      copy.destroy();
      replace.destroy();
      replacement.destroy();
      scene.destroy();
      rt.destroy(true);
    }
  });

  it("grades the transparent clear and its bloom, and bounds high-EV highlights at the ACES input", () => {
    const { scene, post, grading, rt, colorTex, renderCenter } = createFloatGradingScene(engine);

    // A solid clear at 18% gray follows its alpha through the contrast pivot.
    scene.background.solidColor = new Color(0.18, 0.18, 0.18, 1);
    grading.contrast.value = 100;
    const opaqueMid = renderCenter();
    expect(opaqueMid[0]).toBeCloseTo(0.18, 2);
    expect(opaqueMid[3]).toBeCloseTo(1, 3);

    scene.background.solidColor = new Color(0.18, 0.18, 0.18, 0.5);
    const semiMid = renderCenter();
    expect(semiMid[0]).toBeCloseTo(opaqueMid[0] * 0.5, 3);
    expect(semiMid[3]).toBeCloseTo(0.5, 3);

    // At zero coverage, the graded reference background cancels.
    scene.background.solidColor = new Color(0, 0, 0, 0);
    grading.contrast.value = -100;
    const zeroAlpha = renderCenter();
    expect(zeroAlpha[0]).toBeCloseTo(0, 4);
    expect(zeroAlpha[1]).toBeCloseTo(0, 4);
    expect(zeroAlpha[2]).toBeCloseTo(0, 4);
    expect(zeroAlpha[3]).toBeCloseTo(0, 4);

    // The same contrast curve acts on the halo at zero alpha; at -100 all radiance maps to middle gray.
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

    const pixels = new Float32Array(SIZE * SIZE * 4);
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
      if (contrastValue === -100) {
        expect(maxZeroAlphaBloom).toBe(0);
      } else {
        expect(maxZeroAlphaBloom).toBeGreaterThan(0.05);
      }
    }

    brightEntity.destroy();
    brightMat.destroy();
    bloom.enabled = false;

    // High exposure can exceed half range before ACES maps the result into display range.
    scene.background.solidColor = new Color(100, 80, 60, 1);
    grading.contrast.value = 0;
    grading.postExposure.value = 10;
    grading.temperature.value = 25;
    const beforeACES = renderCenter();
    expect(beforeACES[0]).toBeGreaterThan(65504);
    expect(beforeACES[3]).toBe(1);
    post.addEffect(TonemappingEffect)!.mode.value = TonemappingMode.ACES;
    const hdrPeak = renderCenter();
    for (const channel of hdrPeak.slice(0, 3)) {
      expect(channel).toBeGreaterThan(0.95);
      expect(channel).toBeLessThanOrEqual(1);
    }
    expect(hdrPeak[3]).toBe(1);

    const gl = (engine as any)._hardwareRenderer.gl as WebGL2RenderingContext;
    expect(gl.getError()).toBe(gl.NO_ERROR);

    rt.destroy(true);
    scene.destroy();
  });
});
