import {
  BlendMode,
  Blitter,
  BloomEffect,
  Camera,
  Color,
  ColorGradingEffect,
  Engine,
  Layer,
  LensFlareEffect,
  Logger,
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
  SphereColliderShape,
  StaticCollider,
  Texture2D,
  TextureFormat,
  TonemappingEffect,
  TonemappingMode,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createPhysics } from "../../utils/physics";

const SIZE = 64;
const MAX_B10 = (2 - 2 ** -5) * 2 ** 15;

function expectChannels(actual: ArrayLike<number>, expected: number[], precision = 3) {
  expected.forEach((channel, i) => expect(actual[i]).toBeCloseTo(channel, precision));
}

function createStrip(engine: Engine, channels = [0, 1, 2], size = 16) {
  const texture = new Texture2D(engine, size * size, size, TextureFormat.R8G8B8A8_UNorm, false, false);
  const pixels = new Uint8ClampedArray(size ** 3 * 4);
  for (let i = 0; i < size ** 3; i++) {
    const rgb = [i % size, Math.floor(i / (size * size)), Math.floor(i / size) % size];
    for (let j = 0; j < 3; j++) pixels[4 * i + j] = (255 * rgb[channels[j]]) / (size - 1);
    pixels[4 * i + 3] = 255;
  }
  texture.setPixelBuffer(new Uint8Array(pixels.buffer));
  return texture;
}

function contrastAt(value: number, multiplier: number): number {
  const log = (x: number) => Math.log2(x / 0.18 + 0.047996);
  return Math.max(0, 0.18 * (2 ** (log(0.18) + multiplier * (log(value) - log(0.18))) - 0.047996));
}

function whiteBalance(r: number, g: number, b: number, temperature: number, tint: number): number[] {
  const matrix = ColorGradingEffect._computeWhiteBalanceMatrix(temperature, tint, new Matrix());
  const color = new Vector3(r, g, b);
  color.transformNormal(matrix);
  return [color.x, color.y, color.z];
}

describe("ColorGradingEffect", () => {
  const physics = createPhysics();

  it.each([
    ["temperature", -1, 0, 1],
    ["tint", -1, 0, 1],
    ["contrast", 0, 1, 2],
    ["saturation", 0, 1, 2]
  ] as const)("clamps %s and skips its neutral value", (name, min, neutral, max) => {
    const effect = new ColorGradingEffect();
    const parameter = effect[name];
    expect(parameter.value).toBe(neutral);
    expect(effect.isValid()).toBe(false);
    for (const [input, expected] of [
      [min - 1, min],
      [max + 1, max]
    ]) {
      parameter.value = input;
      expect(parameter.value).toBe(expected);
      expect(effect.isValid()).toBe(true);
    }
    effect.enabled = false;
    expect(effect.isValid()).toBe(false);
    effect.enabled = true;
    parameter.value = neutral;
    expect(effect.isValid()).toBe(false);
    effect.temperature.value = 0.5;
    effect.saturation.value = 0.5;
    parameter.value = NaN;
    expect(effect.isValid()).toBe(false);
  });

  it("blends temperature and saturation while inheriting a disabled tint override", () => {
    const local = new ColorGradingEffect();
    local.temperature.value = 1;
    local.saturation.value = 0;
    local.tint.value = 0.6;
    local.tint.enabled = false;
    for (const weight of [0, 0.25, 0.5, 1]) {
      const blended = new ColorGradingEffect();
      blended.temperature.value = -1;
      blended.tint.value = -0.2;
      blended._lerp(local, weight);
      expect(blended.temperature.value).toBe(-1 + 2 * weight);
      expect(blended.saturation.value).toBe(1 - weight);
      expect(blended.tint.value).toBe(-0.2);
    }
  });

  it("skips white and zero-strength ranges and respects disabled volume overrides", () => {
    const grading = new ColorGradingEffect();
    const local = new ColorGradingEffect();
    for (const range of [local.shadows, local.midtones, local.highlights]) {
      expect(range.value).toEqual(new Color());
      range.value.set(0, 0.5, 1, 0);
      expect(local.isValid()).toBe(false);
      range.value.a = 1;
      expect(local.isValid()).toBe(true);
      range.enabled = false;
      grading._lerp(local, 1);
      expect(grading.isValid()).toBe(false);
      range.value.set(1, 1, 1, 0.5);
      expect(local.isValid()).toBe(false);
    }
  });

  it("ignores non-finite tonal colors both before and after volume blending", () => {
    const grading = new ColorGradingEffect();
    const blended = new ColorGradingEffect();
    for (const channel of ["r", "g", "b", "a"] as const) {
      for (const invalid of [NaN, Infinity, -Infinity]) {
        grading.shadows.value.set(0.5, 1, 1, 1);
        grading.shadows.value[channel] = invalid;
        expect(grading.isValid()).toBe(false);
        blended._lerp(grading, 1);
        expect(blended.isValid()).toBe(false);
      }
    }
  });

  it("restores a reused white-balance matrix to identity when the controls return to neutral", () => {
    const matrix = ColorGradingEffect._computeWhiteBalanceMatrix(0.45, -0.25, new Matrix());
    const identity = new Matrix();
    expect(matrix.elements).not.toEqual(identity.elements);
    ColorGradingEffect._computeWhiteBalanceMatrix(0, 0, matrix);
    expect(matrix.elements).toEqual(identity.elements);
  });

  async function createLocalVolume() {
    const engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
    onTestFinished(() => engine.destroy());
    const scene = engine.sceneManager.scenes[0];
    const camera = scene.createRootEntity("Camera").addComponent(Camera);
    camera.enablePostProcess = true;
    camera.enableHDR = true;
    const output = new Texture2D(engine, 1, 1, TextureFormat.R32G32B32A32_SFloat, false, false);
    camera.renderTarget = new RenderTarget(engine, 1, 1, output);
    const entity = scene.createRootEntity("Local volume");
    const sphere = new SphereColliderShape();
    sphere.radius = 1;
    entity.addComponent(StaticCollider).addShape(sphere);
    const volume = entity.addComponent(PostProcess);
    volume.isGlobal = false;
    volume.priority = 1;
    volume.blendDistance = 2;
    const grading = volume.addEffect(ColorGradingEffect)!;
    const pixel = new Float32Array(4);
    const sample = (distance: number) => {
      camera.entity.transform.setPosition(sphere.radius + distance, 0, 0);
      engine.update();
      output.getPixelBuffer(pixel);
      return Array.from(pixel);
    };
    return { scene, volume, grading, sample };
  }

  it("fades a local volume continuously through its outer boundary", async () => {
    const { scene, volume, grading, sample } = await createLocalVolume();
    scene.background.solidColor.set(1, 0, 0, 1);
    grading.saturation.value = 0;
    for (const distance of [0, 1, 1.98, 2 - 1 / 512, 2, 2 + 1 / 512, 1]) {
      const weight = Math.max(0, 1 - distance / volume.blendDistance);
      const gray = 0.2126729 * weight;
      expectChannels(sample(distance), [1 - weight + gray, gray, gray, 1], 4);
      expect(scene.postProcessManager.getBlendEffect(ColorGradingEffect).isValid()).toBe(weight > 0);
    }
  });

  it("applies the blended contrast directly across a local volume", async () => {
    const { scene, grading, sample } = await createLocalVolume();
    scene.background.solidColor.set(0.5, 0.5, 0.5, 1);
    grading.contrast.value = 2;
    expect(sample(2)[0]).toBeCloseTo(0.5, 4);
    expect(sample(1)[0]).toBeCloseTo(contrastAt(0.5, 1.5), 4);
    expect(sample(0)[0]).toBeCloseTo(contrastAt(0.5, 2), 4);
  });

  it("blends effective tints across a local volume without leaking a zero-strength color", async () => {
    const { scene, grading, sample } = await createLocalVolume();
    scene.background.solidColor.set(1, 1, 1, 1);
    const global = scene.createRootEntity().addComponent(PostProcess).addEffect(ColorGradingEffect)!;
    global.highlights.value.set(1, 0, 0, 0.5);
    grading.highlights.value.set(0, 0, 1, 0);
    expectChannels(sample(1), [1, 0.75, 0.75, 1]);
    grading.highlights.value.a = 1;
    expectChannels(sample(0), [0, 0, 1, 1]);
    expectChannels(sample(1), [0.5, 0.25, 0.75, 1]);
    expectChannels(sample(2), [1, 0.5, 0.5, 1]);
  });

  it("fades custom LUTs across volume boundaries and mixes different sizes", async () => {
    const { scene, grading, sample } = await createLocalVolume();
    scene.background.solidColor.set(1, 0, 0, 1);
    grading.lutTexture.value = createStrip(scene.engine, [1, 2, 0]);
    expectChannels(sample(2), [1, 0, 0, 1]);
    expectChannels(sample(1), [0.5, 0, 0.5, 1]);
    const global = scene.createRootEntity().addComponent(PostProcess).addEffect(ColorGradingEffect)!;
    global.lutTexture.value = createStrip(scene.engine, [2, 0, 1], 4);
    scene.background.solidColor.r = 4;
    for (const distance of [0, 0.5, 1, 1.5, 2, 0]) {
      const weight = distance / 2;
      expectChannels(sample(distance), [0, 4 * weight, 4 * (1 - weight), 1]);
    }
  });

  it.each(["temperature", "tint"] as const)(
    "keeps HDR highlights continuous as blended %s crosses zero",
    async (key) => {
      const { scene, volume, grading, sample } = await createLocalVolume();
      scene.background.solidColor.set(0, 64, 0, 1);
      const global = scene.createRootEntity().addComponent(PostProcess).addEffect(ColorGradingEffect)!;
      global[key].value = -1;
      grading[key].value = 1;
      global.contrast.value = 0.9;
      grading.contrast.enabled = false;
      const midpoint = volume.blendDistance / 2;
      const neutral = sample(midpoint);
      const blend = scene.postProcessManager.getBlendEffect(ColorGradingEffect);
      expect(blend[key].value).toBe(0);
      expect(neutral[1]).toBeGreaterThan(1);
      for (const offset of [-1e-6, 1e-6]) {
        expectChannels(sample(midpoint + offset), neutral);
        expect(Math.sign(blend[key].value)).toBe(-Math.sign(offset));
      }
    }
  );

  it("adapts the selected white point to neutral RGB at each white-balance extreme", () => {
    // CIE daylight x at a source temperature of 4 kilokelvins.
    const x4000K = 0.244063 + 0.09911 / 4 + 2.9678 / 4 ** 2 - 4.607 / 4 ** 3;
    for (const [temperature, x] of [
      [-1, x4000K],
      [1, 0.31271 - 0.066]
    ]) {
      for (const tint of [-1, 1]) {
        const y = 2.87 * x - 3 * x * x - 0.27509507 + tint * 0.066;
        const X = x / y;
        const Z = (1 - x - y) / y;
        // Convert the selected illuminant at Y = 1 from XYZ to linear Rec. 709.
        const white = new Vector3(
          3.24097 * X - 1.53738 - 0.49861 * Z,
          -0.96924 * X + 1.87597 + 0.04156 * Z,
          0.05563 * X - 0.20398 + 1.05697 * Z
        );
        white.transformNormal(ColorGradingEffect._computeWhiteBalanceMatrix(temperature, tint, new Matrix()));
        expectChannels([white.x, white.y, white.z], [1, 1, 1]);
      }
    }
  });
});

describe("Uber color grading", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let camera: Camera;
  let post: PostProcess;
  let grading: ColorGradingEffect;

  function setOutput(
    view: Camera,
    format = TextureFormat.R32G32B32A32_SFloat,
    samples = MSAASamples.None,
    sRGB = false
  ) {
    const texture = new Texture2D(engine, SIZE, SIZE, format, false, sRGB);
    view.renderTarget = new RenderTarget(engine, SIZE, SIZE, texture, TextureFormat.Depth24Stencil8, samples);
  }

  function addCamera(name: string): Camera {
    const view = scene.createRootEntity(name).addComponent(Camera);
    view.entity.transform.setPosition(0, 0, 10);
    view.enablePostProcess = true;
    view.enableHDR = true;
    view.isAlphaOutputRequired = true;
    return view;
  }

  function readCenter(view = camera): number[] {
    const texture = view.renderTarget!.getColorTexture(0) as Texture2D;
    const pixel = texture.format === TextureFormat.R8G8B8A8_UNorm ? new Uint8Array(4) : new Float32Array(4);
    texture.getPixelBuffer(SIZE >> 1, SIZE >> 1, 1, 1, 0, pixel);
    return pixel instanceof Uint8Array ? Array.from(pixel, (v) => v / 255) : Array.from(pixel);
  }

  function render(): number[] {
    engine.update();
    return readCenter();
  }

  function addParticle(): ParticleMaterial {
    const particle = scene.createRootEntity("Particle").addComponent(ParticleRenderer);
    const material = new ParticleMaterial(engine);
    material.blendMode = BlendMode.Additive;
    material.baseColor.set(0.36, 0.16, 0.6, 0.5);
    particle.setMaterial(material);
    const { main, emission } = particle.generator;
    emission.rateOverTime.constant = 0;
    main.startSpeed.constant = 0;
    emission.shape = null;
    main.startLifetime.constant = 60;
    main.startSize.constant = 2;
    particle.generator.emit(1);
    return material;
  }

  function addScreen() {
    const screen = scene.createRootEntity("Screen").addComponent(MeshRenderer);
    screen.mesh = PrimitiveMesh.createPlane(engine, 8, 8);
    screen.entity.transform.setRotation(90, 0, 0);
    const material = new UnlitMaterial(engine);
    material.isTransparent = true;
    material.baseColor.set(0.18, 0.18, 0.18, 0.5);
    screen.setMaterial(material);
    return { screen, material };
  }

  function setUpHalfCoveredEdge(screen: MeshRenderer) {
    setOutput(camera, TextureFormat.R8G8B8A8_UNorm, MSAASamples.FourX);
    expect(camera.renderTarget!.antiAliasing).toBe(MSAASamples.FourX);
    camera.isOrthographic = true;
    camera.orthographicSize = 4;
    const halfPixelWidth = camera.orthographicSize / SIZE;
    screen.entity.transform.setPosition(screen.mesh.bounds.max.x + halfPixelWidth, 0, 0);
  }

  function addBloom(threshold = 0.05, volume = post): BloomEffect {
    const bloom = volume.addEffect(BloomEffect)!;
    bloom.intensity.value = 1;
    bloom.threshold.value = threshold;
    return bloom;
  }

  beforeEach(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    engine = await WebGLEngine.create({ canvas });
    scene = engine.sceneManager.scenes[0];
    camera = addCamera("Camera");
    post = scene.createRootEntity("Post").addComponent(PostProcess);
    grading = post.addEffect(ColorGradingEffect)!;
  });

  afterEach(() => {
    const error = engine._hardwareRenderer.gl.getError();
    vi.restoreAllMocks();
    engine.destroy();
    expect(error).toBe(WebGL2RenderingContext.NO_ERROR);
  });

  it("tints shadows, midtones and HDR highlights with smooth transitions and unchanged coverage", () => {
    setOutput(camera);
    grading.shadows.value.set(0, 0, 1, 1);
    grading.midtones.value.set(0, 1, 0, 1);
    grading.highlights.value.set(1, 0, 0, 1);
    // Halfway between each pair of anchors the neighboring tints contribute equally.
    for (const [gray, r, g, b] of [
      [0.09, 0, 0.045, 0.045],
      [0.18, 0, 0.18, 0],
      [0.59, 0.295, 0.295, 0],
      [2, 2, 0, 0]
    ]) {
      scene.background.solidColor.set(gray, gray, gray, 1);
      expectChannels(render(), [r, g, b, 1], 2);
    }
    scene.background.solidColor.set(2, 2, 2, 0.5);
    grading.highlights.value.a = 0.5;
    expectChannels(render(), [1, 0.5, 0.5, 0.5]);
    grading.enabled = false;
    expectChannels(render(), [1, 1, 1, 0.5]);
  });

  it("switches between global and tonal controls without reusing the previous frame's settings", () => {
    setOutput(camera);
    scene.background.solidColor.set(4, 2, 0.5, 1);
    grading.saturation.value = 0;
    const gray = render();
    grading.highlights.value.set(0.5, 0.25, 1, 1);
    expectChannels(render(), [gray[0] * 0.5, gray[1] * 0.25, gray[2], 1]);
    grading.saturation.value = NaN;
    expectChannels(render(), [2, 0.5, 0.5, 1]);
    grading.saturation.value = 0;
    grading.highlights.value.a = 0;
    expectChannels(render(), gray);
  });

  it("tints HDR highlights before ACES compresses them", () => {
    setOutput(camera);
    post.addEffect(TonemappingEffect)!.mode.value = TonemappingMode.ACES;
    const clear = scene.background.solidColor;
    clear.set(1, 0.5, 0.25, 1);
    const reference = render();
    clear.set(2, 2, 2, 1);
    const white = render();
    grading.highlights.value.set(0.5, 0.25, 0.125, 1);
    expectChannels(render(), reference);
    grading.highlights.value.a = 0;
    expectChannels(render(), white);
  });

  it("tints after global adjustments, before the display LUT, and preserves uncovered black", () => {
    setOutput(camera);
    grading.contrast.value = 0;
    grading.midtones.value.set(1, 0, 0, 1);
    grading.lutTexture.value = createStrip(engine, [2, 0, 1]);
    scene.background.solidColor.set(1, 1, 1, 1);
    expectChannels(render(), [0, 0.18, 0, 1], 2);
    grading.midtones.value.set(1, 1, 1, 1);
    expectChannels(render(), [0.18, 0.18, 0.18, 1], 2);
    grading.midtones.value.set(1, 0, 0, 1);
    scene.background.solidColor.set(0, 0, 0, 0);
    expectChannels(render(), [0, 0, 0, 0]);
  });

  it("samples raw LUT codes at fractional coordinates and blends in linear light", () => {
    setOutput(camera);
    const rgb = [0.35, 0.18, 0.027];
    scene.background.solidColor.set(rgb[0], rgb[1], rgb[2], 1);
    const original = render();
    grading.lutTexture.value = createStrip(engine);
    expectChannels(render(), original, 2);
    grading.lutTexture.value = createStrip(engine, [2, 0, 1]);
    const swapped = [original[2], original[0], original[1], 1];
    for (const strength of [0, 0.25, 1]) {
      grading.lutIntensity.value = strength;
      expectChannels(
        render(),
        original.map((value, i) => value + strength * (swapped[i] - value)),
        2
      );
    }
    grading.lutTexture.value = null;
    expectChannels(render(), original);
  });

  it("warns once per invalid LUT across frames and leaves an empty slot silent", () => {
    setOutput(camera);
    if (!Logger.isEnabled) {
      Logger.enable();
      onTestFinished(() => Logger.disable());
    }
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    const square = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const srgb = new Texture2D(engine, 256, 16, TextureFormat.R8G8B8A8_UNorm, false, true);
    for (const texture of [square, srgb, square, null]) {
      grading.lutTexture.value = texture;
      expect(grading.isValid()).toBe(false);
      render();
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(1, expect.stringContaining("N²"));
    expect(warn).toHaveBeenNthCalledWith(2, expect.stringContaining("isSRGBColorSpace"));
  });

  it("clamps strength and releases the transient lookup binding", () => {
    setOutput(camera);
    expect(grading.lutIntensity.value).toBe(1);
    const texture = createStrip(engine);
    grading.lutTexture.value = texture;
    grading.lutIntensity.value = -1;
    expect(grading.lutIntensity.value).toBe(0);
    expect(grading.isValid()).toBe(false);
    grading.lutIntensity.value = 2;
    expect(grading.lutIntensity.value).toBe(1);
    expect(grading.isValid()).toBe(true);
    const refs = texture.refCount;
    render();
    expect(texture.refCount).toBe(refs);
    grading.lutTexture.value = null;
    render();
    expect(texture.refCount).toBe(0);
  });

  it("maps the whole HDR color through a grayscale LUT without leaking the original highlights", () => {
    setOutput(camera);
    // Copy green to every channel. A pure red highlight should map to black.
    grading.lutTexture.value = createStrip(engine, [1, 1, 1]);
    scene.background.solidColor.set(4, 0, 0, 1);
    expectChannels(render(), [0, 0, 0, 1]);
    scene.background.solidColor.set(4, 2, 0.5, 1);
    expectChannels(render(), [2, 2, 2, 1], 2);
    grading.lutIntensity.value = 0.5;
    expectChannels(render(), [3, 2, 1.25, 1], 2);
  });

  it("keeps HDR headroom and prevents a custom black lift from coloring uncovered pixels", () => {
    setOutput(camera);
    scene.background.solidColor.set(4, 2, 0.5, 1);
    grading.lutTexture.value = createStrip(engine);
    expectChannels(render(), [4, 2, 0.5, 1], 2);
    const lifted = createStrip(engine);
    lifted.setPixelBuffer(new Uint8Array(lifted.width * lifted.height * 4).fill(255));
    grading.lutTexture.value = lifted;
    for (const alpha of [0, 0.5, 1]) {
      scene.background.solidColor.set(0, 0, 0, alpha);
      expectChannels(render(), [alpha, alpha, alpha, alpha]);
    }
  });

  it("applies the custom strip after contrast and tonemapping", () => {
    setOutput(camera);
    scene.background.solidColor.set(2, 0.6, 0.15, 1);
    grading.contrast.value = 1.2;
    post.addEffect(TonemappingEffect)!.mode.value = TonemappingMode.ACES;
    const mapped = render();
    grading.lutTexture.value = createStrip(engine, [2, 0, 1]);
    expectChannels(render(), [mapped[2], mapped[0], mapped[1], 1], 2);
    grading.lutIntensity.value = 0.5;
    expect(render()[0]).toBeCloseTo((mapped[0] + mapped[2]) * 0.5, 2);
  });

  it("uses sRGB coordinates, decodes the result once and preserves the display code on sRGB output", () => {
    const strip = createStrip(engine);
    const pixels = new Uint8Array(strip.width * strip.height * 4);
    strip.getPixelBuffer(pixels);
    for (let i = 0; i < pixels.length; i += 4) pixels[i] = 255 - pixels[i];
    strip.setPixelBuffer(pixels);
    grading.lutTexture.value = strip;
    const red = 0.18;
    const inverted = 1 - Color.linearToSRGBSpace(red);
    scene.background.solidColor.set(red, 0.35, 0.027, 1);
    setOutput(camera);
    expect(render()[0]).toBeCloseTo(Color.sRGBToLinearSpace(inverted), 3);
    setOutput(camera, TextureFormat.R8G8B8A8_UNorm, MSAASamples.None, true);
    expect(render()[0]).toBeCloseTo(inverted, 2);
  });

  it.each([false, true])("compiles the Bloom and dirt variant with grading enabled = %s", (enabled) => {
    const macros = ["ENABLE_EFFECT_BLOOM", "BLOOM_DIRT"];
    if (enabled) macros.push("ENABLE_EFFECT_COLOR_GRADING");
    expect(Engine._builtinShaders.uber.compileVariant(engine, macros)).toBe(true);
  });

  it("grades saturation, temperature and log contrast on an sRGB target", () => {
    setOutput(camera, TextureFormat.R8G8B8A8_UNorm, MSAASamples.None, true);
    const rgb = [0.04, 0.18, 0.4];
    scene.background.solidColor.set(rgb[0], rgb[1], rgb[2], 1);
    expectChannels(render(), rgb.map(Color.linearToSRGBSpace), 2);
    expect(scene.postProcessManager._isValid()).toBe(false);
    const gray = 0.2126729 * rgb[0] + 0.7151522 * rgb[1] + 0.072175 * rgb[2];
    for (const saturation of [0, 2]) {
      grading.saturation.value = saturation;
      expectChannels(
        render(),
        rgb.map((v) => Color.linearToSRGBSpace(Math.max(0, gray + saturation * (v - gray)))),
        2
      );
    }
    expect(scene.postProcessManager._isValid()).toBe(true);
    grading.saturation.value = 1;
    scene.background.solidColor.set(0.25, 0.25, 0.25, 1);
    grading.temperature.value = 1;
    const warm = render();
    grading.temperature.value = -1;
    const cool = render();
    expectChannels(warm, whiteBalance(0.25, 0.25, 0.25, 1, 0).map(Color.linearToSRGBSpace), 2);
    expectChannels(cool, whiteBalance(0.25, 0.25, 0.25, -1, 0).map(Color.linearToSRGBSpace), 2);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(cool[2]).toBeGreaterThan(cool[0]);
    const warmRedToBlue = Color.sRGBToLinearSpace(warm[0]) / Color.sRGBToLinearSpace(warm[2]);
    const coolBlueToRed = Color.sRGBToLinearSpace(cool[2]) / Color.sRGBToLinearSpace(cool[0]);
    expect(coolBlueToRed / warmRedToBlue).toBeCloseTo(1, 1);
    grading.temperature.value = 0;
    scene.background.solidColor.set(rgb[0], rgb[1], rgb[2], 1);
    for (const contrast of [0, 1.8]) {
      grading.contrast.value = contrast;
      expectChannels(
        render(),
        rgb.map((v) => Color.linearToSRGBSpace(contrastAt(v, contrast))),
        2
      );
    }
  });

  it.each([MSAASamples.None, MSAASamples.FourX])("ignores hidden clear RGB at half coverage (%ix MSAA)", (samples) => {
    const { screen, material } = addScreen();
    material.baseColor.set(0.1, 0.1, 0.1, 0.5);
    if (samples === MSAASamples.FourX) {
      setUpHalfCoveredEdge(screen);
      material.isTransparent = false;
      material.baseColor.a = 1;
    } else {
      setOutput(camera);
    }
    grading.saturation.value = 2;
    const clear = scene.background.solidColor;
    clear.set(0, 0, 0, 0);
    const gray = render();
    expectChannels(gray, [0.05, 0.05, 0.05, 0.5], 2);
    clear.set(0.8, 0, 0, 0);
    expect(render()).toEqual(gray);
    clear.a = 1 / 1024;
    expectChannels(render(), gray, 2);
    clear.a = 1;
    const visible = render();
    expect(visible[0]).toBeGreaterThan(visible[1]);
  });

  it("removes negative and invalid HDR channels before white balance can mix them", () => {
    setOutput(camera);
    const source = new Texture2D(engine, 1, 1, TextureFormat.R32G32B32A32_SFloat, false, false);
    const onRender = PostProcessUberPass.prototype.onRender;
    vi.spyOn(PostProcessUberPass.prototype, "onRender").mockImplementation(function (view, _, destination) {
      onRender.call(this, view, source, destination);
    });
    grading.temperature.value = 0.45;
    grading.tint.value = 0.25;
    const sample = (r: number, g: number, b: number) => {
      source.setPixelBuffer(new Float32Array([r, g, b, 1]));
      return render();
    };
    const blue = sample(0, 0, 0.25);
    expect(blue[2]).toBeGreaterThan(0);
    expectChannels(sample(-1, NaN, 0.25), blue);
    expectChannels(sample(-Infinity, Infinity, 0.25), blue);
    grading.contrast.value = 0.5;
    const highlight = sample(0, MAX_B10, 0.25);
    expect(highlight[1]).toBeGreaterThan(1);
    for (const finite of [65536, 1e20, (2 - 2 ** -23) * 2 ** 127]) {
      expectChannels(sample(0, finite, 0.25), highlight);
    }
  });

  it.each([
    [49152, 0.5], // Only the scene plus Bloom exceeds FP16.
    [32768, 2] // The scaled Bloom alone exceeds FP16.
  ])("saturates finite HDR highlights before grading (scene %i, Bloom ×%f)", (sceneGreen, intensity) => {
    setOutput(camera);
    scene.background.solidColor.set(0, sceneGreen, 0, 1);
    grading.contrast.value = 0.5;
    expect(render()[1]).toBeCloseTo(contrastAt(sceneGreen, 0.5), 2);
    const bloom = addBloom(0);
    bloom.maxIterations.value = 1;
    bloom.intensity.value = intensity;
    expect(render()[1]).toBeCloseTo(contrastAt(MAX_B10, 0.5), 2);
  });

  it.each([false, true])("rejects invalid Bloom dirt channels before grading (Lens Flare = %s)", (withFlare) => {
    setOutput(camera);
    scene.background.solidColor.set(0.25, 0.5, 0.125, 1);
    grading.contrast.value = 1.5;
    const bloom = addBloom(0);
    const dirt = new Texture2D(engine, 1, 1, TextureFormat.R32G32B32A32_SFloat, false, false);
    bloom.dirtTexture.value = dirt;
    bloom.dirtIntensity.value = 1;
    dirt.setPixelBuffer(new Float32Array([0, 0, 0, 1]));
    let clean = render();
    if (withFlare) {
      const flare = post.addEffect(LensFlareEffect)!;
      flare.threshold.value = 0;
      flare.intensity.value = 1;
      const withoutFlare = clean;
      clean = render();
      expect(clean[0]).toBeGreaterThan(withoutFlare[0]);
    }
    const [red, green, blue, alpha] = clean;
    expect(Math.min(red, green, blue)).toBeGreaterThan(0);
    for (const invalid of [NaN, Infinity]) {
      dirt.setPixelBuffer(new Float32Array([invalid, 0, 0, 1]));
      expectChannels(render(), [0, green, blue, alpha]);
    }
  });

  it("keeps Bloom active when a grading parameter becomes NaN", () => {
    setOutput(camera);
    scene.background.solidColor.set(0.25, 0.5, 0.125, 1);
    const ungraded = render();
    addBloom(0);
    const withBloom = render();
    expect(withBloom[1]).toBeGreaterThan(ungraded[1]);
    grading.contrast.value = 1.5;
    expect(render()[1]).not.toBeCloseTo(withBloom[1], 3);
    grading.tint.value = NaN;
    expectChannels(render(), withBloom);
  });

  it("isolates GPU tint and volume overrides across two cameras in both render orders", () => {
    scene.background.solidColor.set(0.25, 0.25, 0.25, 1);
    const second = addCamera("Second");
    setOutput(camera);
    setOutput(second);
    const overlay = scene.createRootEntity("Overlay").addComponent(PostProcess);
    overlay.layer = Layer.Layer1;
    overlay.priority = 1;
    second.priority = 1;
    const overrides = overlay.addEffect(ColorGradingEffect)!;
    overrides.tint.value = -0.6;
    overrides.temperature.enabled = false;
    grading.tint.value = 0.6;
    grading.temperature.value = -0.25;
    camera.postProcessMask = Layer.Layer0;
    second.postProcessMask = Layer.Layer0 | Layer.Layer1;
    addBloom(10, overlay); // Exercise shared Uber state even when the second camera's grading is disabled.
    const uber = vi.spyOn(PostProcessUberPass.prototype, "onRender");
    const checkOrder = (first: Camera, last: Camera) => {
      uber.mockClear();
      engine.update();
      expect(uber.mock.calls.map(([view]) => view.entity.name)).toEqual([first.entity.name, last.entity.name]);
    };
    const expected = (temperature: number, tint: number) => {
      const alpha = scene.background.solidColor.a;
      return [...whiteBalance(0.25, 0.25, 0.25, temperature, tint).map((v) => v * alpha), alpha];
    };
    checkOrder(camera, second);
    const magenta = readCenter();
    const green = readCenter(second);
    expectChannels(magenta, expected(-0.25, 0.6));
    expectChannels(green, expected(-0.25, -0.6));
    expect(magenta[0]).toBeGreaterThan(magenta[1]);
    expect(green[1]).toBeGreaterThan(green[0]);
    camera.priority = second.priority + 1;
    scene.background.solidColor.a = 0.5;
    overrides.temperature.enabled = true;
    overrides.temperature.value = 0.25;
    checkOrder(second, camera);
    expectChannels(readCenter(), expected(-0.25, 0.6));
    expectChannels(readCenter(second), expected(0.25, -0.6));
    overrides.enabled = false;
    second.postProcessMask = Layer.Layer1;
    checkOrder(second, camera);
    expectChannels(readCenter(second), [0.125, 0.125, 0.125, 0.5]);
    expectChannels(readCenter(), expected(-0.25, 0.6));
  });

  it("renders the cloned volume with independent grading parameters", () => {
    setOutput(camera);
    const rgb = [0.5, 0.25, 0.125] as const;
    scene.background.solidColor.set(...rgb, 1);
    grading.saturation.value = 0;
    const clone = post.entity.clone();
    scene.addRootEntity(clone);
    const volume = clone.getComponent(PostProcess)!;
    volume.layer = Layer.Layer1;
    const clonedEffect = volume.getEffect(ColorGradingEffect)!;
    expect(clonedEffect.saturation.value).toBe(0);
    clonedEffect.saturation.value = 2;
    expect(grading.saturation.value).toBe(0);
    clonedEffect.shadows.value.set(0, 0.5, 1, 0.5);
    expect(grading.shadows.value).toEqual(new Color());

    const gray = 0.2126729 * rgb[0] + 0.7151522 * rgb[1] + 0.072175 * rgb[2];
    camera.postProcessMask = Layer.Layer1;
    expectChannels(render(), [...rgb.map((v) => Math.max(0, 2 * v - gray)), 1]);
    camera.postProcessMask = Layer.Layer0;
    expectChannels(render(), [gray, gray, gray, 1]);
  });

  it.each(["disabled", "neutral"])("reclaims grading-only targets when %s and renders again", (state) => {
    setOutput(camera);
    scene.background.solidColor.set(0.5, 0.25, 0.125, 1);
    const ungraded = render();
    const pool = engine._renderTargetPool;
    const targets = () => engine.resourceManager.findResourcesByType(RenderTarget);
    pool.gc();
    const baseline = targets().map((rt) => rt.instanceId);
    grading.saturation.value = 0;
    const graded = render();
    expect(graded[0]).not.toBeCloseTo(ungraded[0], 3);
    const transient = targets().filter((rt) => !baseline.includes(rt.instanceId));
    expect(transient.length).toBeGreaterThan(0);
    const attachments = transient.map((rt) => rt.getColorTexture(0)!);

    if (state === "disabled") grading.enabled = false;
    else grading.saturation.value = 1;
    expectChannels(render(), ungraded);
    pool.gc();
    expect(targets().map((rt) => rt.instanceId)).toEqual(baseline);
    expect(attachments.every((texture) => texture.destroyed)).toBe(true);
    grading.saturation.value = 0;
    grading.enabled = true;
    expectChannels(render(), graded);
  });

  it("grades an opaque 4x MSAA frame without replaying scene draws or Bloom", () => {
    addParticle();
    addScreen();
    addBloom();
    camera.enableHDR = false;
    camera.isAlphaOutputRequired = false;
    expect(camera.msaaSamples).toBe(MSAASamples.FourX);
    scene.background.solidColor.set(0, 0, 0, 1);
    engine.update();
    const draw = vi.spyOn(engine._hardwareRenderer, "drawPrimitive");
    const blit = vi.spyOn(Blitter, "_blitTexture");
    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    const frame = () => {
      vi.clearAllMocks();
      engine.update();
      const calls = blit.mock.calls;
      const bloom = calls.filter((call) => call[5]?.shader.name === BloomEffect.SHADER_NAME);
      const counts = {
        scene: draw.mock.calls.length - calls.length,
        bloom: bloom.length,
        prefilters: bloom.filter((call) => call[6] === 0).length,
        uber: calls.filter((call) => call[5]?.shader.name === PostProcessUberPass.UBER_SHADER_NAME).length,
        msaa: allocate.mock.calls.filter((call) => call[7] === MSAASamples.FourX).length
      };
      const gl = engine._hardwareRenderer.gl;
      const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { counts, pixels };
    };
    const control = frame();
    expect(control.counts.scene).toBeGreaterThanOrEqual(2);
    expect(control.counts.bloom).toBeGreaterThan(1);
    expect(control.counts).toMatchObject({ prefilters: 1, uber: 1, msaa: 1 });
    grading.contrast.value = 1.25;
    const graded = frame();
    expect(graded.counts).toEqual(control.counts);
    expect(graded.pixels.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
    expect(graded.pixels.some((v, i) => i % 4 !== 3 && v !== control.pixels[i])).toBe(true);
  });

  it.each([false, true])("keeps additive light stable as black background opacity changes (HDR = %s)", (hdr) => {
    camera.enableHDR = hdr;
    setOutput(camera);
    addParticle();
    const clear = scene.background.solidColor;
    clear.set(0, 0, 0, 0);
    grading.contrast.value = 2;
    const light = render().slice(0, 3);
    expect(light[2]).toBeGreaterThan(0);
    for (const alpha of [1 / 255, 0.01, 0.1, 0.3, 0.5, 0.99, 1]) {
      clear.a = alpha;
      const sample = render();
      expectChannels(sample.slice(0, 3), light);
      expect(sample[3]).toBeCloseTo(alpha, 2);
    }
  });

  it("grades the resolved RGB of a half-covered MSAA pixel", () => {
    const { screen, material } = addScreen();
    setUpHalfCoveredEdge(screen);
    material.isTransparent = false;
    material.baseColor.set(0.18, 0.18, 0.18, 1);
    scene.background.solidColor.set(0, 0, 0, 0);
    const neutral = render();
    expectChannels(neutral, [0.09, 0.09, 0.09, 0.5], 2);
    grading.contrast.value = 2;
    const edge = render();
    expectChannels(edge, [...neutral.slice(0, 3).map((v) => contrastAt(v, 2)), neutral[3]], 2);
    expect(edge[0]).toBeLessThan(neutral[0]);
    screen.entity.transform.setPosition(0, 0, 0);
    expectChannels(render(), [0.18, 0.18, 0.18, 1], 2);
  });

  it("grades a BeforeUber replacement continuously across alpha, independently of the camera clear", () => {
    setOutput(camera);
    vi.spyOn(camera, "_getInternalColorTextureFormat").mockReturnValue(TextureFormat.R32G32B32A32_SFloat);
    const alphas = [0, 1e-20, 1 / 255, 0.5, 0.501, 1];
    const replacement = new Texture2D(engine, SIZE, 1, TextureFormat.R32G32B32A32_SFloat, false, false);
    const row = new Float32Array(SIZE * 4);
    alphas.forEach((alpha, i) => row.set([0, 0, 0.2, alpha], i * 4));
    replacement.setPixelBuffer(row);
    class CopyPass extends PostProcessPass {
      input?: Texture2D;
      onRender(view: Camera, source: Texture2D, target: RenderTarget | null) {
        Blitter.blitTexture(view.engine, this.input ?? source, target);
      }
    }
    const replace = new CopyPass(engine);
    const copy = new CopyPass(engine);
    replace.input = replacement;
    replace.event = PostProcessPassEvent.BeforeUber;
    copy.event = replace.event + 1;
    engine.addPostProcessPass(replace);
    engine.addPostProcessPass(copy);

    const clear = scene.background.solidColor;
    const output = camera.renderTarget!.getColorTexture(0) as Texture2D;
    const pixels = new Float32Array(alphas.length * 4);
    for (const contrast of [0, 0.5, 2]) {
      grading.contrast.value = contrast;
      const lift = contrastAt(0, contrast);
      for (const opacity of [0, 0.5]) {
        clear.set(0.8, 0, 0, opacity);
        engine.update();
        output.getPixelBuffer(0, SIZE >> 1, alphas.length, 1, 0, pixels);
        alphas.forEach((alpha, i) => {
          const expected = [alpha * lift, alpha * lift, contrastAt(0.2, contrast) - (1 - alpha) * lift, alpha];
          expectChannels(pixels.subarray(i * 4, i * 4 + 4), expected, 5);
        });
      }
    }
    replace.isActive = false;
    clear.set(0.8, 0, 0, 1);
    expect(render()[0]).toBeGreaterThan(0.8);
  });

  it("preserves clear coverage and grades zero-alpha Bloom after its brightness threshold", () => {
    setOutput(camera);
    grading.contrast.value = 2;
    for (const alpha of [1, 0.5, 0]) {
      scene.background.solidColor.set(0.18, 0.18, 0.18, alpha);
      const gray = contrastAt(0.18 * alpha, 2);
      expectChannels(render(), [gray, gray, gray, alpha]);
    }
    scene.background.solidColor.set(0, 0, 0, 0);
    grading.contrast.value = 0;
    expectChannels(render(), [0, 0, 0, 0], 4);
    const { screen, material } = addScreen();
    screen.entity.transform.setScale(0.25, 0.25, 0.25);
    material.isTransparent = false;
    material.baseColor.set(8, 6, 4, 1);
    addBloom(0.8);
    const halo = () => {
      engine.update();
      const pixels = new Float32Array(SIZE * SIZE * 4);
      (camera.renderTarget!.getColorTexture(0) as Texture2D).getPixelBuffer(pixels);
      let peak = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] === 0) peak = Math.max(peak, pixels[i]);
      }
      return peak;
    };
    expect(halo()).toBe(0);
    grading.contrast.value = 1;
    const neutral = halo();
    expect(neutral).toBeGreaterThan(0);
    for (const contrast of [0.5, 2]) {
      grading.contrast.value = contrast;
      const expected = contrastAt(neutral, contrast) - contrastAt(0, contrast);
      expect(halo() / expected).toBeCloseTo(1, 2);
    }
  });

  it("preserves the unlit channels of a blue additive particle over a transparent HDR clear", () => {
    setOutput(camera);
    scene.background.solidColor.set(128, 256, 512, 0);
    grading.contrast.value = 2;
    addParticle().baseColor.set(0, 0, 0.5, 0.5);
    const [red, green, blue, alpha] = render();
    expect([red, green, alpha]).toEqual([0, 0, 0]);
    expect(blue).toBeGreaterThan(0);
  });

  it.each([TonemappingMode.Neutral, TonemappingMode.ACES])(
    "caps graded Float32 highlights with and without tonemapping in mode %s",
    (mode) => {
      setOutput(camera);
      vi.spyOn(camera, "_getInternalColorTextureFormat").mockReturnValue(TextureFormat.R32G32B32A32_SFloat);
      const clear = scene.background.solidColor;
      const bright = [1e20, 16384, 8192] as const;
      const inRangeBlue = 8;
      clear.set(bright[0], bright[1], inRangeBlue, 1);
      grading.contrast.value = 2;
      const highlight = render();
      expect(highlight.slice(0, 2)).toEqual([MAX_B10, MAX_B10]);
      expect(highlight[2] / contrastAt(inRangeBlue, grading.contrast.value)).toBeCloseTo(1, 4);
      grading.temperature.value = 0.25;
      clear.set(...bright, 0);
      expect(render()).toEqual([0, 0, 0, 0]);
      clear.a = 1;
      post.addEffect(TonemappingEffect)!.mode.value = mode;
      const mapped = render();
      for (const v of mapped.slice(0, 3)) {
        expect(v).toBeGreaterThan(0.95);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(mapped[3]).toBe(1);
    }
  );
});
