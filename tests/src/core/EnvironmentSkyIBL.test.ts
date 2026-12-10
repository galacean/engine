import {
  AmbientLight,
  AmbientLightSource,
  BlinnPhongMaterial,
  Camera,
  CameraClearFlags,
  DiffuseMode,
  DirectLight,
  EnvironmentQuality,
  Logger,
  Material,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  RenderTarget,
  Shader,
  Texture2D,
  TextureCube,
  TextureFormat,
  VolumetricCloud,
  WebGLEngine,
  WebGLGraphicDevice
} from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

describe("Environment Realtime Sky & Cloud IBL (B3)", () => {
  let engine: WebGLEngine;
  let gl: WebGL2RenderingContext;

  beforeEach(async () => {
    engine = await createTestEngine(64, 64);
    gl = (engine._hardwareRenderer as WebGLGraphicDevice).gl as WebGL2RenderingContext;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it("warns once without mutating user switches when no sky/cloud source is active, captures B1 sky diffuse & specular IBL, and restores custom ambient with zero leak", () => {
    const scene = engine.sceneManager.activeScene!;
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-75, 0, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(1.2, 1.2, 1.2, 1);
    sun.cullingMask = 0; // Measure pure ambient IBL without direct lighting

    const upPlane = scene.createRootEntity("upPlane");
    const matteMat = new PBRMaterial(engine);
    matteMat.baseColor.set(1, 1, 1, 1);
    matteMat.metallic = 0;
    matteMat.roughness = 1;
    const upRenderer = upPlane.addComponent(MeshRenderer);
    upRenderer.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    upRenderer.setMaterial(matteMat);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 5, 0);
    camEntity.transform.setRotation(-90, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.isAlphaOutputRequired = true;
    camera.clearFlags = CameraClearFlags.All;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    scene.ambientLight.diffuseMode = DiffuseMode.SolidColor;
    scene.ambientLight.diffuseSolidColor.set(0, 0, 0, 1);
    scene.ambientLight.diffuseIntensity = 1.0;
    scene.ambientLight.specularIntensity = 1.0;

    engine.update();
    const baseMem = engine.renderingStatistics._textureMemory;

    // 1. Missing sky/cloud source warns once & never silently mutates atmosphere.enabled
    scene.ambientLight.source = AmbientLightSource.Sky;
    engine.update();
    engine.update();
    expect(scene.environment.atmosphere.enabled).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(scene.environment._getSkyDiffuseSHTexture()).toBeNull();
    expect(engine.renderingStatistics._textureMemory).toBe(baseMem);

    // 2. Enable B1 atmosphere -> instant frame-1 warmup illuminates matte plane with Rayleigh sky blue
    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;
    engine.update();

    expect(scene.environment._getSkyDiffuseSHTexture()).toBeInstanceOf(Texture2D);
    expect(scene.environment._getSkyDiffuseSHTexture()?.width).toBe(9);
    expect(scene.environment._getSkySpecularTexture()).toBeInstanceOf(TextureCube);
    const [dR, dG, dB] = readHDRPixel(texture, 32, 32);
    expect(dB).toBeGreaterThan(dG);
    expect(dG).toBeGreaterThan(dR);
    expect(dB).toBeGreaterThan(0.04);
    // Photometric sun-to-sky calibration: sky diffuse ambient must never overpower direct sunlight and wash out shadows
    expect(dR + dG + dB).toBeLessThan(1.5);

    // 3. Linear diffuseIntensity response & directional SH (+Y sky brighter than -Y ground)
    scene.ambientLight.specularIntensity = 0;
    engine.update();
    const [, , pure1B] = readHDRPixel(texture, 32, 32);
    scene.ambientLight.diffuseIntensity = 2.0;
    engine.update();
    const [, , pure2B] = readHDRPixel(texture, 32, 32);
    expect(pure2B).toBeCloseTo(pure1B * 2.0, 2);
    scene.ambientLight.diffuseIntensity = 1.0;

    upPlane.transform.setRotation(180, 0, 0);
    camEntity.transform.setPosition(0, -5, 0);
    camEntity.transform.setRotation(90, 0, 0);
    engine.update();
    const [downDiffR, , downDiffB] = readHDRPixel(texture, 32, 32);
    expect(downDiffR).toBeGreaterThanOrEqual(0);
    expect(pure1B).toBeGreaterThan(downDiffB * 1.4);
    upPlane.transform.setRotation(0, 0, 0);
    camEntity.transform.setPosition(0, 5, 0);
    camEntity.transform.setRotation(-90, 0, 0);

    // 4. BlinnPhong also receives realtime diffuse Sky IBL
    const bpMat = new BlinnPhongMaterial(engine);
    bpMat.baseColor.set(1, 1, 1, 1);
    upRenderer.setMaterial(bpMat);
    engine.update();
    const [bpR, , bpB] = readHDRPixel(texture, 32, 32);
    expect(bpB).toBeGreaterThan(bpR);
    expect(bpB).toBeGreaterThan(0.05);
    scene.ambientLight.specularIntensity = 1.0;

    // 5. Upward mirror reflects blue sky (+Y), downward mirror reflects dimmer neutral ground (-Y)
    const mirrorMat = new PBRMaterial(engine);
    mirrorMat.baseColor.set(1, 1, 1, 1);
    mirrorMat.metallic = 1.0;
    mirrorMat.roughness = 0.02;
    upRenderer.setMaterial(mirrorMat);
    engine.update();
    const [upR, , upB] = readHDRPixel(texture, 32, 32);
    expect(upB).toBeGreaterThan(upR);

    upPlane.transform.setRotation(180, 0, 0);
    camEntity.transform.setPosition(0, -5, 0);
    camEntity.transform.setRotation(90, 0, 0);
    engine.update();
    const [, , downB] = readHDRPixel(texture, 32, 32);
    expect(upB).toBeGreaterThan(downB * 1.3);

    // 6. Switching back to Custom immediately releases SkyIBLPass & restores dark custom ambient (0-byte leak)
    upPlane.transform.setRotation(0, 0, 0);
    camEntity.transform.setPosition(0, 5, 0);
    camEntity.transform.setRotation(-90, 0, 0);
    upRenderer.setMaterial(matteMat);
    scene.ambientLight.source = AmbientLightSource.Custom;
    expect(scene.environment["_skyIBLPass"]).toBeNull();
    scene.environment.atmosphere.enabled = false;
    engine.update();
    const [rR, rG, rB] = readHDRPixel(texture, 32, 32);
    expect(rR + rG + rB).toBeLessThan(0.01);
    expect(engine.renderingStatistics._textureMemory).toBe(baseMem);

    // 7. Replacing scene.ambientLight cleans up active SkyIBLPass atomically
    scene.environment.atmosphere.enabled = true;
    scene.ambientLight.source = AmbientLightSource.Sky;
    engine.update();
    expect(scene.environment["_skyIBLPass"]).not.toBeNull();
    scene.ambientLight = new AmbientLight(engine);
    expect(scene.environment["_skyIBLPass"]).toBeNull();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("simultaneously captures B1 sky and B2 volumetric clouds into metallic specular reflections and diffuse irradiance", () => {
    const scene = engine.sceneManager.activeScene!;
    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-65, 0, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(2.2, 2.2, 2.2, 1);
    sun.cullingMask = 0;

    const mirrorPlane = scene.createRootEntity("mirror");
    const mirrorMat = new PBRMaterial(engine);
    mirrorMat.baseColor.set(1, 1, 1, 1);
    mirrorMat.metallic = 1.0;
    mirrorMat.roughness = 0.04;
    const mr = mirrorPlane.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    mr.setMaterial(mirrorMat);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 5, 0);
    camEntity.transform.setRotation(-90, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.isAlphaOutputRequired = true;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    scene.ambientLight.source = AmbientLightSource.Sky;
    scene.ambientLight.skyQuality = EnvironmentQuality.High;

    // 1. Clear B1 blue sky reflection: strongly blue-tinted (low R/B ratio)
    engine.update();
    const [clearR, , clearB] = readHDRPixel(texture, 32, 32);
    const clearRB = clearR / Math.max(clearB, 1e-4);

    // 2. Add dense sunlit B2 VolumetricCloud deck -> mirror reflects bright white clouds (much higher R/B & red radiance!)
    const cloudEntity = scene.createRootEntity("clouds");
    const cloud = cloudEntity.addComponent(VolumetricCloud);
    cloud.coverage = 1.0;
    cloud.density = 2.0;
    cloud.windSpeed = 0;
    // Allow progressive double-buffered bake to complete (High quality finishes in <= 3 frames)
    for (let i = 0; i < 4; i++) engine.update();

    const [cloudR, , cloudB] = readHDRPixel(texture, 32, 32);
    const cloudRB = cloudR / Math.max(cloudB, 1e-4);
    expect(cloudR).toBeGreaterThan(clearR * 1.4);
    expect(cloudRB).toBeGreaterThan(clearRB * 1.25);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("time-slices progressive updates across frames by skyQuality, scales VRAM, isolates built-in shader, and runs on HeadlessEngine", async () => {
    const scene = engine.sceneManager.activeScene!;
    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-60, 0, 0);
    sunEntity.addComponent(DirectLight);

    const camEntity = scene.createRootEntity("cam");
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.renderTarget = createHDRTarget(engine).target;

    scene.ambientLight.source = AmbientLightSource.Sky;
    scene.ambientLight.skyQuality = EnvironmentQuality.Low;
    engine.update();
    const lowMem = engine.renderingStatistics._textureMemory;

    // Trigger dynamic sun change on Low quality -> must time-slice across multiple frames (not finish in 1 frame!)
    sunEntity.transform.setRotation(-10, 0, 0);
    engine.update();
    const pass = scene.environment["_skyIBLPass"]!;
    expect(pass["_baking"]).toBe(true); // Proves time-sliced amortization is active!

    // Advance remaining frames -> finishes & atomically swaps front buffer
    for (let i = 0; i < 9; i++) engine.update();
    expect(pass["_baking"]).toBe(false);

    // Dynamic runtime skyQuality switch on a static sky must immediately re-bake & bind new buffers (no stale/null texture)
    scene.ambientLight.skyQuality = EnvironmentQuality.Medium;
    engine.update();
    const medMem = engine.renderingStatistics._textureMemory;
    expect(medMem).toBeGreaterThan(lowMem);
    expect(scene.environment._getSkySpecularTexture()?.width).toBe(64);
    expect(scene.environment._getSkyDiffuseSHTexture()?.width).toBe(9);

    scene.ambientLight.skyQuality = EnvironmentQuality.High;
    engine.update();
    expect(engine.renderingStatistics._textureMemory).toBeGreaterThan(medMem);
    expect(scene.environment._getSkySpecularTexture()?.width).toBe(128);
    expect(scene.environment._getSkyDiffuseSHTexture()?.width).toBe(9);

    // Shader isolation from user namesake shader
    const fakeIBL = Shader.create(`Shader "Environment/SkyIBL" {
      SubShader "Custom" { Pass "0" {
        void vert() { gl_Position = vec4(0.0); }
        void frag() { gl_FragColor = vec4(1.0); }
        VertexShader = vert; FragmentShader = frag;
      }}
    }`);
    try {
      expect(scene.environment["_skyIBLPass"]!["_material"].shader).not.toBe(fakeIBL);
    } finally {
      fakeIBL.destroy(true);
    }

    // HeadlessEngine compatibility
    const headless = await HeadlessEngine.create({ width: 32, height: 32 });
    const hScene = headless.sceneManager.activeScene!;
    hScene.environment.atmosphere.enabled = true;
    hScene.ambientLight.source = AmbientLightSource.Sky;
    hScene.createRootEntity("cam").addComponent(Camera);
    expect(() => headless.update()).not.toThrow();
    headless.destroy();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("compiles and evaluates evaluateEnvSHTexture when CAMERA_FOG_COLOR_SKY pre-defines ENV_MAP_LIGHT_INCLUDED before Light.glsl", () => {
    const scene = engine.sceneManager.activeScene!;
    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;

    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-70, 0, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.cullingMask = 0;

    // Reproduces Fog.glsl (CAMERA_FOG_COLOR_SKY) defining ENV_MAP_LIGHT_INCLUDED prior to including Light.glsl
    const fogSkyComboShader = Shader.create(`Shader "Test/FogSkyWithSHTexture" {
      SubShader "Default" {
        Pass "0" {
          #ifdef CAMERA_FOG_COLOR_SKY
            #ifndef ENV_MAP_LIGHT_INCLUDED
            #define ENV_MAP_LIGHT_INCLUDED
            struct EnvMapLight {
              vec3 diffuse;
              float mipMapLevel;
              float diffuseIntensity;
              float specularIntensity;
            };
            EnvMapLight scene_EnvMapLight;
            #ifdef SCENE_USE_SH
              vec3 scene_EnvSH[9];
            #endif
            #ifdef SCENE_USE_SPECULAR_ENV
              samplerCube scene_EnvSpecularSampler;
            #endif
            #endif
          #endif

          #include "ShaderLibrary/Lighting/Light.glsl"
          #include "ShaderLibrary/Common/Common.glsl"

          RasterState = { CullMode = CullMode.Off; }
          mat4 renderer_MVPMat;
          struct a2v { vec4 POSITION; };
          struct v2f { vec4 pos; };
          v2f vert(a2v v) {
            v2f o;
            gl_Position = renderer_MVPMat * v.POSITION;
            o.pos = gl_Position;
            return o;
          }
          void frag(v2f i) {
            #ifdef SCENE_USE_SH_TEXTURE
              vec3 irr = evaluateEnvSHTexture(vec3(0.0, 1.0, 0.0));
              gl_FragColor = vec4(irr, 1.0);
            #else
              gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
            #endif
          }
          VertexShader = vert;
          FragmentShader = frag;
        }
      }
    }`);

    const mat = new Material(engine, fogSkyComboShader);
    const pbrMat = new PBRMaterial(engine);
    pbrMat.baseColor.set(1, 1, 1, 1);
    pbrMat.metallic = 0;
    pbrMat.roughness = 1;

    const plane = scene.createRootEntity("plane");
    const renderer = plane.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    renderer.setMaterial(mat);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 5, 0);
    camEntity.transform.setRotation(-90, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.isAlphaOutputRequired = true;
    camera.shaderData.enableMacro("CAMERA_FOG_COLOR_SKY");
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    scene.ambientLight.source = AmbientLightSource.Sky;

    const errorSpy = vi.spyOn(Logger, "error");
    try {
      engine.update();
      // 1. Custom Fog.glsl + Light.glsl include-order repro compiles & evaluates live sky SH blue irradiance
      expect(errorSpy).not.toHaveBeenCalled();
      const [r, g, b] = readHDRPixel(texture, 32, 32);
      expect(b).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(r);
      expect(b).toBeGreaterThan(0.04);

      // 2. Built-in PBRMaterial also compiles & renders cleanly with CAMERA_FOG_COLOR_SKY + SCENE_USE_SH_TEXTURE
      renderer.setMaterial(pbrMat);
      engine.update();
      expect(errorSpy).not.toHaveBeenCalled();
      const [pr, pg, pb] = readHDRPixel(texture, 32, 32);
      expect(pb).toBeGreaterThan(pg);
      expect(pg).toBeGreaterThan(pr);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      mat.destroy(true);
      pbrMat.destroy(true);
      fogSkyComboShader.destroy(true);
    }
  });
});
