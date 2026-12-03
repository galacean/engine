import {
  BloomEffect,
  Camera,
  ExposureEffect,
  ExposureMode,
  MeshRenderer,
  PostProcess,
  PostProcessUberPass,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  SphereColliderShape,
  StaticCollider,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPhysics } from "../../utils/physics";

describe("Exposure", () => {
  const middleGray = 0.18;
  let engine: WebGLEngine | undefined;

  afterEach(() => {
    engine?.destroy();
    engine = undefined;
    vi.restoreAllMocks();
  });

  function addCamera(scene: Scene, width: number, height: number, format = TextureFormat.R32G32B32A32_SFloat): Camera {
    const camera = scene.createRootEntity("camera").addComponent(Camera);
    camera.entity.transform.setPosition(0, 0, 10);
    camera.isOrthographic = true;
    camera.orthographicSize = height / 2;
    camera.enablePostProcess = true;
    camera.enableHDR = true;
    camera.isAlphaOutputRequired = true;
    const texture = new Texture2D(scene.engine, width, height, format, false, false);
    camera.renderTarget = new RenderTarget(scene.engine, width, height, texture);
    return camera;
  }

  async function setup(width = 65, height = 37, withPhysics = false) {
    engine = await WebGLEngine.create({
      canvas: new OffscreenCanvas(width, height),
      physics: withPhysics ? createPhysics() : undefined
    });
    const scene = engine.sceneManager.scenes[0];
    const camera = addCamera(scene, width, height);
    const volume = scene.createRootEntity("global volume").addComponent(PostProcess);
    const exposure = volume.addEffect(ExposureEffect);
    return { scene, camera, volume, exposure };
  }

  function setLuminance(scene: Scene, luminance: number): void {
    scene.background.solidColor.set(luminance, luminance, luminance, 1);
  }

  function addPatch(scene: Scene, width: number, height: number, luminance: number): MeshRenderer {
    const renderer = scene.createRootEntity("bright patch").addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(scene.engine, width, height, 1);
    const material = new UnlitMaterial(scene.engine);
    material.baseColor.set(luminance, luminance, luminance, 1);
    renderer.setMaterial(material);
    return renderer;
  }

  function readRed(camera: Camera, x = camera.renderTarget!.width >> 1): number {
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    const pixel = new Float32Array(4);
    texture.getPixelBuffer(x, texture.height >> 1, 1, 1, pixel);
    return pixel[0];
  }

  function renderRed(camera: Camera, x?: number): number {
    camera.render();
    return readRed(camera, x);
  }

  it("has a neutral fixed default and follows mode and enabled state", () => {
    const exposure = new ExposureEffect();
    expect(exposure.mode.value).toBe(ExposureMode.Fixed);
    expect(exposure.compensation.value).toBe(0);
    expect(exposure.minEV.value).toBe(-4);
    expect(exposure.maxEV.value).toBe(8);
    expect(exposure.speedUp.value).toBe(3);
    expect(exposure.speedDown.value).toBe(1);
    expect(exposure.isValid()).toBe(false);
    exposure.compensation.value = 1;
    expect(exposure.isValid()).toBe(true);
    exposure.compensation.value = 0;
    exposure.mode.value = ExposureMode.Automatic;
    expect(exposure.isValid()).toBe(true);
    exposure.enabled = false;
    expect(exposure.isValid()).toBe(false);
  });

  it("doubles and halves the linear HDR output in fixed mode", async () => {
    const { scene, camera, exposure } = await setup();
    setLuminance(scene, middleGray * 4);
    const baseline = renderRed(camera);
    expect(baseline).toBeCloseTo(middleGray * 4, 3);

    exposure.compensation.value = 1;
    expect(renderRed(camera)).toBeCloseTo(baseline * 2, 3);
    exposure.compensation.value = -1;
    expect(renderRed(camera)).toBeCloseTo(baseline / 2, 3);
  });

  it("converges to middle gray on the first render and after re-enabling exposure", async () => {
    const { scene, camera, exposure } = await setup();
    exposure.mode.value = ExposureMode.Automatic;

    for (const luminance of [middleGray, middleGray * 4, middleGray / 4]) {
      setLuminance(scene, luminance);
      expect(renderRed(camera)).toBeCloseTo(middleGray, 3);
      exposure.enabled = false;
      expect(renderRed(camera)).toBeCloseTo(luminance, 3);
      exposure.enabled = true;
    }
  });

  it("meters a bright and dark field in log space", async () => {
    const size = 64;
    const { scene, camera, exposure } = await setup(size, size);
    const dark = middleGray / 2;
    const bright = middleGray * 4;
    setLuminance(scene, dark);
    addPatch(scene, size / 2, size, bright).entity.transform.setPosition(-size / 4, 0, 0);
    exposure.mode.value = ExposureMode.Automatic;

    // The symmetric halves have equal metering weight.
    const exposureScale = middleGray / Math.sqrt(dark * bright);
    camera.render();
    expect(readRed(camera, size / 4)).toBeCloseTo(bright * exposureScale, 3);
    expect(readRed(camera, (size * 3) / 4)).toBeCloseTo(dark * exposureScale, 3);
  });

  it("clamps bright and dark metering with reversed EV bounds", async () => {
    const { scene, camera, exposure } = await setup();
    exposure.mode.value = ExposureMode.Automatic;
    exposure.minEV.value = 1;
    exposure.maxEV.value = -1;

    setLuminance(scene, middleGray * 4);
    expect(renderRed(camera)).toBeCloseTo(middleGray * 2, 3);
    exposure.enabled = false;
    camera.render();
    exposure.enabled = true;
    setLuminance(scene, middleGray / 4);
    expect(renderRed(camera)).toBeCloseTo(middleGray / 2, 3);
  });

  it("adapts at different rates with elapsed time and skips extra steps within a frame", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { scene, camera, exposure } = await setup();
    exposure.mode.value = ExposureMode.Automatic;
    exposure.speedUp.value = 4;
    exposure.speedDown.value = 0.5;
    setLuminance(scene, middleGray);
    expect(renderRed(camera)).toBeCloseTo(middleGray, 3);

    let adaptedEV = 0;
    for (const [targetEV, speed] of [
      [2, exposure.speedUp.value],
      [-2, exposure.speedDown.value]
    ]) {
      const luminance = middleGray * Math.pow(2, targetEV);
      setLuminance(scene, luminance);
      expect(renderRed(camera)).toBeCloseTo(luminance * Math.pow(2, -adaptedEV), 3);

      for (const dt of [0.1, 0.2]) {
        now += dt * 1000;
        scene.engine.update();
        adaptedEV = targetEV + (adaptedEV - targetEV) * Math.exp(-speed * dt);
        const output = readRed(camera);
        expect(output).toBeCloseTo(luminance * Math.pow(2, -adaptedEV), 3);
        expect(renderRed(camera)).toBeCloseTo(output, 3);
        expect(renderRed(camera)).toBeCloseTo(output, 3);
      }
    }
  });

  it("keeps bright and dark cameras independent when rendered alternately", async () => {
    const { scene, camera, exposure } = await setup();
    const darkScene = new Scene(scene.engine);
    scene.engine.sceneManager.addScene(darkScene);
    const darkCamera = addCamera(darkScene, 37, 65);
    const darkVolume = darkScene.createRootEntity("volume").addComponent(PostProcess);
    darkVolume.addEffect(ExposureEffect).mode.value = ExposureMode.Automatic;
    exposure.mode.value = ExposureMode.Automatic;
    setLuminance(scene, middleGray * 4);
    setLuminance(darkScene, middleGray / 4);

    for (const activeCamera of [camera, darkCamera, camera, darkCamera]) {
      expect(renderRed(activeCamera)).toBeCloseTo(middleGray, 3);
    }
  });

  it("applies exposure before Bloom thresholding", async () => {
    const { scene, camera, volume, exposure } = await setup();
    setLuminance(scene, 0);
    const patch = addPatch(scene, 8, 8, 0.4);
    const bloom = volume.addEffect(BloomEffect);
    bloom.threshold.value = 1;
    bloom.intensity.value = 1;
    const haloX = (camera.renderTarget!.width >> 1) + 6;

    expect(renderRed(camera, haloX)).toBeCloseTo(0, 3);
    exposure.compensation.value = 2;
    expect(renderRed(camera, haloX)).toBeGreaterThan(0.01);
    bloom.enabled = false;
    expect(renderRed(camera, haloX)).toBeCloseTo(0, 3);

    bloom.enabled = true;
    patch.enabled = false;
    setLuminance(scene, middleGray * 4);
    exposure.mode.value = ExposureMode.Automatic;
    exposure.compensation.value = 0;
    expect(renderRed(camera)).toBeCloseTo(middleGray, 3);
  });

  it("blends compensation and EV bounds across global and local volumes", async () => {
    const { scene, camera, exposure } = await setup(65, 37, true);
    setLuminance(scene, middleGray);
    exposure.mode.value = ExposureMode.Automatic;
    exposure.compensation.value = -1;
    exposure.minEV.value = -4;
    exposure.maxEV.value = 2;

    const entity = scene.createRootEntity("local volume");
    const sphere = new SphereColliderShape();
    sphere.radius = 2;
    entity.addComponent(StaticCollider).addShape(sphere);
    const volume = entity.addComponent(PostProcess);
    volume.isGlobal = false;
    volume.priority = 1;
    volume.blendDistance = 4;
    const local = volume.addEffect(ExposureEffect);
    local.mode.value = ExposureMode.Automatic;
    local.compensation.value = 3;
    local.minEV.value = -2;
    local.maxEV.value = 6;

    for (const [position, compensation, minEV, maxEV] of [
      [2, 3, -2, 6],
      [4, 1, -3, 4],
      [6, -1, -4, 2]
    ]) {
      camera.entity.transform.setPosition(position, 0, 0);
      expect(renderRed(camera)).toBeCloseTo(middleGray * Math.pow(2, compensation), 3);
      const blend = scene.postProcessManager.getBlendEffect(ExposureEffect);
      expect([blend.compensation.value, blend.minEV.value, blend.maxEV.value]).toEqual([compensation, minEV, maxEV]);
    }
  });

  it.each(["disable exposure", "switch to fixed", "disable camera post-processing", "destroy camera"])(
    "returns exposure targets to GC when the user chooses to %s",
    async (transition) => {
      const { scene, camera, volume, exposure } = await setup();
      const pool = scene.engine._renderTargetPool;
      const allocate = vi.spyOn(pool, "allocateRenderTarget");
      const bloom = volume.addEffect(BloomEffect);
      bloom.intensity.value = 1;
      bloom.maxIterations.value = 1;
      exposure.mode.value = ExposureMode.Automatic;
      camera.render();

      const { width, height } = camera.renderTarget!;
      const exposureTargets = allocate.mock.results
        .map(({ value }) => value as RenderTarget)
        .filter((target) => target.width <= Math.ceil(width / 4) && target.height <= Math.ceil(height / 4));
      pool.gc();
      const historyTargets = exposureTargets.filter((target) => !target.destroyed);
      expect(historyTargets).toHaveLength(2);
      expect(historyTargets.every((target) => target.width === 1 && target.height === 1)).toBe(true);
      const historyTextures = historyTargets.map((target) => target.getColorTexture(0)!);
      const uberPass = scene.engine.postProcessPasses[0] as PostProcessUberPass;
      expect(uberPass["_uberMaterial"].shaderData.getTexture("material_ExposureTexture")).toBeNull();
      expect(uberPass["_bloomMaterial"].shaderData.getTexture("material_ExposureTexture")).toBeNull();
      expect(uberPass["_exposureMaterial"].shaderData.getTexture("material_ExposureHistoryTexture")).toBeNull();

      switch (transition) {
        case "disable exposure":
          exposure.enabled = false;
          camera.render();
          break;
        case "switch to fixed":
          exposure.mode.value = ExposureMode.Fixed;
          exposure.compensation.value = 1;
          camera.render();
          break;
        case "disable camera post-processing":
          camera.enablePostProcess = false;
          camera.render();
          break;
        case "destroy camera":
          camera.destroy();
          break;
      }

      pool.gc();
      expect(historyTargets.every((target) => target.destroyed)).toBe(true);
      expect(historyTextures.every((texture) => texture.destroyed)).toBe(true);
    }
  );

  it("uses fixed compensation when WebGL2 lacks floating-point color targets", async () => {
    const canvas = new OffscreenCanvas(4, 4);
    const gl = canvas.getContext("webgl2")!;
    const getExtension = gl.getExtension.bind(gl);
    vi.spyOn(gl, "getExtension").mockImplementation((name) => {
      if (name === "EXT_color_buffer_float" || name === "EXT_color_buffer_half_float") {
        return null;
      }
      return getExtension(name);
    });
    engine = await WebGLEngine.create({ canvas });
    const scene = engine.sceneManager.scenes[0];
    const camera = addCamera(scene, 4, 4, TextureFormat.R8G8B8A8_UNorm);
    setLuminance(scene, 0.25);
    const exposure = scene.createRootEntity().addComponent(PostProcess).addEffect(ExposureEffect);
    exposure.mode.value = ExposureMode.Automatic;
    exposure.compensation.value = 1;

    camera.render();
    const texture = camera.renderTarget!.getColorTexture(0) as Texture2D;
    const pixel = new Uint8Array(4);
    texture.getPixelBuffer(2, 2, 1, 1, pixel);
    expect(pixel[0] / 255).toBeCloseTo(0.5, 2);
  });
});
