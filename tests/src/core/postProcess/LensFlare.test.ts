import {
  BloomDownScaleMode,
  BloomEffect,
  Camera,
  Color,
  DepthTextureMode,
  DirectLight,
  Layer,
  LensFlareEffect,
  MeshRenderer,
  PostProcess,
  PostProcessUberPass,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const width = 192;
const height = 128;

describe("LensFlareEffect sun source", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let camera: Camera;
  let postProcess: PostProcess;
  let flare: LensFlareEffect;
  let sunDirection: Vector3;
  let gl: WebGL2RenderingContext;
  const pixel = new Uint8Array(4);

  function createCamera(samples = 1): Camera {
    const camera = scene.createRootEntity("Camera").addComponent(Camera);
    camera.fieldOfView = 60;
    camera.enablePostProcess = true;
    const texture = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
    camera.renderTarget = new RenderTarget(engine, width, height, texture, TextureFormat.Depth24Stencil8, samples);
    return camera;
  }

  function createOccluder() {
    const entity = scene.createRootEntity("Opaque occluder");
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, 0.5, 0.5, 0.1);
    const material = new UnlitMaterial(engine);
    material.baseColor.set(0, 0, 0, 1);
    renderer.setMaterial(material);
    entity.transform.setPosition(sunDirection.x * 5, sunDirection.y * 5, sunDirection.z * 5);
    entity.transform.lookAt(new Vector3());
    return entity;
  }

  function createRightEdgeOccluder(): void {
    // Place a screen-aligned plane over the last column of pixels.
    const leftTop = camera.viewportToWorldPoint(new Vector3((width - 1) / width, 0, 5), new Vector3());
    const rightBottom = camera.viewportToWorldPoint(new Vector3(1, 1, 5), new Vector3());
    const entity = scene.createRootEntity("Right edge occluder");
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createPlane(engine, rightBottom.x - leftTop.x, leftTop.y - rightBottom.y);
    const material = new UnlitMaterial(engine);
    material.baseColor.set(0, 0, 0, 1);
    renderer.setMaterial(material);
    entity.transform.setPosition((leftTop.x + rightBottom.x) / 2, (leftTop.y + rightBottom.y) / 2, leftTop.z);
    entity.transform.setRotation(90, 0, 0);
  }

  function setSunViewportPosition(u: number, v: number): void {
    const worldPoint = camera.viewportToWorldPoint(new Vector3(u, v, 1), new Vector3());
    flare.sunDirectionOverride.value.copyFrom(worldPoint.subtract(camera.entity.transform.worldPosition).scale(-1));
  }

  function sample(camera: Camera, u: number, v: number): [number, number, number, number] {
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    texture.getPixelBuffer(Math.floor(u * width), Math.floor(v * height), 1, 1, 0, pixel);
    return [pixel[0], pixel[1], pixel[2], pixel[3]];
  }

  function sampleGlare(camera: Camera): number {
    const { sunU, sunV } = camera._renderPipeline._sunLensFlare!.screen;
    return sample(camera, sunU, sunV)[0];
  }

  beforeEach(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    scene = engine.sceneManager.activeScene;
    gl = engine._hardwareRenderer.gl;
    scene.background.solidColor.set(0, 0, 0, 1);

    sunDirection = new Vector3(-0.31, 0.22, -1).normalize();
    const sun = scene.createRootEntity("Sun").addComponent(DirectLight);
    sun.entity.transform.lookAt(new Vector3(-sunDirection.x, -sunDirection.y, -sunDirection.z));
    scene.sun = sun;
    camera = createCamera();
    postProcess = scene.createRootEntity("Post-process").addComponent(PostProcess);
    postProcess.isGlobal = true;
    flare = postProcess.addEffect(LensFlareEffect);
    flare.sunIntensity.value = 0.85;
    flare.sunTemporalSmoothing.value = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it("projects the sun, draws 34 quads, and renders chromatic ghosts without a glare core", () => {
    flare.sunDepthOcclusion.value = false;
    const draw = vi.spyOn(gl, "drawElementsInstanced");
    engine.update();
    const { sunU, sunV } = camera._renderPipeline._sunLensFlare!.screen;
    expect(sunU).toBeLessThan(0.5);
    expect(sunV).toBeLessThan(0.5);
    expect(sampleGlare(camera)).toBeGreaterThan(80);
    expect(draw).toHaveBeenCalledWith(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, 34);

    flare.sunGlareIntensity.value = 0;
    engine.update();
    const pixels = new Uint8Array(width * height * 4);
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    texture.getPixelBuffer(pixels);
    let channelSpread = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const [r, g, b] = pixels.subarray(offset, offset + 3);
      channelSpread = Math.max(channelSpread, Math.max(r, g, b) - Math.min(r, g, b));
    }
    expect(channelSpread).toBeGreaterThan(20);

    // The override points away from the sun and takes precedence over the scene light.
    flare.sunDirectionOverride.value.copyFrom(sunDirection);
    engine.update();
    expect(camera._renderPipeline._sunLensFlare!.screen.visible).toBe(false);
    expect(sample(camera, 0.5, 0.5)[0]).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([
    { state: "disabled", deactivate: (sun: DirectLight) => (sun.enabled = false) },
    { state: "inactive", deactivate: (sun: DirectLight) => (sun.entity.isActive = false) },
    { state: "destroyed", deactivate: (sun: DirectLight) => sun.destroy() }
  ])("skips the $state explicit sun on frame updates", ({ deactivate }) => {
    const sun = scene.sun!;
    const alternative = scene.createRootEntity("Other light").addComponent(DirectLight);
    alternative.entity.transform.rotation.copyFrom(sun.entity.transform.rotation);

    engine.update();
    const screenState = camera._renderPipeline._sunLensFlare!.screen;
    const { sunU, sunV } = screenState;
    expect(sample(camera, sunU, sunV)[0]).toBeGreaterThan(80);

    deactivate(sun);
    engine.update();
    expect(screenState.visible).toBe(false);
    expect(sample(camera, sunU, sunV)[0]).toBe(0);

    scene.sun = null;
    engine.update();
    expect(sampleGlare(camera)).toBeGreaterThan(80);
  });

  it("resolves fresh sun state when rendering a camera directly", () => {
    const sun = scene.sun!;
    scene.postProcessManager._update(camera);
    camera.render();
    expect(sampleGlare(camera)).toBeGreaterThan(80);

    engine.update();
    const screenState = camera._renderPipeline._sunLensFlare!.screen;
    const { sunU, sunV } = screenState;
    sun.enabled = false;
    camera.render();
    expect(screenState.visible).toBe(false);
    expect(sample(camera, sunU, sunV)[0]).toBe(0);

    sun.enabled = true;
    camera.render();
    expect(sampleGlare(camera)).toBeGreaterThan(80);
  });

  it("keeps the direct color path when the only effect has no visible flare", () => {
    camera.isOrthographic = true;
    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    engine.update();
    expect(allocate).not.toHaveBeenCalled();

    camera.isOrthographic = false;
    engine.update();
    expect(sampleGlare(camera)).toBeGreaterThan(80);
  });

  it("captures depth only while the Uber pass is active", () => {
    camera.renderTarget = null;
    const blitDepth = vi.spyOn(engine._hardwareRenderer, "blitRenderTargetDepth");
    const uberPass = engine.postProcessPasses[0];
    uberPass.isActive = false;
    engine.update();
    expect(blitDepth).not.toHaveBeenCalled();

    uberPass.isActive = true;
    engine.update();
    expect(blitDepth).toHaveBeenCalledOnce();
  });

  it("samples a 64×64 forward depth region and reuses an existing depth prepass", () => {
    const rhi = engine._hardwareRenderer;
    const blitDepth = vi.spyOn(rhi, "blitRenderTargetDepth");
    const drawFeedback = vi.spyOn(gl, "drawArrays");
    const readBuffer = vi.spyOn(gl, "getBufferSubData");
    engine.update();
    const unoccluded = sampleGlare(camera);
    expect(unoccluded).toBeGreaterThan(80);
    expect(drawFeedback).toHaveBeenCalledWith(gl.POINTS, 0, 1);
    expect(blitDepth).toHaveBeenCalledTimes(1);
    const [, patch, x, y] = blitDepth.mock.calls[0];
    expect([patch.width, patch.height]).toEqual([64, 64]);
    expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);

    const occluder = createOccluder();
    engine.update();
    expect(sampleGlare(camera)).toBe(0);

    camera.depthTextureMode = DepthTextureMode.PrePass;
    blitDepth.mockClear();
    engine.update();
    expect(sampleGlare(camera)).toBe(0);
    expect(blitDepth).not.toHaveBeenCalled();
    occluder.isActive = false;
    engine.update();
    expect(sampleGlare(camera)).toBeGreaterThan(80);
    expect(readBuffer).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([
    { edge: "right edge", offsetX: 2, offsetY: 0, edgeV: 0.32 },
    { edge: "top-right corner", offsetX: 0.75, offsetY: 0.75, edgeV: 0 }
  ])("keeps the offscreen flare visible without copying depth at the $edge", ({ offsetX, offsetY, edgeV }) => {
    engine.update();
    const { occlusionRadius: radius } = camera._renderPipeline._sunLensFlare!;
    const sunU = 1 + (offsetX * radius) / camera.aspectRatio;
    const sunV = edgeV - offsetY * radius;
    setSunViewportPosition(sunU, sunV);
    createRightEdgeOccluder();
    vi.spyOn(engine.time, "elapsedTime", "get").mockReturnValue(0);

    const probeU = (width - 0.5) / width;
    const probeV = Math.max(edgeV, 0.5 / height);
    flare.sunDepthOcclusion.value = false;
    engine.update();
    const unoccluded = sample(camera, probeU, probeV);
    expect(unoccluded[0]).toBeGreaterThan(0);

    const blitDepth = vi.spyOn(engine._hardwareRenderer, "blitRenderTargetDepth");
    const drawFeedback = vi.spyOn(gl, "drawArrays");
    flare.sunDepthOcclusion.value = true;
    engine.update();
    const { screen } = camera._renderPipeline._sunLensFlare!;
    expect(screen.visible).toBe(true);
    expect(screen.sunU).toBeCloseTo(sunU, 5);
    expect(screen.sunV).toBeCloseTo(sunV, 5);
    expect.soft(sample(camera, probeU, probeV)).toEqual(unoccluded);

    camera.depthTextureMode = DepthTextureMode.PrePass;
    engine.update();
    expect.soft(sample(camera, probeU, probeV)).toEqual(unoccluded);
    expect.soft(blitDepth).not.toHaveBeenCalled();
    expect(drawFeedback).not.toHaveBeenCalledWith(gl.POINTS, 0, 1);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("normalizes a partially offscreen sun over its in-bounds depth taps", () => {
    engine.update();
    const radiusX = camera._renderPipeline._sunLensFlare!.occlusionRadius / camera.aspectRatio;
    // The left tap lands one column inside the occluder edge. The two left diagonals hit the last column.
    setSunViewportPosition(1 + radiusX / 8, 0.32);
    createRightEdgeOccluder();
    const visibility = new Float32Array(1);

    for (const depthMode of [DepthTextureMode.None, DepthTextureMode.PrePass]) {
      camera.depthTextureMode = depthMode;
      engine.update();
      const { history } = camera._renderPipeline._sunLensFlare!;
      history!.simulator.readBinding.buffer.getData(visibility);
      expect.soft(visibility[0], DepthTextureMode[depthMode]).toBeCloseTo(1 / 3);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("smooths visibility per camera and releases its GPU history when a camera is destroyed", () => {
    const other = createCamera();
    const occluder = createOccluder();
    occluder.layer = Layer.Layer1;
    other.cullingMask &= ~Layer.Layer1;
    occluder.isActive = false;
    flare.sunTemporalSmoothing.value = 0.08;
    engine.update();
    const firstVisible = sampleGlare(camera);
    expect(firstVisible).toBeGreaterThan(80);

    vi.spyOn(engine.time, "actualDeltaTime", "get").mockReturnValue(0.016);
    occluder.isActive = true;
    function render(camera: Camera) {
      scene.postProcessManager._update(camera);
      camera.render();
    }
    render(camera);
    const afterOneFrame = sampleGlare(camera);
    expect(afterOneFrame).toBeLessThan(firstVisible);
    expect(afterOneFrame).toBeGreaterThan(30);
    for (let frame = 0; frame < 30; frame++) {
      render(other);
      render(camera);
    }
    expect(sampleGlare(camera)).toBeLessThan(4);
    expect(sampleGlare(other)).toBeGreaterThan(80);

    const history = camera._renderPipeline._sunLensFlare!.history!;
    const destroy = vi.spyOn(history.simulator, "destroy");
    camera.destroy();
    expect(destroy).toHaveBeenCalledOnce();
    expect(history.primitives.size).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("resolves full-size opaque depth when rendering with 4× MSAA", () => {
    camera.entity.isActive = false;
    const msaaCamera = createCamera(4);
    expect(msaaCamera.renderTarget!.antiAliasing).toBe(4);
    const blitDepth = vi.spyOn(engine._hardwareRenderer, "blitRenderTargetDepth");
    engine.update();
    expect(sampleGlare(msaaCamera)).toBeGreaterThan(80);
    const [source, resolvedDepth, x, y] = blitDepth.mock.calls[0];
    expect(source.antiAliasing).toBe(4);
    expect([resolvedDepth.width, resolvedDepth.height, x, y]).toEqual([width, height, 0, 0]);
    expect(resolvedDepth.antiAliasing).toBe(1);

    createOccluder();
    engine.update();
    expect(sampleGlare(msaaCamera)).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps the HDR flare at quarter resolution across Bloom settings", () => {
    camera.enableHDR = true;
    expect(camera._isInternalFormatHDR()).toBe(true);
    flare.sunDepthOcclusion.value = false;
    vi.spyOn(engine.time, "elapsedTime", "get").mockReturnValue(0);

    const viewports: number[][] = [];
    const draw = gl.drawElementsInstanced.bind(gl);
    vi.spyOn(gl, "drawElementsInstanced").mockImplementation((mode, count, type, offset, instances) => {
      if (instances === 34) {
        viewports.push(Array.from(gl.getParameter(gl.VIEWPORT)));
      }
      draw(mode, count, type, offset, instances);
    });
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    const expected = new Uint8Array(width * height * 4);
    const actual = new Uint8Array(expected.length);

    engine.update();
    expect(sampleGlare(camera)).toBeGreaterThan(80);
    texture.getPixelBuffer(expected);

    // The black scene has zero bloom energy, so every channel in the final image should match.
    const bloom = postProcess.addEffect(BloomEffect);
    bloom.maxIterations.value = 1;
    bloom.intensity.value = 0.7;
    bloom.tint.value.set(0.3, 0.6, 1, 1);
    for (const downScale of [BloomDownScaleMode.Half, BloomDownScaleMode.Quarter]) {
      bloom.downScale.value = downScale;
      for (const highQuality of [false, true]) {
        bloom.highQualityFiltering.value = highQuality;
        engine.update();
        texture.getPixelBuffer(actual);
        const changedChannels = actual.reduce((count, value, index) => count + Number(value !== expected[index]), 0);
        expect.soft(changedChannels, `Bloom ${BloomDownScaleMode[downScale]}, HQ=${highQuality}`).toBe(0);
      }
    }
    bloom.dirtTexture.value = engine._basicResources.whiteTexture2D;
    bloom.dirtIntensity.value = 1;
    engine.update();
    texture.getPixelBuffer(actual);
    expect(actual.every((value, index) => value === expected[index])).toBe(true);

    expect(viewports.map(([, , w, h]) => [w, h])).toEqual(Array.from({ length: 6 }, () => [width / 4, height / 4]));
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps bright packed HDR Bloom texels finite and independent of the flare", ({ skip }) => {
    if (!engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)) {
      skip();
    }

    camera.enableHDR = true;
    camera.isAlphaOutputRequired = true;
    flare.sunDepthOcclusion.value = false;
    flare.sunIntensity.value = 4;
    flare.sunGlareIntensity.value = 4;
    flare.sunGhostIntensity.value = 0;

    // B10 has five fraction bits. Leave exactly one representable step of headroom below its largest finite value.
    const blueStep = 2 ** (15 - 5);
    const blueMax = (2 - 2 ** -5) * 2 ** 15;
    scene.background.solidColor.set(0, 0, blueMax - blueStep, 1);

    const bloom = postProcess.addEffect(BloomEffect);
    bloom.threshold.value = 0;
    bloom.maxIterations.value = 1;
    bloom.intensity.value = 0.06;
    bloom.tint.value.set(1, 1, 0.06, 1);

    const uberPass = engine.postProcessPasses[0] as PostProcessUberPass;
    flare.enabled = false;
    engine.update();
    const mip = uberPass["_mipRT"][0].getColorTexture(0) as Texture2D;
    expect(mip.format).toBe(TextureFormat.R11G11B10_UFloat);
    const expected = new Float32Array(mip.width * mip.height * 4);
    const actual = new Float32Array(expected.length);
    mip.getPixelBuffer(expected);
    expect(expected[2]).toBeCloseTo(blueMax - blueStep);

    flare.enabled = true;
    engine.update();
    mip.getPixelBuffer(actual);
    const peakBlue = actual.reduce((peak, value, index) => (index % 4 === 2 ? Math.max(peak, value) : peak), 0);
    expect(peakBlue).toBe(expected[2]);
    expect(actual.every(Number.isFinite)).toBe(true);
    expect(actual.every((value, index) => value === expected[index])).toBe(true);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});

describe("LensFlareEffect screen-space source", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let camera: Camera;
  let postProcess: PostProcess;
  let flare: LensFlareEffect;
  let gl: WebGL2RenderingContext;
  const pixel = new Uint8Array(4);

  function createPatch(u: number, v: number, color: Color, depth = 5, extent = 8) {
    const entity = scene.createRootEntity("Color patch");
    const center = camera.viewportToWorldPoint(new Vector3(u, v, depth), new Vector3());
    entity.transform.position.copyFrom(center);
    const bottomRight = camera.viewportToWorldPoint(
      new Vector3(u + extent / width, v + extent / height, depth),
      new Vector3()
    );
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, bottomRight.x - center.x, center.y - bottomRight.y, 0.05);
    const material = new UnlitMaterial(engine);
    material.baseColor = color;
    material.isTransparent = color.a < 1;
    renderer.setMaterial(material);
  }

  function sample(u: number, v: number) {
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    texture.getPixelBuffer(Math.floor(u * width), Math.floor(v * height), 1, 1, 0, pixel);
    return Array.from(pixel);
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
    const texture = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
    camera.renderTarget = new RenderTarget(engine, width, height, texture);
    postProcess = scene.createRootEntity("Post-process").addComponent(PostProcess);
    flare = postProcess.addEffect(LensFlareEffect);
    flare.screenSpaceGhostIntensity.value = 1;
    flare.screenSpaceStreakIntensity.value = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it("creates ghosts from multiple highlights after transparency, with no sun or depth capture", () => {
    createPatch(0.25, 0.25, new Color(4, 0, 0, 1));
    createPatch(0.75, 0.35, new Color(0, 0, 4, 1));
    const depth = vi.spyOn(engine._hardwareRenderer, "blitRenderTargetDepth");
    const feedback = vi.spyOn(gl, "beginTransformFeedback");

    engine.update();
    expect(sample(0.75, 0.75)).toEqual([0, 0, 0, 255]);
    flare.screenSpaceIntensity.value = 0.5;
    engine.update();
    const red = sample(0.75, 0.75);
    const blue = sample(0.25, 0.65);
    expect(red[0]).toBeGreaterThan(40);
    expect(blue[2]).toBeGreaterThan(40);
    expect(red[2]).toBe(0);
    expect(blue[0]).toBe(0);

    createPatch(0.25, 0.25, new Color(0, 0, 0, 0.95), 3, 16);
    engine.update();
    expect(sample(0.75, 0.75)).toEqual([0, 0, 0, 255]);
    expect(sample(0.25, 0.65)).toEqual(blue);
    expect(depth).not.toHaveBeenCalled();
    expect(feedback).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("forms a horizontal streak around a highlight with the ghosts disabled", () => {
    createPatch(0.25, 0.25, new Color(4, 0, 0, 1));
    flare.screenSpaceIntensity.value = 1;
    flare.screenSpaceGhostIntensity.value = 0;
    flare.screenSpaceStreakIntensity.value = 1;
    engine.update();
    expect(sample(0.25 + 10 / width, 0.25)[0]).toBeGreaterThan(15);
    expect(sample(0.25, 0.25 + 10 / height)[0]).toBe(0);
    expect(sample(0.75, 0.75)[0]).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps screen-space ghosts independent of Bloom threshold, resolution, and filtering", () => {
    createPatch(0.25, 0.25, new Color(3, 0.6, 0.2, 1));
    flare.screenSpaceIntensity.value = 0.3;
    engine.update();
    const baseline = sample(0.75, 0.75);
    expect(baseline[0]).toBeGreaterThan(15);

    const bloom = postProcess.addEffect(BloomEffect);
    bloom.intensity.value = 0.5;
    bloom.maxIterations.value = 1;
    bloom.dirtTexture.value = engine._basicResources.whiteTexture2D;
    bloom.dirtIntensity.value = 0.5;
    for (const downScale of [BloomDownScaleMode.Half, BloomDownScaleMode.Quarter]) {
      bloom.downScale.value = downScale;
      for (const highQuality of [false, true]) {
        bloom.highQualityFiltering.value = highQuality;
        bloom.threshold.value = highQuality ? 2 : 0;
        engine.update();
        expect(sample(0.75, 0.75)).toEqual(baseline);
      }
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("runs the sun and screen-space sources together on one LensFlareEffect", () => {
    camera.isOrthographic = false;
    const sun = camera.viewportToWorldPoint(new Vector3(0.34, 0.2, 1), new Vector3());
    flare.sunDirectionOverride.value.copyFrom(sun).scale(-1);
    flare.sunDepthOcclusion.value = false;
    flare.sunGhostIntensity.value = 0;
    flare.screenSpaceIntensity.value = 0.5;
    createPatch(0.2, 0.42, new Color(0, 0, 3, 1));

    vi.spyOn(engine.time, "elapsedTime", "get").mockReturnValue(0);
    engine.update();
    const ghost = sample(0.8, 0.58);
    expect(ghost[2]).toBeGreaterThan(15);

    flare.sunIntensity.value = 0.5;
    engine.update();
    expect(sample(0.34, 0.2)[0]).toBeGreaterThan(20);
    expect(sample(0.8, 0.58)[2]).toBeGreaterThanOrEqual(ghost[2]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([
    [TextureFormat.R11G11B10_UFloat, 5],
    [TextureFormat.R16G16B16A16_SFloat, 10]
  ])("keeps HDR compositing finite at the destination format limit %s", (format, bits) => {
    if (!engine._hardwareRenderer.supportsRenderTargetColorFormat(format)) {
      return;
    }
    const texture = new Texture2D(engine, width, height, format, false, false);
    camera.renderTarget = new RenderTarget(engine, width, height, texture);
    const blueMax = (2 - 2 ** -bits) * 2 ** 15;
    scene.background.solidColor.set(0, 0, blueMax - 2 ** (15 - bits), 1);
    flare.screenSpaceThreshold.value = 0;
    flare.screenSpaceIntensity.value = 4;
    flare.screenSpaceStreakIntensity.value = 1;

    engine.update();
    const result = new Float32Array(4);
    texture.getPixelBuffer(width / 2, height / 2, 1, 1, 0, result);
    expect(result[2]).toBe(blueMax);
    expect(result.every(Number.isFinite)).toBe(true);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
