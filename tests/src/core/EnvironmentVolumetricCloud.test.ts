import {
  BackgroundMode,
  BlinnPhongMaterial,
  Camera,
  CameraClearFlags,
  CameraEnvironmentFlags,
  DirectLight,
  EnvironmentQuality,
  Layer,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  RenderTarget,
  Shader,
  SkyProceduralMaterial,
  SunMode,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  VolumetricCloud,
  WebGLEngine,
  WebGLGraphicDevice
} from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function createTestEngine(width = 64, height = 64): Promise<WebGLEngine> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
}

function createHDRTarget(engine: WebGLEngine, size = 64): { texture: Texture2D; target: RenderTarget } {
  const texture = new Texture2D(engine, size, size, TextureFormat.R32G32B32A32_SFloat, false, false);
  const target = new RenderTarget(engine, size, size, texture, TextureFormat.Depth24, 1);
  return { texture, target };
}

function readHDRPixel(texture: Texture2D, x: number, y: number): [number, number, number, number] {
  const buf = new Float32Array(4);
  texture.getPixelBuffer(x, y, 1, 1, 0, buf);
  return [buf[0], buf[1], buf[2], buf[3]];
}

describe("Environment Volumetric Clouds & Cloud Shadows (B2)", () => {
  let engine: WebGLEngine;
  let gl: WebGL2RenderingContext;

  beforeEach(async () => {
    engine = await createTestEngine(64, 64);
    gl = (engine._hardwareRenderer as WebGLGraphicDevice).gl as WebGL2RenderingContext;
  });

  afterEach(() => {
    engine.destroy();
  });

  it("incurs zero GPU resource allocation when absent and releases all memory cleanly on disable", () => {
    const scene = engine.sceneManager.activeScene!;
    const camEntity = scene.createRootEntity("cam");
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    const { target } = createHDRTarget(engine);
    camera.renderTarget = target;

    engine.update();
    const baseMem = engine.renderingStatistics._textureMemory;
    expect(camera._renderPipeline["_volumetricCloudPass"]).toBeNull();

    // Add VolumetricCloud component -> lazily allocates shared noise + ping-pong cache
    const cloudEntity = scene.createRootEntity("clouds");
    const cloud = cloudEntity.addComponent(VolumetricCloud);
    engine.update();
    const activeMem = engine.renderingStatistics._textureMemory;
    expect(activeMem).toBeGreaterThan(baseMem);
    expect(camera._renderPipeline["_volumetricCloudPass"]!.cacheTexture).not.toBeNull();

    // Disable component -> immediately frees cache + ref-counted shared noise with 0-byte leak
    cloud.enabled = false;
    engine.update();
    expect(camera._renderPipeline["_volumetricCloudPass"]!.cacheTexture).toBeNull();
    expect(engine.renderingStatistics._textureMemory).toBe(baseMem);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("renders volumetric clouds independently of SkyProceduralMaterial, obeys depth occlusion, and scales with coverage", () => {
    const scene = engine.sceneManager.activeScene!;
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0, 0, 0, 1);

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-55, 20, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(2.0, 2.0, 2.0, 1.0);

    const cloudEntity = scene.createRootEntity("clouds");
    const cloud = cloudEntity.addComponent(VolumetricCloud);
    cloud.coverage = 0.0;
    cloud.density = 1.5;

    // Look upward into the sky hemisphere
    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 5, 0);
    camEntity.transform.setRotation(35, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.clearFlags = CameraClearFlags.All;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    // 1. Coverage = 0 -> black SolidColor background remains untouched
    engine.update();
    const [zR, zG, zB] = readHDRPixel(texture, 32, 32);
    expect(zR + zG + zB).toBeLessThan(0.01);

    // 2. High coverage -> bright sunlit clouds appear directly over SolidColor background!
    cloud.coverage = 0.92;
    engine.update();
    const [cR, cG, cB] = readHDRPixel(texture, 32, 32);
    expect(cR + cG + cB).toBeGreaterThan(0.4);

    // 3. Place an opaque black blocker in front of the camera -> clouds must stay BEHIND geometry (depth <= 1.0)
    const blocker = scene.createRootEntity("blocker");
    blocker.transform.setPosition(0, 12, -10);
    blocker.transform.lookAt(camEntity.transform.worldPosition);
    const bMat = new UnlitMaterial(engine);
    bMat.baseColor.set(0, 0, 0, 1);
    const br = blocker.addComponent(MeshRenderer);
    br.mesh = PrimitiveMesh.createCuboid(engine, 25, 25, 1);
    br.setMaterial(bMat);
    engine.update();
    const [occR, occG, occB] = readHDRPixel(texture, 32, 32);
    expect(occR + occG + occB).toBeLessThan(0.01);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("consumes B1 atmospheric Transmittance and SkyView LUTs for sunset reddening", () => {
    const scene = engine.sceneManager.activeScene!;
    const skyMat = new SkyProceduralMaterial(engine);
    skyMat.sunMode = SunMode.None;
    scene.background.mode = BackgroundMode.Sky;
    scene.background.sky.material = skyMat;
    scene.background.sky.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-60, 0, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(2.0, 2.0, 2.0, 1.0);

    const cloudEntity = scene.createRootEntity("clouds");
    const cloud = cloudEntity.addComponent(VolumetricCloud);
    cloud.coverage = 0.95;
    cloud.density = 1.6;

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 10, 0);
    camEntity.transform.setRotation(30, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    // Noon clouds over SkyProcedural must visibly differ from clear SkyProcedural (proves depth composite passes over Sky!)
    cloud.enabled = false;
    engine.update();
    const [clearR, clearG, clearB] = readHDRPixel(texture, 32, 32);

    cloud.enabled = true;
    engine.update();
    const [noonR, noonG, noonB] = readHDRPixel(texture, 32, 32);
    expect(Math.abs(noonR - clearR) + Math.abs(noonG - clearG) + Math.abs(noonB - clearB)).toBeGreaterThan(0.15);
    const noonRB = noonR / Math.max(noonB, 1e-4);

    // Sunset (3 deg elevation): atmospheric transmittance turns clouds warm golden-red (higher R/B!)
    sunEntity.transform.setRotation(-3, 0, 0);
    engine.update();
    const [sunR, , sunB] = readHDRPixel(texture, 32, 32);
    const sunsetRB = sunR / Math.max(sunB, 1e-4);
    expect(sunsetRB).toBeGreaterThan(noonRB * 1.35);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("casts dynamic volumetric cloud shadows onto PBR and BlinnPhong ground surfaces", () => {
    const scene = engine.sceneManager.activeScene!;
    scene.ambientLight.diffuseIntensity = 0;
    scene.ambientLight.specularIntensity = 0;

    // High sun casting straight down through overcast deck onto ground
    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-80, 0, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(2.0, 2.0, 2.0, 1.0);

    const ground = scene.createRootEntity("ground");
    const pbrMat = new PBRMaterial(engine);
    pbrMat.baseColor.set(1, 1, 1, 1);
    pbrMat.metallic = 0;
    pbrMat.roughness = 1;
    const gr = ground.addComponent(MeshRenderer);
    gr.mesh = PrimitiveMesh.createPlane(engine, 20, 20);
    gr.setMaterial(pbrMat);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 8, 0);
    camEntity.transform.setRotation(-90, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.clearFlags = CameraClearFlags.All;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    const cloudEntity = scene.createRootEntity("clouds");
    const cloud = cloudEntity.addComponent(VolumetricCloud);
    cloud.coverage = 1.0;
    cloud.density = 3.0;
    cloud.shadowStrength = 0.85;
    cloud.castShadows = false;

    // Unshadowed ground baseline
    engine.update();
    const [litR] = readHDRPixel(texture, 32, 32);
    expect(litR).toBeGreaterThan(0.5);

    // Enable cloud shadows -> PBR ground darkens significantly!
    cloud.castShadows = true;
    engine.update();
    const [shadR] = readHDRPixel(texture, 32, 32);
    expect(shadR).toBeLessThan(litR * 0.65);

    // BlinnPhong also receives cloud shadows
    const bpMat = new BlinnPhongMaterial(engine);
    bpMat.baseColor.set(1, 1, 1, 1);
    gr.setMaterial(bpMat);
    cloud.castShadows = false;
    engine.update();
    const [bpLitR] = readHDRPixel(texture, 32, 32);
    cloud.castShadows = true;
    engine.update();
    const [bpShadR] = readHDRPixel(texture, 32, 32);
    expect(bpShadR).toBeLessThan(bpLitR * 0.65);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("honors CameraEnvironmentFlags.Clouds, cullingMask, EnvironmentQuality memory scaling, shader isolation, and HeadlessEngine", async () => {
    const scene = engine.sceneManager.activeScene!;
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0, 0, 0, 1);

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-55, 0, 0);
    sunEntity.addComponent(DirectLight);

    const cloudEntity = scene.createRootEntity("clouds");
    cloudEntity.layer = Layer.Layer1;
    const cloud = cloudEntity.addComponent(VolumetricCloud);
    cloud.coverage = 0.95;
    cloud.density = 1.8;

    const camAEntity = scene.createRootEntity("camA");
    camAEntity.transform.setRotation(35, 0, 0);
    const camA = camAEntity.addComponent(Camera);
    camA.enableHDR = true;
    camA.cullingMask = Layer.Layer1;
    const targetA = createHDRTarget(engine);
    camA.renderTarget = targetA.target;

    const camBEntity = scene.createRootEntity("camB");
    camBEntity.transform.setRotation(35, 0, 0);
    const camB = camBEntity.addComponent(Camera);
    camB.enableHDR = true;
    camB.cullingMask = Layer.Layer0; // excludes Layer1 clouds!
    const targetB = createHDRTarget(engine);
    camB.renderTarget = targetB.target;

    const camCEntity = scene.createRootEntity("camC");
    camCEntity.transform.setRotation(35, 0, 0);
    const camC = camCEntity.addComponent(Camera);
    camC.enableHDR = true;
    camC.cullingMask = Layer.Everything;
    camC.environmentFlags = CameraEnvironmentFlags.All & ~CameraEnvironmentFlags.Clouds;
    const targetC = createHDRTarget(engine);
    camC.renderTarget = targetC.target;

    engine.update();
    const [aR, aG, aB] = readHDRPixel(targetA.texture, 32, 32);
    const [bR, bG, bB] = readHDRPixel(targetB.texture, 32, 32);
    const [cR, cG, cB] = readHDRPixel(targetC.texture, 32, 32);
    expect(aR + aG + aB).toBeGreaterThan(0.25);
    expect(bR + bG + bB).toBeLessThan(0.01);
    expect(cR + cG + cB).toBeLessThan(0.01);

    // EnvironmentQuality scaling (Low < Medium < High VRAM)
    camB.enabled = false;
    camC.enabled = false;
    cloud.quality = EnvironmentQuality.Low;
    engine.update();
    const lowMem = engine.renderingStatistics._textureMemory;

    cloud.quality = EnvironmentQuality.Medium;
    engine.update();
    const medMem = engine.renderingStatistics._textureMemory;
    expect(medMem).toBeGreaterThan(lowMem);

    cloud.quality = EnvironmentQuality.High;
    engine.update();
    const highMem = engine.renderingStatistics._textureMemory;
    expect(highMem).toBeGreaterThan(medMem);

    // Built-in shader isolation from namesake user shader
    const fakeCloud = Shader.create(`Shader "Environment/VolumetricCloud" {
      SubShader "Custom" { Pass "0" {
        void vert() { gl_Position = vec4(0.0); }
        void frag() { gl_FragColor = vec4(1.0); }
        VertexShader = vert; FragmentShader = frag;
      }}
    }`);
    try {
      expect(camA._renderPipeline["_volumetricCloudPass"]!["_material"]!.shader).not.toBe(fakeCloud);
    } finally {
      fakeCloud.destroy(true);
    }

    // HeadlessEngine compatibility
    const headless = await HeadlessEngine.create({ width: 32, height: 32 });
    const hScene = headless.sceneManager.activeScene!;
    hScene.createRootEntity("clouds").addComponent(VolumetricCloud);
    hScene.createRootEntity("cam").addComponent(Camera);
    expect(() => headless.update()).not.toThrow();
    headless.destroy();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
