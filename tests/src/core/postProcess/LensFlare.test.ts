import {
  Blitter,
  BloomDownScaleMode,
  BloomEffect,
  Camera,
  Color,
  Engine,
  LensFlareEffect,
  LensFlareResolution,
  MeshRenderer,
  PostProcess,
  PostProcessUberPass,
  PrimitiveMesh,
  RenderBufferLoadAction,
  RenderTarget,
  Scene,
  Texture2D,
  TextureFormat,
  TonemappingEffect,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const width = 192;
const height = 128;
const ghostScales = [1.42, 1, 0.72, -0.72];
const haloRadius = 0.34;

describe("LensFlareEffect", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let camera: Camera;
  let postProcess: PostProcess;
  let flare: LensFlareEffect;
  let gl: WebGL2RenderingContext;
  const pixel = new Uint8Array(4);

  function createPatch(u: number, v: number, color: Color, depth = 5, extentX = 8, extentY = extentX) {
    const entity = scene.createRootEntity("Color patch");
    const center = camera.viewportToWorldPoint(new Vector3(u, v, depth), new Vector3());
    entity.transform.position.copyFrom(center);
    const bottomRight = camera.viewportToWorldPoint(
      new Vector3(u + extentX / width, v + extentY / height, depth),
      new Vector3()
    );
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, bottomRight.x - center.x, center.y - bottomRight.y, 0.05);
    const material = new UnlitMaterial(engine);
    material.baseColor = color;
    material.isTransparent = color.a < 1;
    renderer.setMaterial(material);
    return material;
  }

  function sample(u: number, v: number, buffer: Uint8Array | Float32Array = pixel) {
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    texture.getPixelBuffer(Math.floor(u * texture.width), Math.floor(v * texture.height), 1, 1, 0, buffer);
    return Array.from(buffer);
  }

  function useTarget(w: number, h: number) {
    const texture = new Texture2D(engine, w, h, TextureFormat.R8G8B8A8_UNorm, false, false);
    camera.renderTarget = new RenderTarget(engine, w, h, texture);
  }

  beforeEach(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    scene = engine.sceneManager.activeScene;
    gl = engine._hardwareRenderer.gl;
    scene.background.solidColor.set(0, 0, 0, 1);
    camera = scene.createRootEntity("Camera").addComponent(Camera);
    camera.isOrthographic = true;
    camera.orthographicSize = height / 2;
    camera.enableHDR = true;
    camera.enablePostProcess = true;
    useTarget(width, height);
    postProcess = scene.createRootEntity("Post-process").addComponent(PostProcess);
    flare = postProcess.addEffect(LensFlareEffect);
    flare.chromaticAberration.value = 0;
    flare.haloIntensity.value = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it("composites intensities above the old limits and keeps extreme HDR gains finite", () => {
    const format = TextureFormat.R16G16B16A16_SFloat;
    if (!engine._hardwareRenderer.supportsRenderTargetColorFormat(format)) {
      return;
    }
    const texture = new Texture2D(engine, width, height, format, false, false);
    camera.renderTarget = new RenderTarget(engine, width, height, texture);
    camera.isAlphaOutputRequired = true;
    createPatch(0.25, 0.25, new Color(12, 0, 0, 1), 5, 12);

    const parameters = [flare.intensity, flare.ghostIntensity, flare.haloIntensity, flare.streakIntensity];
    const oldLimits = [4, 1, 1, 1];
    oldLimits.forEach((value, index) => (parameters[index].value = value));
    const pixel = new Float32Array(4);
    engine.update();
    const reference = sample(0.75, 0.75, pixel)[0];
    expect(reference).toBeGreaterThan(0);

    const scale = 2;
    const intensities = oldLimits.map((value) => value * scale);
    intensities.forEach((value, index) => (parameters[index].value = value));
    expect(parameters.map(({ value }) => value)).toEqual(intensities);
    engine.update();
    const brighter = sample(0.75, 0.75, pixel)[0];
    expect(brighter).toBeCloseTo(reference * scale * scale, 1);

    parameters.forEach((parameter) => (parameter.value = Number.MAX_VALUE));
    expect(parameters.every(({ value }) => value === Number.MAX_VALUE)).toBe(true);
    engine.update();
    const [red, green, blue, alpha] = sample(0.75, 0.75, pixel);
    expect(Number.isFinite(red)).toBe(true);
    expect(red).toBeGreaterThan(brighter);
    expect([green, blue, alpha]).toEqual([0, 0, 1]);
    expect(sample(0.5, 0.5, pixel)).toEqual([0, 0, 0, 1]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("creates ghosts from multiple composited highlights", () => {
    createPatch(0.25, 0.25, new Color(12, 0, 0, 1), 5, 12);
    createPatch(0.75, 0.35, new Color(0, 0, 12, 1), 5, 12);

    engine.update();
    const redWithoutFlare = sample(0.75, 0.75);
    const blueWithoutFlare = sample(0.25, 0.65);
    expect(redWithoutFlare).toEqual([0, 0, 0, 255]);
    flare.intensity.value = 0.5;
    engine.update();
    const red = sample(0.75, 0.75);
    const blue = sample(0.25, 0.65);
    expect(red[0]).toBeGreaterThan(redWithoutFlare[0]);
    expect(blue[2]).toBeGreaterThan(blueWithoutFlare[2]);
    expect(red[2]).toBe(0);
    expect(blue[0]).toBe(0);

    createPatch(0.25, 0.25, new Color(0, 0, 0, 0.95), 3, 16);
    engine.update();
    expect(sample(0.75, 0.75)).toEqual([0, 0, 0, 255]);
    expect(sample(0.25, 0.65)).toEqual(blue);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("restores lens flare after an infinite threshold", () => {
    createPatch(0.25, 0.25, new Color(4, 0, 0, 1));
    flare.intensity.value = 1;
    const threshold = flare.threshold.value;
    engine.update();
    const visible = sample(0.75, 0.75);
    expect(visible[0]).toBeGreaterThan(0);

    flare.threshold.value = Number.POSITIVE_INFINITY;
    engine.update();
    const blend = scene.postProcessManager.getBlendEffect(LensFlareEffect);
    expect(flare.threshold.max).toBe(Number.POSITIVE_INFINITY);
    expect(blend.threshold.value).toBe(Number.POSITIVE_INFINITY);
    expect(blend.isValid()).toBe(false);
    expect(sample(0.75, 0.75)[0]).toBe(0);

    flare.threshold.value = threshold;
    engine.update();
    expect(blend.threshold.value).toBe(threshold);
    expect(sample(0.75, 0.75)).toEqual(visible);
  });

  it("reuses the correct temporary targets when switching flare resolution between frames", () => {
    expect(flare.resolution.value).toBe(LensFlareResolution.Quarter);
    const sourceWidth = width + 3;
    const sourceHeight = height + 3;
    const halfWidth = Math.floor(sourceWidth / 2);
    const halfHeight = Math.floor(sourceHeight / 2);
    useTarget(sourceWidth, sourceHeight);
    flare.intensity.value = 1;
    flare.streakIntensity.value = 1;

    const pool = engine._renderTargetPool;
    const allocate = vi.spyOn(pool, "allocateRenderTarget");
    const free = vi.spyOn(pool, "freeRenderTarget");
    const pooledTargets = new Set<RenderTarget>();
    const modes = [
      { resolution: LensFlareResolution.Quarter, downScale: 4 },
      { resolution: LensFlareResolution.Half, downScale: 2 }
    ];
    for (const [frame, { resolution, downScale }] of [...modes, ...modes].entries()) {
      flare.resolution.value = resolution;
      allocate.mockClear();
      free.mockClear();
      engine.update();

      const targetWidth = Math.floor(sourceWidth / downScale);
      const targetHeight = Math.floor(sourceHeight / downScale);
      const targets = allocate.mock.results
        .map(({ value }) => value as RenderTarget)
        .filter(
          ({ width, height }) =>
            (width === targetWidth && height === targetHeight) || (width === halfWidth && height === halfHeight)
        );
      const targetSizes = Array.from({ length: 5 }, () => [targetWidth, targetHeight]);
      if (resolution === LensFlareResolution.Quarter) {
        targetSizes.unshift([halfWidth, halfHeight]);
      }
      expect(targets.map(({ width, height }) => [width, height]).sort()).toEqual(targetSizes.sort());

      for (const target of new Set(targets)) {
        expect(free.mock.calls.filter(([released]) => released === target)).toHaveLength(
          targets.filter((borrowed) => borrowed === target).length
        );
      }
      if (frame >= modes.length) {
        expect(targets.every((target) => pooledTargets.has(target))).toBe(true);
      } else {
        targets.forEach((target) => pooledTargets.add(target));
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  });

  it("stops downsampling odd-height ghost highlights at the height limit", () => {
    useTarget(width, 642);
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 1;

    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    engine.update();

    const heights = allocate.mock.results.map(({ value }) => (value as RenderTarget).height);
    expect(heights).toContain(321);
    expect(heights).toContain(160);
    expect(heights).not.toContain(80);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("reuses flare targets across cameras while keeping the Uber macro enabled", () => {
    postProcess.addEffect(TonemappingEffect);
    flare.intensity.value = 1;
    flare.streakIntensity.value = 1;

    const blit = vi.spyOn(Blitter, "_blitTexture");
    const free = vi.spyOn(engine._renderTargetPool, "freeRenderTarget");
    const releasedFlareTargets = () =>
      free.mock.calls
        .map(([target]) => target)
        .filter((target) => target && target.width <= width / 2 && target.height <= height / 2);

    engine.update();
    const [, , , , , uberMaterial] = blit.mock.calls.find(
      ([, , , , , material]) => material?.shader.name === PostProcessUberPass.UBER_SHADER_NAME
    )!;
    const { shaderData } = uberMaterial!;
    const [, , , , , flareMaterial] = blit.mock.calls.find(
      ([, , , , , material]) => material?.shader === Engine._builtinShaders.lensFlare
    )!;
    const enable = vi.spyOn(shaderData._macroCollection, "enable");
    const disable = vi.spyOn(shaderData._macroCollection, "disable");
    const macro = LensFlareEffect._enableMacro;
    expect(shaderData._macroCollection.isEnable(macro)).toBe(true);
    const flareMacros = flareMaterial!.shaderData._macroCollection;
    expect(flareMacros.isEnable(LensFlareEffect._streakMacro)).toBe(true);

    const targets = new Set(releasedFlareTargets());
    expect(targets.size).toBe(5);
    const secondCamera = scene.createRootEntity("Second Camera").addComponent(Camera);
    secondCamera.enableHDR = true;
    secondCamera.enablePostProcess = true;
    secondCamera.renderTarget = camera.renderTarget;
    free.mockClear();
    engine.update();
    expect(releasedFlareTargets()).toHaveLength(12);
    expect(new Set(releasedFlareTargets())).toEqual(targets);
    expect(enable).not.toHaveBeenCalledWith(macro);
    expect(disable).not.toHaveBeenCalledWith(macro);
    expect(shaderData.getTexture(LensFlareEffect._textureProp)).toBeNull();
    expect(flareMaterial!.shaderData.getTexture(LensFlareEffect._ghostTextureProp)).toBeNull();
    expect(flareMaterial!.shaderData.getTexture(LensFlareEffect._streakTextureProp)).toBeNull();

    secondCamera.enabled = false;
    flare.streakIntensity.value = 0;
    free.mockClear();
    engine.update();
    expect(releasedFlareTargets()).toHaveLength(5);
    expect(shaderData._macroCollection.isEnable(macro)).toBe(true);
    expect(flareMacros.isEnable(LensFlareEffect._streakMacro)).toBe(false);

    flare.intensity.value = 0;
    free.mockClear();
    engine.update();
    expect(releasedFlareTargets()).toHaveLength(0);
    expect(shaderData._macroCollection.isEnable(macro)).toBe(false);

    // A tall Quarter target exercises both ghost and streak downsampling.
    useTarget(width, height * 6);
    flare.intensity.value = 1;
    flare.streakIntensity.value = 1;
    flare.streakLength.value = flare.streakLength.max;
    blit.mockClear();
    engine.update();

    const flareBlits = blit.mock.calls.filter(
      ([, , , , , material]) => material?.shader === Engine._builtinShaders.lensFlare
    );
    expect(new Set(flareBlits.map((call) => call[6])).size).toBe(
      Engine._builtinShaders.lensFlare.subShaders[0].passes.length
    );
    expect(flareBlits.map((call) => call[8])).toEqual(flareBlits.map(() => RenderBufferLoadAction.DontCare));
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("allows pool GC when the only lens flare is skipped and renders again after enabling it", () => {
    createPatch(0.25, 0.25, new Color(4, 0, 0, 1));
    flare.intensity.value = 1;
    flare.streakIntensity.value = 1;

    const pool = engine._renderTargetPool;
    const allocate = vi.spyOn(pool, "allocateRenderTarget");
    const onRender = vi.spyOn(engine.postProcessPasses[0], "onRender");
    const switches = [
      (enabled: boolean) => (flare.intensity.value = enabled ? 1 : 0),
      (enabled: boolean) => (flare.enabled = enabled),
      (enabled: boolean) => (camera.enablePostProcess = enabled)
    ];

    for (const setEnabled of switches) {
      allocate.mockClear();
      engine.update();
      expect(sample(0.75, 0.75)[0]).toBeGreaterThan(0);
      const targets = allocate.mock.results
        .map(({ value }) => value as RenderTarget)
        .filter((target) => target.width <= width / 2 && target.height <= height / 2);
      expect(targets).toHaveLength(6);

      setEnabled(false);
      onRender.mockClear();
      engine.update();
      expect(onRender).not.toHaveBeenCalled();
      expect(sample(0.75, 0.75)[0]).toBe(0);
      pool.gc();
      expect(targets.every((target) => target.destroyed)).toBe(true);
      setEnabled(true);
    }

    engine.update();
    expect(sample(0.75, 0.75)[0]).toBeGreaterThan(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([LensFlareResolution.Half, LensFlareResolution.Quarter])(
    "applies the threshold after filtering a single-pixel highlight (%s)",
    (resolution) => {
      const texture = new Texture2D(engine, width, height, TextureFormat.R16G16B16A16_SFloat, false, false);
      camera.renderTarget = new RenderTarget(engine, width, height, texture);
      const hdrPixel = new Float32Array(4);
      const patchU = 0.25 + 0.5 / width;
      const patchV = 0.25 + 0.5 / height;
      createPatch(patchU, patchV, new Color(1, 0, 0, 1), 5, 1);
      flare.intensity.value = 4;
      flare.resolution.value = resolution;
      flare.threshold.value = 0.75;

      engine.update();
      expect(sample(1 - patchU, 1 - patchV, hdrPixel)[0]).toBe(0);

      flare.threshold.value = 0;
      engine.update();
      expect(sample(1 - patchU, 1 - patchV, hdrPixel)[0]).toBeGreaterThan(0);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it.each(["the default intensity", "zero length"])("skips streak blits and targets with %s", (configuration) => {
    flare.intensity.value = 1;
    if (configuration === "zero length") {
      flare.streakIntensity.value = 1;
      flare.streakLength.value = 0;
    }
    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    const blit = vi.spyOn(Blitter, "_blitTexture");

    engine.update();
    const flareTargets = allocate.mock.results
      .map(({ value }) => value as RenderTarget)
      .filter((target) => target.width <= width / 2 && target.height <= height / 2);
    expect(flareTargets).toHaveLength(5);
    expect(
      blit.mock.calls.some(([, , , , , material, passIndex]) =>
        material?.shader.subShaders[0].passes[passIndex ?? 0].name?.startsWith("Streak ")
      )
    ).toBe(false);
    flare.ghostIntensity.value = 0;
    expect(flare.isValid()).toBe(false);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([LensFlareResolution.Half, LensFlareResolution.Quarter])(
    "composites pure streaks at flare resolution and returns narrow targets in an odd tall viewport (%s)",
    (resolution) => {
      const sourceWidth = width * 4 + 1;
      const sourceHeight = 960;
      useTarget(sourceWidth, sourceHeight);
      flare.resolution.value = resolution;
      flare.intensity.value = 1;
      flare.ghostIntensity.value = 0;
      flare.streakIntensity.value = 1;
      flare.streakLength.value = flare.streakLength.max;

      const downScale = resolution === LensFlareResolution.Half ? 2 : 4;
      const pool = engine._renderTargetPool;
      const free = vi.spyOn(pool, "freeRenderTarget");
      const targets: RenderTarget[] = [];
      const flarePassNames: string[] = [];
      const blitTexture = Blitter._blitTexture;
      let stepInTexels = 0;
      vi.spyOn(Blitter, "_blitTexture").mockImplementation((...args) => {
        const [, input, target, , , material, passIndex] = args;
        const passName = material?.shader.subShaders[0].passes[passIndex ?? 0].name;
        if (material?.shader === Engine._builtinShaders.lensFlare) {
          flarePassNames.push(passName!);
        }
        if (passName?.startsWith("Streak ")) {
          targets.push(target!);
        }
        if (passName === "Streak Blur") {
          stepInTexels = material!.shaderData.getFloat(LensFlareEffect._streakStepProp) * input.width;
        }
        if (material?.shader.name === PostProcessUberPass.UBER_SHADER_NAME) {
          const output = material.shaderData.getTexture(LensFlareEffect._textureProp);
          expect(output?.width).toBe(Math.floor(sourceWidth / downScale));
          expect(output?.height).toBe(Math.floor(sourceHeight / downScale));
        }
        blitTexture(...args);
      });

      engine.update();
      expect(targets.length).toBeGreaterThan(2);
      expect(stepInTexels).toBeGreaterThan(0);
      expect(stepInTexels).toBeLessThanOrEqual(1.1);
      expect(flarePassNames).toContain("Lens Flare");
      expect(flarePassNames).not.toContain("Ghost Blur");
      expect(flarePassNames.filter((name) => name === "Soft Lens Flare")).toHaveLength(
        resolution === LensFlareResolution.Quarter ? 2 : 1
      );
      for (const target of targets) {
        expect(free.mock.calls.filter(([released]) => released === target)).toHaveLength(1);
      }

      flare.streakLength.value = 0;
      engine.update();
      pool.gc();
      expect(targets.every((target) => target.destroyed)).toBe(true);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it("keeps the normalized streak width at different render resolutions", () => {
    createPatch(0.25, 0.25, new Color(4, 0, 0, 1), 5, 6);
    flare.intensity.value = 1;
    flare.ghostIntensity.value = 0;
    flare.streakIntensity.value = 1;
    const radius = 0.16;
    flare.streakLength.value = radius / 0.25;
    for (const scale of [1, 3]) {
      useTarget(width * scale, height * scale);
      engine.update();
      const du = (radius * height) / width;
      expect(sample(0.25 + du * 0.5, 0.25)[0]).toBeGreaterThan(4);
      expect(sample(0.25 + du * 1.6, 0.25)[0]).toBe(0);
      expect(sample(0.25, 0.25 + radius * 0.5)[0]).toBe(0);
      expect(sample(0.75, 0.75)[0]).toBe(0);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps pure streaks vertically aligned across a horizontal downsample step", () => {
    const u = 0.25;
    const v = 32.5 / height;
    createPatch(u, v, new Color(12, 0, 0, 1), 5, 6, 1);
    flare.resolution.value = LensFlareResolution.Half;
    flare.threshold.value = 0;
    flare.intensity.value = 4;
    flare.ghostIntensity.value = 0;
    flare.streakIntensity.value = 1;

    const streakU = u + 12 / width;
    for (const length of [0.64, 0.72]) {
      flare.streakLength.value = length;
      engine.update();
      const center = sample(streakU, v)[0];
      const softenedEdge = sample(streakU, v + 3 / height)[0];
      expect(softenedEdge).toBeGreaterThan(0);
      expect(softenedEdge).toBeLessThan(center);
      expect(sample(streakU, v + 5 / height)[0]).toBe(0);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps streaks continuous when ghost and halo intensities reach zero", () => {
    const u = 0.25;
    const v = 32.5 / height;
    createPatch(u, v, new Color(12, 0, 0, 1), 5, 6, 1);
    flare.resolution.value = LensFlareResolution.Half;
    flare.threshold.value = 0;
    flare.intensity.value = 4;
    flare.streakIntensity.value = 1;
    flare.streakLength.value = 0.64;

    const streakU = u + 12 / width;
    const rows = [-3, -2, -1, 0, 1, 2, 3];
    flare.ghostIntensity.value = 0.0001;
    flare.haloIntensity.value = 0.0001;
    engine.update();
    const mixed = rows.map((row) => sample(streakU, v + row / height)[0]);
    expect(mixed[3]).toBeGreaterThan(0);

    flare.ghostIntensity.value = 0;
    flare.haloIntensity.value = 0;
    engine.update();
    const pure = rows.map((row) => sample(streakU, v + row / height)[0]);
    expect(Math.max(...pure.map((value, index) => Math.abs(value - mixed[index])))).toBeLessThanOrEqual(1);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([
    { variant: "halo", haloIntensity: 1, streakIntensity: 0, v: 0.5 + haloRadius },
    { variant: "pure streak", haloIntensity: 0, streakIntensity: 1, v: 0.5 },
    { variant: "mixed streak", haloIntensity: 1, streakIntensity: 1, v: 0.5 }
  ])("compresses the HDR $variant once and preserves its color", ({ haloIntensity, streakIntensity, v }) => {
    const format = TextureFormat.R16G16B16A16_SFloat;
    if (!engine._hardwareRenderer.supportsRenderTargetColorFormat(format)) {
      return;
    }
    const texture = new Texture2D(engine, width, height, format, false, false);
    camera.renderTarget = new RenderTarget(engine, width, height, texture);
    camera.isAlphaOutputRequired = true;

    const peak = 64;
    scene.background.solidColor.set(peak, peak / 2, peak / 4, 1);
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 1;
    flare.threshold.value = 0;
    flare.ghostIntensity.value = 0;
    flare.haloIntensity.value = haloIntensity;
    flare.streakIntensity.value = streakIntensity;
    engine.update();

    const [r, g, b, alpha] = sample(0.5, v, new Float32Array(4));
    const knee = 0.45;
    const redContribution = r - peak;
    expect(redContribution).toBeCloseTo(knee * Math.log1p(peak / knee), 0);
    expect((g - peak / 2) / redContribution).toBeCloseTo(0.5, 1);
    expect((b - peak / 4) / redContribution).toBeCloseTo(0.25, 1);
    expect(alpha).toBe(1);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps the streak profile from brightening away from a small highlight", () => {
    const scale = 4;
    const downScale = 4;
    const texel = downScale / (width * scale);
    const center = 0.5 + 0.5 * texel;
    useTarget(width * scale, height * scale);
    createPatch(center, 0.5, new Color(4, 0, 0, 1), 5, downScale / scale);
    flare.intensity.value = 4;
    flare.ghostIntensity.value = 0;
    flare.streakIntensity.value = 1;
    flare.streakLength.value = 0.68;
    engine.update();

    const radius = (flare.streakLength.value * 0.25 * height) / width;
    let previous = sample(center + 2 * texel, 0.5)[0];
    expect(previous).toBeGreaterThan(0);
    for (let distance = 3 * texel; distance <= radius; distance += texel) {
      const value = sample(center + distance, 0.5)[0];
      expect(value).toBeLessThanOrEqual(previous + 1);
      previous = value;
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps the streak from brightening away from a right-edge HDR highlight", () => {
    const scale = 4;
    const texel = 1 / width;
    const sourceU = 1 - 2.5 * texel;
    useTarget(width * scale, height * scale);
    createPatch(sourceU, 0.5, new Color(500, 0, 0, 1), 5, 3, 8);
    flare.threshold.value = 0;
    flare.intensity.value = 0.25;
    flare.ghostIntensity.value = 0;
    flare.streakIntensity.value = 1;
    flare.streakLength.value = 0.68;
    engine.update();

    const radius = (flare.streakLength.value * 0.25 * height) / width;
    const first = sample(sourceU - 2 * texel, 0.5)[0];
    let previous = first;
    expect(first).toBeGreaterThan(0);
    for (let distance = 3 * texel; distance <= radius; distance += texel) {
      const value = sample(sourceU - distance, 0.5)[0];
      expect(value).toBeLessThanOrEqual(Math.min(first, previous) + 1);
      previous = value;
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("does not amplify streaks from highlights touching either horizontal edge", () => {
    const scale = 4;
    const downScale = 4;
    const texel = downScale / (width * scale);
    const center = 0.5 + 0.5 * texel;
    const left = 0.5 * texel;
    const right = 1 - 0.5 * texel;
    useTarget(width * scale, height * scale);
    for (const u of [left, center, right]) {
      createPatch(u, 0.5, new Color(4, 0, 0, 1), 5, downScale / scale);
    }
    flare.threshold.value = 0;
    flare.intensity.value = 4;
    flare.ghostIntensity.value = 0;
    flare.streakIntensity.value = 1;
    flare.streakLength.value = 0.68;
    engine.update();

    const radius = (flare.streakLength.value * 0.25 * height) / width;
    const distance = Math.round((0.5 * radius) / texel) * texel;
    const middleRight = sample(center + distance, 0.5)[0];
    const middleLeft = sample(center - distance, 0.5)[0];
    expect(middleRight).toBeGreaterThan(0);
    expect(middleLeft).toBeGreaterThan(0);
    expect(sample(left + distance, 0.5)[0]).toBeLessThanOrEqual(middleRight);
    expect(sample(right - distance, 0.5)[0]).toBeLessThanOrEqual(middleLeft);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps screen-space ghosts independent of Bloom threshold, resolution, and filtering", () => {
    createPatch(0.25, 0.25, new Color(8, 0.6, 0.2, 1), 5, 12);
    flare.intensity.value = 0.3;
    engine.update();
    const baseline = sample(0.75, 0.75);
    expect(baseline[0]).toBeGreaterThan(0);

    const bloom = postProcess.addEffect(BloomEffect);
    bloom.intensity.value = 0.5;
    bloom.maxIterations.value = 1;
    const blit = vi.spyOn(Blitter, "_blitTexture");
    const findPass = (passName: string) =>
      blit.mock.calls.find(
        ([, , , , , material, passIndex]) => material?.shader.subShaders[0].passes[passIndex ?? 0].name === passName
      )!;

    for (const downScale of [BloomDownScaleMode.Half, BloomDownScaleMode.Quarter]) {
      bloom.downScale.value = downScale;
      for (const highQuality of [false, true]) {
        bloom.highQualityFiltering.value = highQuality;
        bloom.threshold.value = highQuality ? 2 : 0;
        blit.mockClear();
        engine.update();
        const [, source, halfTarget] = findPass("Karis Downsample");
        const halfTexture = halfTarget!.getColorTexture(0);
        const quarterBlit = blit.mock.calls.find(([, input]) => input === halfTexture)!;
        expect(quarterBlit[5]?.shader).toBe(Engine._builtinShaders.lensFlare);
        expect(findPass("Bloom Prefilter")[1]).toBe(source);
        expect(sample(0.75, 0.75)).toEqual(baseline);
      }
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("lights the bloom dirt with lens flare and returns the flare targets to the pool", () => {
    createPatch(0.25, 0.25, new Color(8, 0, 0, 1), 5, 12);
    const bloom = postProcess.addEffect(BloomEffect);
    bloom.intensity.value = 0.5;
    bloom.maxIterations.value = 1;
    const dirtTexture = new Texture2D(engine, 2, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    dirtTexture.setPixelBuffer(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]));
    bloom.dirtTexture.value = dirtTexture;

    const dirtGain = () => {
      bloom.dirtIntensity.value = 0;
      engine.update();
      const clean = sample(0.75, 0.75)[0];
      bloom.dirtIntensity.value = 1;
      engine.update();
      return sample(0.75, 0.75)[0] - clean;
    };

    const bloomGain = dirtGain();
    const pool = engine._renderTargetPool;
    const allocate = vi.spyOn(pool, "allocateRenderTarget");
    flare.intensity.value = 0.5;
    expect(dirtGain()).toBeGreaterThan(bloomGain + 2);

    const targets = allocate.mock.results
      .map(({ value }) => value as RenderTarget)
      .filter((target) => target.width <= width / 2 && target.height <= height / 2);
    expect(targets.length).toBeGreaterThan(0);
    pool.gc();
    expect(targets.every((target) => target.destroyed)).toBe(true);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps the center dark for an edge highlight while still rendering its off-center ghost", () => {
    useTarget(width * 3 + 3, height * 3 + 3);
    const v = 0.08;
    createPatch(0.5, v, new Color(12, 0, 0, 1), 5, 12);
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 1;
    engine.update();

    expect(sample(0.5, 0.5)[0]).toBe(0);
    expect(sample(0.5, 0.7)[0]).toBe(0);
    expect(sample(0.5, 1 - v)[0]).toBeGreaterThan(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("projects four ghosts with the expected relative brightness and tint", () => {
    const u = 0.2;
    const v = 0.21;
    createPatch(u, v, new Color(8, 8, 8, 1), 5, 12);
    flare.intensity.value = 0.8;
    flare.resolution.value = LensFlareResolution.Half;
    engine.update();

    const [inner, mirror, outer, forward] = ghostScales.map((scale) =>
      sample(0.5 + (0.5 - u) / scale, 0.5 + (0.5 - v) / scale)
    );
    expect(mirror[0]).toBeGreaterThan(outer[0]);
    expect(outer[0]).toBeGreaterThan(inner[0]);
    expect(inner[0]).toBeGreaterThan(0);
    expect(inner[2]).toBeGreaterThan(inner[0]);
    expect(mirror[0]).toBeGreaterThan(mirror[2]);
    expect(outer[0]).toBeGreaterThan(outer[2]);
    expect(forward[2]).toBeGreaterThan(forward[0]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("feathers ghost samples across the projected viewport edge", () => {
    useTarget(width * 2, height * 2);
    createPatch(0.03, 0.5, new Color(4, 0, 0, 1), 5, 12);
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 1;
    engine.update();
    const innerGhostU = (u: number) => 0.5 + (0.5 - u) / ghostScales[0];
    const inner = sample(innerGhostU(0.045), 0.5)[0];
    const feather = sample(innerGhostU(0.015), 0.5)[0];
    expect(inner).toBeGreaterThan(feather);
    expect(feather).toBeGreaterThan(0);
    expect(sample(innerGhostU(-0.035), 0.5)[0]).toBe(0);
  });

  it("feathers a warm HDR ghost without boosting its green channel when red samples outside the viewport", () => {
    useTarget(width * 4, height * 4);
    createPatch(1, 0.5, new Color(500, 150, 30, 1), 5, width / 6, height / 4);
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 4;
    engine.update();

    const edgeU = 0.98;
    const innerU = 0.94;
    const project = (u: number) => 0.5 + (0.5 - u) / ghostScales[0];
    const edge = sample(project(edgeU), 0.5);
    const inner = sample(project(innerU), 0.5);
    const feather = (u: number) => 4 * u * (1 - u);
    expect(inner[0]).toBeGreaterThan(edge[0]);
    expect(edge[0] / inner[0]).toBeCloseTo(feather(edgeU) / feather(innerU), 1);
    expect(edge[1]).toBeGreaterThan(0);

    flare.chromaticAberration.value = 1;
    engine.update();
    const dispersed = sample(project(edgeU), 0.5);
    expect(dispersed[0]).toBeLessThan(edge[0]);
    expect(dispersed[1]).toBe(edge[1]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("separates red and blue edges of a neutral ghost", () => {
    useTarget(width * 2, height * 2);
    createPatch(0.25, 0.25, new Color(4, 4, 4, 1));
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 1.5;
    engine.update();
    const left = 0.75 - 5 / width;
    const right = 0.75 + 5 / width;
    const leftWithoutDispersion = sample(left, left);
    const rightWithoutDispersion = sample(right, right);

    flare.chromaticAberration.value = 1;
    engine.update();
    const redEdge = sample(left, left);
    const blueEdge = sample(right, right);
    expect(redEdge[0] - redEdge[2]).toBeGreaterThan(leftWithoutDispersion[0] - leftWithoutDispersion[2] + 8);
    expect(blueEdge[2] - blueEdge[0]).toBeGreaterThan(rightWithoutDispersion[2] - rightWithoutDispersion[0] + 8);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("renders an aspect-correct halo around a centered highlight", () => {
    camera.aspectRatio = 1;
    createPatch(0.5, 0.5, new Color(4, 0, 0, 1), 5, 12);
    flare.intensity.value = 1;
    flare.ghostIntensity.value = 0;
    flare.haloIntensity.value = 1;
    engine.update();
    expect(sample(0.5 + (haloRadius * height) / width, 0.5)[0]).toBeGreaterThan(20);
    expect(sample(0.5, 0.5 + haloRadius)[0]).toBeGreaterThan(20);
    expect(sample(0.5, 0.5 + haloRadius * 0.5)[0]).toBe(0);
  });

  it("renders a circular halo using the shorter side of a portrait viewport", () => {
    const portraitWidth = 96;
    const portraitHeight = 192;
    useTarget(portraitWidth, portraitHeight);
    createPatch(0.5, 0.5, new Color(4, 0, 0, 1), 5, 12);
    flare.intensity.value = 1;
    flare.ghostIntensity.value = 0;
    flare.haloIntensity.value = 1;
    engine.update();

    const verticalRadius = (haloRadius * portraitWidth) / portraitHeight;
    for (const direction of [-1, 1]) {
      expect(sample(0.5 + direction * haloRadius, 0.5)[0]).toBeGreaterThan(20);
      expect(sample(0.5, 0.5 + direction * verticalRadius)[0]).toBeGreaterThan(20);
    }
    expect(sample(0.5, 0.5 + verticalRadius * 0.5)[0]).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([LensFlareResolution.Half, LensFlareResolution.Quarter])(
    "separates the halo color channels radially (%s)",
    (resolution) => {
      createPatch(0.5, 0.5, new Color(4, 4, 4, 1), 5, 4);
      flare.intensity.value = 1;
      flare.resolution.value = resolution;
      flare.ghostIntensity.value = 0;
      flare.haloIntensity.value = 1;
      flare.chromaticAberration.value = 1;
      engine.update();

      const dispersion = flare.chromaticAberration.value * 0.05;
      const innerRadius = haloRadius - dispersion;
      const outerRadius = haloRadius + dispersion;
      for (const [x, y] of [
        [1 / camera.aspectRatio, 0],
        [0, 1]
      ]) {
        const inner = sample(0.5 + innerRadius * x, 0.5 + innerRadius * y);
        const middle = sample(0.5 + haloRadius * x, 0.5 + haloRadius * y);
        const outer = sample(0.5 + outerRadius * x, 0.5 + outerRadius * y);
        expect(inner[0]).toBeGreaterThan(inner[2]);
        expect(middle[1]).toBeGreaterThan(Math.max(middle[0], middle[2]));
        expect(outer[2]).toBeGreaterThan(outer[0]);
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it("filters out an HDR horizon at the default threshold while keeping bright ghosts", () => {
    const horizon = createPatch(0.5, 0.24, new Color(1.5, 0.85, 0.4, 1), 5, width, 12);
    createPatch(0.22, 0.11, new Color(12, 10, 8, 1), 5, 12);
    flare.intensity.value = 2;
    expect(flare.threshold.value).toBe(2);
    expect(flare.ghostIntensity.value).toBe(0.6);

    engine.update();
    expect(sample(0.5, 0.76)[0]).toBe(0);
    expect(sample(0.78, 0.89)[0]).toBeGreaterThan(0);

    horizon.baseColor.r = 1.75;
    engine.update();
    expect(sample(0.5, 0.76)[0]).toBeGreaterThan(0);

    horizon.baseColor.r = 1.5;
    flare.threshold.value = 1.3;
    engine.update();
    expect(sample(0.5, 0.76)[0]).toBeGreaterThan(0);
  });

  it("creates ghosts in LDR with a threshold below one", () => {
    camera.enableHDR = false;
    createPatch(0.25, 0.25, new Color(0.95, 0.6, 0.3, 1), 5, 12);
    flare.intensity.value = 1;

    engine.update();
    expect(sample(0.75, 0.75)[0]).toBe(0);

    flare.threshold.value = 0.65;
    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    engine.update();
    expect(sample(0.75, 0.75)[0]).toBeGreaterThan(0);
    const targets = allocate.mock.results
      .map(({ value }) => value as RenderTarget)
      .filter((target) => target.width <= width / 2 && target.height <= height / 2);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.every((target) => target.getColorTexture(0)?.isSRGBColorSpace === true)).toBe(true);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("limits the effect of isolated HDR spikes", () => {
    const patchU = 0.25 + 0.5 / width;
    const patchV = 0.25 + 0.5 / height;
    const material = createPatch(patchU, patchV, new Color(32, 0, 0, 1), 5, 1);
    flare.resolution.value = LensFlareResolution.Half;
    flare.intensity.value = 4;
    flare.threshold.value = 0;
    engine.update();
    const modest = sample(1 - patchU, 1 - patchV)[0];
    material.baseColor.r = 4096;
    engine.update();
    const firefly = sample(1 - patchU, 1 - patchV)[0];
    expect(modest).toBeGreaterThan(0);
    // A bright tap is normalized against its three dark neighbors before synthesis.
    expect(firefly).toBeLessThan(255 / 9);
    expect(firefly).toBeLessThanOrEqual(modest * 2);

    flare.threshold.value = 1;
    const patch = scene.findEntityByName("Color patch")!;
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) {
        const u = patchU + x / width;
        const v = patchV + y / height;
        camera.viewportToWorldPoint(new Vector3(u, v, 5), patch.transform.position);
        engine.update();
        expect(sample(1 - u, 1 - v)[0]).toBe(0);
      }
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("suppresses a moving single-pixel HDR spike in an odd-sized viewport", () => {
    const targetWidth = width + 1;
    const targetHeight = height + 1;
    useTarget(targetWidth, targetHeight);
    const startX = 70;
    const v = 50.5 / targetHeight;
    createPatch((startX + 0.5) / targetWidth, v, new Color(4096, 0, 0, 1), 5, 1);
    const patch = scene.findEntityByName("Color patch")!;
    flare.resolution.value = LensFlareResolution.Quarter;
    flare.intensity.value = 1;
    flare.threshold.value = 1;

    const ghosts = [startX, startX + 1].map((x) => {
      const u = (x + 0.5) / targetWidth;
      camera.viewportToWorldPoint(new Vector3(u, v, 5), patch.transform.position);
      engine.update();
      expect(sample(u, v)[0]).toBe(255);
      return sample(1 - u, 1 - v)[0];
    });
    expect(ghosts).toEqual([0, 0]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([LensFlareResolution.Half, LensFlareResolution.Quarter])(
    "keeps a narrow highlight on the center column through odd-size downsampling (%s)",
    (resolution) => {
      const targetWidth = width + 3;
      useTarget(targetWidth, height);
      createPatch(0.5, 0.25, new Color(4, 0, 0, 1), 5, width / targetWidth, 12);
      flare.resolution.value = resolution;
      flare.intensity.value = 4;
      flare.threshold.value = 0;
      engine.update();

      expect(sample(0.5, 0.25)[0]).toBeGreaterThan(0);
      expect(sample(0.5, 0.75)[0]).toBeGreaterThan(0);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it.each([
    { format: TextureFormat.R11G11B10_UFloat, bits: 5, allowPackedHDR: true },
    { format: TextureFormat.R16G16B16A16_SFloat, bits: 10, allowPackedHDR: true },
    { format: TextureFormat.R16G16B16A16_SFloat, bits: 10, allowPackedHDR: false }
  ])("keeps HDR output finite ($format, packed allowed: $allowPackedHDR)", ({ format, bits, allowPackedHDR }) => {
    const rhi = engine._hardwareRenderer;
    if (!rhi.supportsRenderTargetColorFormat(format)) {
      return;
    }
    const packedFormat = TextureFormat.R11G11B10_UFloat;
    if (!allowPackedHDR) {
      const supportsFormat = rhi.supportsRenderTargetColorFormat.bind(rhi);
      vi.spyOn(rhi, "supportsRenderTargetColorFormat").mockImplementation(
        (candidate) => candidate !== packedFormat && supportsFormat(candidate)
      );
    }
    const flareFormat = rhi.supportsRenderTargetColorFormat(packedFormat) ? packedFormat : format;
    const texture = new Texture2D(engine, width, height, format, false, false);
    camera.renderTarget = new RenderTarget(engine, width, height, texture);
    camera.isAlphaOutputRequired = format === TextureFormat.R16G16B16A16_SFloat;
    const sharedLimit = (2 - 2 ** -5) * 2 ** 15;
    const blueMax = (2 - 2 ** -bits) * 2 ** 15;
    const blue = blueMax - 2 ** (15 - bits);
    const alpha = camera.isAlphaOutputRequired ? 0.5 : 1;
    // The render pipeline premultiplies the clear color before writing it to the target.
    scene.background.solidColor.set(0, 0, blue / alpha, alpha);
    flare.threshold.value = 0;
    flare.intensity.value = 4;
    flare.streakIntensity.value = 1;
    flare.streakLength.value = flare.streakLength.max;

    const pool = engine._renderTargetPool;
    const allocate = vi.spyOn(pool, "allocateRenderTarget");
    const result = new Float32Array(4);
    for (const resolution of [LensFlareResolution.Half, LensFlareResolution.Quarter]) {
      flare.resolution.value = resolution;
      allocate.mockClear();
      engine.update();
      const flareTargets = allocate.mock.results
        .map(({ value }) => value as RenderTarget)
        .filter((target) => target.width <= width / 2 && target.height <= height / 2);
      expect(flareTargets).toHaveLength(6);
      for (const target of flareTargets) {
        expect(target.getColorTexture(0)!.format).toBe(flareFormat);
      }
      texture.getPixelBuffer(width / 2, height / 2, 1, 1, 0, result);
      // The compressed flare contributes less than half a B10 step at this brightness.
      expect(result[2]).toBe(Math.min(blue, sharedLimit));
      expect(result[3]).toBe(alpha);
      expect(result.every(Number.isFinite)).toBe(true);
    }

    for (const threshold of [sharedLimit / 0.75, Number.MAX_VALUE, Number.POSITIVE_INFINITY]) {
      flare.threshold.value = threshold;
      expect(flare.threshold.value).toBe(threshold);
      engine.update();
      texture.getPixelBuffer(width / 2, height / 2, 1, 1, 0, result);
      expect(result[2]).toBe(blue);
      expect(result[3]).toBe(alpha);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
