import {
  BlendMode,
  Blitter,
  BloomEffect,
  Camera,
  Color,
  ColorGradingEffect,
  Engine,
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SIZE = 64;

function expectChannels(actual: ArrayLike<number>, expected: number[], precision = 3) {
  expected.forEach((channel, i) => expect(actual[i]).toBeCloseTo(channel, precision));
}

function contrastAt(value: number, multiplier: number): number {
  const log = (x: number) => Math.log2(x / 0.18 + 0.047996);
  return Math.max(0, 0.18 * (2 ** (log(0.18) + multiplier * (log(value) - log(0.18))) - 0.047996));
}

// Independent two-step LMS adaptation for comparison with the matrix sent to the GPU.
function whiteBalance(r: number, g: number, b: number, temperature: number, tint: number): number[] {
  const gains = computeWhiteBalanceGains(temperature, tint, new Vector3());
  const l = (0.390405 * r + 0.549941 * g + 0.00892632 * b) * gains.x;
  const m = (0.0708416 * r + 0.963172 * g + 0.00135775 * b) * gains.y;
  const s = (0.0231082 * r + 0.128021 * g + 0.936245 * b) * gains.z;
  return [
    2.85847 * l - 1.62879 * m - 0.024891 * s,
    -0.210182 * l + 1.1582 * m + 0.000324281 * s,
    -0.041812 * l - 0.118169 * m + 1.06867 * s
  ];
}

describe("ColorGradingEffect", () => {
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

  it("restores a reused white-balance matrix to identity when the controls return to neutral", () => {
    const matrix = computeWhiteBalanceMatrix(0.45, -0.25, new Matrix());
    const identity = new Matrix();
    expect(matrix.elements).not.toEqual(identity.elements);
    computeWhiteBalanceMatrix(0, 0, matrix);
    expect(matrix.elements).toEqual(identity.elements);
  });

  it("folds LMS adaptation into one matrix", () => {
    for (const [temperature, tint] of [
      [0.6, -0.25],
      [-0.55, 0.4],
      [0, 0.5]
    ]) {
      const input = new Vector3(0.42, 0.27, 0.13);
      const expected = whiteBalance(input.x, input.y, input.z, temperature, tint);
      input.transformNormal(computeWhiteBalanceMatrix(temperature, tint, new Matrix()));
      expectChannels([input.x, input.y, input.z], expected, 5);
    }
  });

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
        white.transformNormal(computeWhiteBalanceMatrix(temperature, tint, new Matrix()));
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

  it.each([
    [false, "mediump"],
    [true, "highp"]
  ] as const)("compiles the Uber precision and backdrop varying with grading enabled = %s", (enabled, precision) => {
    const sources = vi.spyOn(engine._hardwareRenderer.gl, "shaderSource");
    const macros = ["ENABLE_EFFECT_BLOOM", "BLOOM_DIRT"];
    if (enabled) macros.push("ENABLE_EFFECT_COLOR_GRADING");
    expect(Engine._builtinShaders.uber.compileVariant(engine, macros)).toBe(true);
    const [vertex, fragment] = sources.mock.calls.map(([, source]) => source);
    for (const declaration of ["sampler2D renderer_BlitTexture", "vec4 color", "vec3 bloom", "vec3 dirt"]) {
      expect(fragment).toContain(`${precision} ${declaration}`);
    }
    const gradeBackdrop = /gradeRGB\s*\(\s*material_GradingBackdrop\s*\)/;
    expect(fragment).not.toMatch(gradeBackdrop);
    if (enabled) {
      expect(vertex).toMatch(gradeBackdrop);
      expect(vertex).toContain("flat out vec3 v_gradedBackdrop");
      expect(fragment).toContain("flat in vec3 v_gradedBackdrop");
    } else {
      expect(vertex + fragment).not.toContain("v_gradedBackdrop");
    }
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

  it("uses the default contrast for NaN and recovers on the next frame", () => {
    setOutput(camera);
    scene.background.solidColor.set(0.25, 0.4, 0.16, 1);
    grading.contrast.value = 1.2;
    const graded = render();
    grading.contrast.value = NaN;
    expectChannels(render(), [0.25, 0.4, 0.16, 1]);
    grading.contrast.value = 1.2;
    expectChannels(render(), graded);
    expect(scene.postProcessManager.getBlendEffect(ColorGradingEffect).contrast.value).toBe(1.2);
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
    expectChannels(sample(-Infinity, Infinity, 0.25), sample(0, 65504, 0.25));
  });

  it("preserves additive RGB at zero alpha in the final canvas output", () => {
    scene.background.solidColor.set(0, 0, 0, 0);
    addParticle().baseColor.set(0, 0, 0.5, 0.5);
    setOutput(camera);
    const target = camera.renderTarget;
    for (const saturation of [1, 0]) {
      grading.saturation.value = saturation;
      camera.renderTarget = target;
      const linear = render();
      expect(linear[2]).toBeGreaterThan(0);
      expect(linear[3]).toBe(0);
      camera.renderTarget = null;
      engine.update();
      const gl = engine._hardwareRenderer.gl;
      const pixel = new Uint8Array(4);
      gl.readPixels(SIZE >> 1, SIZE >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      expectChannels(
        Array.from(pixel, (v) => v / 255),
        [...linear.slice(0, 3).map(Color.linearToSRGBSpace), 0],
        2
      );
    }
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

  it("keeps additive particle light independent of clear alpha through occlusion and Bloom", () => {
    setOutput(camera);
    const particle = addParticle();
    const clear = scene.background.solidColor;
    const lightAt = (alpha: number) => {
      clear.a = alpha;
      particle.baseColor.a = 0;
      const unlit = render();
      particle.baseColor.a = 0.5;
      const lit = render();
      expect(lit[3]).toBeCloseTo(unlit[3], 3);
      return lit.slice(0, 3).map((v, i) => v - unlit[i]);
    };
    const checkAlpha = () => {
      const opaque = lightAt(1);
      for (const a of [0.5, 0.1, 0.01, 0]) expectChannels(lightAt(a), opaque);
      return opaque[0];
    };
    clear.set(0, 0, 0, 1);
    grading.contrast.value = 1.25;
    expect(checkAlpha()).toBeCloseTo(0.18, 3);
    grading.contrast.value = 0.5;
    expect(checkAlpha()).toBeGreaterThan(0);
    clear.set(0.125, 0.0625, 0.25, 1);
    expect(checkAlpha()).toBeGreaterThan(0);

    clear.set(0, 0, 0, 0);
    const { screen, material } = addScreen();
    particle.baseColor.a = 0;
    grading.contrast.value = 2;
    const gray = contrastAt(0.18 * 0.5, 2);
    expectChannels(render(), [gray, gray, gray, 0.5]);
    grading.contrast.value = 1.25;
    screen.priority = -1;
    const inFront = checkAlpha();
    screen.priority = 1;
    const behind = checkAlpha();
    expect(behind).toBeGreaterThan(0);
    expect(behind).toBeLessThan(inFront);
    const bloom = addBloom();
    expect(checkAlpha()).toBeGreaterThan(behind);
    bloom.highQualityFiltering.value = true;
    const filtered = lightAt(0)[0];
    bloom.dirtTexture.value = engine._basicResources.whiteTexture2D;
    bloom.dirtIntensity.value = 1;
    expect(lightAt(0)[0]).toBeGreaterThan(filtered);
    bloom.dirtTexture.value = null;
    expect(lightAt(0)[0]).toBeCloseTo(filtered, 3);
    bloom.enabled = false;
    material.isTransparent = false;
    screen.entity.transform.setPosition(5, 0, 0);
    expect(checkAlpha()).toBeCloseTo(0.18, 3);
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
    const blit = vi.spyOn(Blitter, "blitTexture");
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

  it("grades a genuinely half-covered MSAA edge in front of an additive particle", () => {
    const particle = addParticle();
    const { screen, material } = addScreen();
    setOutput(camera, TextureFormat.R8G8B8A8_UNorm, MSAASamples.FourX);
    expect(camera.renderTarget!.antiAliasing).toBe(MSAASamples.FourX);
    camera.isOrthographic = true;
    camera.orthographicSize = 4;
    const pixelWidth = (2 * camera.orthographicSize) / SIZE;
    screen.entity.transform.setPosition(4 + pixelWidth / 2, 0, 0);
    screen.priority = 1;
    material.baseColor.set(0, 0, 0, 1);
    scene.background.solidColor.set(0, 0, 0, 0);
    screen.enabled = false;
    const open = render();
    expect(open[0]).toBeGreaterThan(0.15);
    expect(open[3]).toBe(0);
    screen.enabled = true;
    const edge = render();
    expect(edge[3]).toBeCloseTo(0.5, 2);
    expect(edge[0]).toBeCloseTo(open[0] * (1 - edge[3]), 2);
    grading.contrast.value = 1.5;
    const graded = render();
    expect(graded[0]).toBeLessThan(edge[0]);
    expect(graded[3]).toBe(edge[3]);
    edge.slice(0, 3).forEach((v, i) => expect(Math.abs(graded[i] - contrastAt(v, 1.5))).toBeLessThan(2 / 255));
    scene.background.solidColor.a = 1;
    expect(render()).toEqual([...graded.slice(0, 3), 1]);
    particle.baseColor.a = 0;
    expect(render()).toEqual([0, 0, 0, 1]);
  });

  it("grades the replacement RGBA written by a custom pass through a ping-pong copy", () => {
    setOutput(camera);
    const input = [0.125, 0.0625, 0.25, 0.5];
    const replacement = new Texture2D(engine, 1, 1, TextureFormat.R32G32B32A32_SFloat, false, false);
    replacement.setPixelBuffer(new Float32Array(input));
    const backdrop = scene.background.solidColor;
    backdrop.set(0.25, 0.125, 0.0625, 1);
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
    const copied = vi.spyOn(copy, "onRender");
    expect(render()).toEqual(input);
    grading.temperature.value = -0.5;
    grading.tint.value = 0.25;
    grading.contrast.value = 1.5;
    grading.saturation.value = 0.7;
    const actual = render();
    replace.isActive = false;
    const gradedBackdrop = render();
    const uncovered = 1 - input[3];
    backdrop.set(
      input[0] + uncovered * backdrop.r,
      input[1] + uncovered * backdrop.g,
      input[2] + uncovered * backdrop.b,
      1
    );
    const gradedComposite = render();
    const expected = gradedComposite.slice(0, 3).map((v, i) => Math.max(0, v - uncovered * gradedBackdrop[i]));
    expectChannels(actual, [...expected, input[3]]);
    expect(copied).toHaveBeenCalledTimes(4);
  });

  it("preserves clear coverage and grades zero-alpha Bloom after its brightness threshold", () => {
    setOutput(camera);
    grading.contrast.value = 2;
    for (const alpha of [1, 0.5, 0]) {
      scene.background.solidColor.set(0.18, 0.18, 0.18, alpha);
      const gray = 0.18 * alpha;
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
    "keeps bright float32 highlights finite in mode %s",
    (mode) => {
      setOutput(camera);
      vi.spyOn(camera, "_getInternalColorTextureFormat").mockReturnValue(TextureFormat.R32G32B32A32_SFloat);
      scene.background.solidColor.set(1e10, 8e9, 6e9, 1);
      grading.contrast.value = 2;
      grading.temperature.value = 0.25;
      expect(render()[0]).toBeGreaterThan(65504);
      scene.background.solidColor.a = 0;
      expect(render()).toEqual([0, 0, 0, 0]);
      scene.background.solidColor.a = 1;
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
