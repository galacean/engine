import {
  BloomEffect,
  Camera,
  DepthTextureMode,
  DirectLight,
  Layer,
  MeshRenderer,
  PostProcess,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  SunLensFlareEffect,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const width = 192;
const height = 128;

describe("SunLensFlareEffect", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let camera: Camera;
  let postProcess: PostProcess;
  let flare: SunLensFlareEffect;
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

  function sample(camera: Camera, u: number, v: number): [number, number, number, number] {
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    texture.getPixelBuffer(Math.floor(u * width), Math.floor(v * height), 1, 1, 0, pixel);
    return [pixel[0], pixel[1], pixel[2], pixel[3]];
  }

  function sampleGlare(camera: Camera): number {
    const { sunU, sunV } = camera._renderPipeline._sunLensFlareScreenState;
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
    flare = postProcess.addEffect(SunLensFlareEffect);
    flare.temporalSmoothing.value = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it("projects the sun, draws 34 quads, and renders chromatic ghosts without a glare core", () => {
    flare.depthOcclusion.value = false;
    const draw = vi.spyOn(gl, "drawElementsInstanced");
    engine.update();
    const { sunU, sunV } = camera._renderPipeline._sunLensFlareScreenState;
    expect(sunU).toBeLessThan(0.5);
    expect(sunV).toBeLessThan(0.5);
    expect(sampleGlare(camera)).toBeGreaterThan(80);
    expect(draw).toHaveBeenCalledWith(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, 34);

    flare.glareIntensity.value = 0;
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
    expect(camera._renderPipeline._sunLensFlareScreenState.visible).toBe(false);
    expect(sample(camera, 0.5, 0.5)[0]).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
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

  it("smooths visibility per camera and releases its GPU history when a camera is destroyed", () => {
    const other = createCamera();
    const occluder = createOccluder();
    occluder.layer = Layer.Layer1;
    other.cullingMask &= ~Layer.Layer1;
    occluder.isActive = false;
    flare.temporalSmoothing.value = 0.08;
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

    const history = camera._renderPipeline._sunLensFlareHistory!;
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

  it("draws directly into HDR Bloom mip 0 and uses the standalone target when lens dirt is active", () => {
    camera.enableHDR = true;
    expect(camera._isInternalFormatHDR()).toBe(true);
    flare.depthOcclusion.value = false;
    const bloom = postProcess.addEffect(BloomEffect);
    bloom.maxIterations.value = 1;
    bloom.intensity.value = 0.7;
    bloom.tint.value.set(0.3, 0.6, 1, 1);

    const allocate = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");
    const hasStandaloneTarget = () => allocate.mock.calls.some(([w, h]) => w === width / 4 && h === height / 4);
    engine.update();
    expect(hasStandaloneTarget()).toBe(false);
    expect(sampleGlare(camera)).toBeGreaterThan(80);

    bloom.dirtTexture.value = engine._basicResources.whiteTexture2D;
    bloom.dirtIntensity.value = 1;
    allocate.mockClear();
    engine.update();
    expect(hasStandaloneTarget()).toBe(true);
    expect(sampleGlare(camera)).toBeGreaterThan(80);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
