import {
  BackgroundMode,
  BlinnPhongMaterial,
  Camera,
  CameraClearFlags,
  CameraEnvironmentFlags,
  DirectLight,
  EnvironmentQuality,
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

function createHDRTarget(engine: WebGLEngine, width = 64, height = 64): { texture: Texture2D; target: RenderTarget } {
  const rhi = engine._hardwareRenderer;
  const format = rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)
    ? TextureFormat.R16G16B16A16_SFloat
    : TextureFormat.R8G8B8A8_UNorm;
  const texture = new Texture2D(engine, width, height, format, false, false);
  const target = new RenderTarget(engine, width, height, texture, TextureFormat.Depth24, 1);
  return { texture, target };
}

function readHDRPixel(texture: Texture2D, x: number, y: number): [number, number, number, number] {
  if (texture.format === TextureFormat.R16G16B16A16_SFloat) {
    const buf = new Float32Array(4);
    texture.getPixelBuffer(x, y, 1, 1, buf);
    return [buf[0], buf[1], buf[2], buf[3]];
  }
  const buf = new Uint8Array(4);
  texture.getPixelBuffer(x, y, 1, 1, buf);
  return [buf[0] / 255, buf[1] / 255, buf[2] / 255, buf[3] / 255];
}

function setupProceduralSky(engine: WebGLEngine): SkyProceduralMaterial {
  const scene = engine.sceneManager.activeScene!;
  const skyMaterial = new SkyProceduralMaterial(engine);
  scene.background.mode = BackgroundMode.Sky;
  scene.background.sky.material = skyMaterial;
  scene.background.sky.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
  return skyMaterial;
}

describe("Environment Atmosphere, Sky & Realtime SkyIBL (B1)", () => {
  let engine: WebGLEngine;
  let gl: WebGL2RenderingContext;

  beforeEach(async () => {
    engine = await createTestEngine(64, 64);
    gl = (engine._hardwareRenderer as WebGLGraphicDevice).gl;
  });

  afterEach(() => {
    engine.destroy();
  });

  it("incurs zero GPU resource allocation when atmosphere is disabled and preserves legacy SkyProceduralMaterial", () => {
    const scene = engine.sceneManager.activeScene!;
    setupProceduralSky(engine);

    const lightEntity = scene.createRootEntity("sun");
    lightEntity.transform.setRotation(-45, 0, 0);
    lightEntity.addComponent(DirectLight);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 2, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    expect(scene.environment.atmosphere.enabled).toBe(false);
    expect(camera.environmentFlags).toBe(CameraEnvironmentFlags.All);

    engine.update();

    // Pay-for-What-You-Use: no internal passes or LUTs allocated
    expect(scene.environment["_atmosphereShared"]).toBeNull();
    expect(camera._renderPipeline["_atmospherePass"]).toBeNull();

    // Legacy SkyProceduralMaterial still renders a valid non-black sky
    const [r, g, b] = readHDRPixel(texture, 32, 48);
    expect(r + g + b).toBeGreaterThan(0.05);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("renders physically consistent Rayleigh blue zenith, sunset reddening, multi-scattering boost, and steady-state LUT caching", () => {
    const scene = engine.sceneManager.activeScene!;
    const skyMat = setupProceduralSky(engine);
    skyMat.sunMode = SunMode.None;

    const sunEntity = scene.createRootEntity("sun");
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(1, 1, 1, 1);
    // Point light downward (-Y) so sun is overhead at +Y (noon)
    sunEntity.transform.setRotation(-80, 0, 0);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 2, 0);
    // Look upward toward zenith
    camEntity.transform.setRotation(60, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    const atmo = scene.environment.atmosphere;
    atmo.enabled = true;
    atmo.aerialPerspectiveScale = 0; // Isolate pure sky rendering first

    engine.update();

    // 1. Noon zenith sky must exhibit strong Rayleigh blue selectivity (B > G > R > 0)
    const [noonR, noonG, noonB] = readHDRPixel(texture, 32, 32);
    expect(noonB).toBeGreaterThan(noonG);
    expect(noonG).toBeGreaterThan(noonR);
    expect(noonR).toBeGreaterThan(0.01);

    // 2. Multi-scattering must strictly contribute energy compared to single-scattering only
    atmo.multiScatteringFactor = 0.0;
    engine.update();
    const [singleR, singleG, singleB] = readHDRPixel(texture, 32, 32);
    expect(noonB).toBeGreaterThan(singleB * 1.15);
    expect(noonG).toBeGreaterThan(singleG * 1.15);
    expect(noonR).toBeGreaterThan(singleR * 1.1);

    // 3. Steady-state LUT caching: rotating camera horizontally does NOT recompute Transmittance, MultiScattering, or SkyView LUTs
    atmo.multiScatteringFactor = 1.0;
    engine.update();
    const shared = scene.environment["_atmosphereShared"]!;
    const pass = camera._renderPipeline["_atmospherePass"]!;
    const prevPhysVer = shared.physicalVersion;
    const prevViewVer = shared.viewVersion;
    const prevSkyRev = pass.skyViewRevision;

    camEntity.transform.setRotation(20, 45, 0);
    camEntity.transform.setPosition(50, 2, -30); // Same altitude y=2
    engine.update();

    expect(shared.physicalVersion).toBe(prevPhysVer);
    expect(shared.viewVersion).toBe(prevViewVer);
    expect(pass.skyViewRevision).toBe(prevSkyRev);

    // 4. Sunset reddening: lower sun to ~2 deg elevation toward -Z and look toward horizon (-Z)
    sunEntity.transform.setRotation(-2, 0, 0);
    camEntity.transform.setPosition(0, 2, 0);
    camEntity.transform.setRotation(3, 180, 0); // Look toward +Z (toward sun: light forward is ~+Z,-Y so sun dir is ~-Z,+Y -> wait: verify direction!)
    // Actually transform.worldForward for rotation(0,0,0) is (0,0,-1); rotating X by -2 deg tilts forward slightly downward (-Y, -Z),
    // so direction TOWARD sun (-forward) is (+Y, +Z)! Camera looking toward +Z has rotation Y = 180.
    engine.update();

    const [sunsetR, sunsetG, sunsetB] = readHDRPixel(texture, 32, 32);
    // Warm sunset glow near horizon: red clearly exceeds blue
    expect(sunsetR).toBeGreaterThan(sunsetB * 1.5);
    expect(sunsetR).toBeGreaterThan(sunsetG);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("supports simultaneous multi-celestial Sun + Moon disks, excludes non-celestial fill lights, and handles 0 lights cleanly", () => {
    const scene = engine.sceneManager.activeScene!;
    const skyMat = setupProceduralSky(engine);
    skyMat.sunMode = SunMode.HighQuality;

    // Sun in -Z direction (light forward = +Z => rotation Y=180, X=-25 => dirToLight ~ (0, sin25, -cos25))
    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-25, 180, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(1.0, 0.95, 0.85, 1.0);
    sun.atmosphereScattering = true;
    sun.angularDiameter = 4.0;

    // Moon in +Z direction (light forward = -Z => rotation Y=0, X=-30 => dirToLight ~ (0, sin30, +cos30))
    const moonEntity = scene.createRootEntity("moon");
    moonEntity.transform.setRotation(-30, 0, 0);
    const moon = moonEntity.addComponent(DirectLight);
    moon.color.set(0.3, 0.45, 0.7, 1.0);
    moon.atmosphereScattering = true;
    moon.angularDiameter = 5.0;

    // 3rd upward-pointing fill light NOT participating in atmosphere
    const fillEntity = scene.createRootEntity("fill");
    fillEntity.transform.setRotation(45, 90, 0);
    const fill = fillEntity.addComponent(DirectLight);
    fill.color.set(0.2, 0.2, 0.2, 1.0);
    fill.atmosphereScattering = false;

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 2, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.fieldOfView = 45;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;

    // Look directly at the Sun disk (-Z, +25 deg up)
    camEntity.transform.setRotation(25, 0, 0);
    engine.update();
    const [sunDiskR, sunDiskG, sunDiskB] = readHDRPixel(texture, 32, 32);

    // Hide disks via SunMode.None and verify disk energy disappears
    skyMat.sunMode = SunMode.None;
    engine.update();
    const [sunNoDiskR] = readHDRPixel(texture, 32, 32);
    expect(sunDiskR).toBeGreaterThan(sunNoDiskR * 3.0);
    expect(sunDiskR + sunDiskG + sunDiskB).toBeGreaterThan(5.0);

    // Re-enable disks and look directly at the Moon disk (+Z, +30 deg up)
    skyMat.sunMode = SunMode.HighQuality;
    camEntity.transform.setRotation(30, 180, 0);
    engine.update();
    const [moonDiskR, moonDiskG, moonDiskB] = readHDRPixel(texture, 32, 32);

    skyMat.sunMode = SunMode.None;
    engine.update();
    const [, , moonNoDiskB] = readHDRPixel(texture, 32, 32);
    expect(moonDiskB).toBeGreaterThan(moonNoDiskB * 3.0);
    expect(moonDiskB).toBeGreaterThan(moonDiskR);
    expect(moonDiskG).toBeGreaterThan(moonDiskR);

    // Legal empty combination: disable all lights -> clean dark sky, no WebGL errors
    sun.enabled = false;
    moon.enabled = false;
    fill.enabled = false;
    skyMat.sunMode = SunMode.HighQuality;
    engine.update();
    const [nightR, nightG, nightB] = readHDRPixel(texture, 32, 32);
    expect(nightR).toBeCloseTo(0, 4);
    expect(nightG).toBeCloseTo(0, 4);
    expect(nightB).toBeCloseTo(0, 4);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("renders stratosphere sun disk with limb darkening and without an unphysical vacuum halo", () => {
    const scene = engine.sceneManager.activeScene!;
    const skyMat = setupProceduralSky(engine);
    skyMat.sunMode = SunMode.HighQuality;

    // Sun at 10 deg elevation in -Z direction
    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-10, 180, 0);
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(1.0, 0.97, 0.92, 1.0);
    sun.atmosphereScattering = true;
    sun.angularDiameter = 2.0;

    // Camera in stratosphere (38 km altitude) where aerosol density is effectively zero
    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 38000, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.fieldOfView = 30;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    const atmo = scene.environment.atmosphere;
    atmo.enabled = true;
    atmo.aerialPerspectiveScale = 0;

    // 1. Center of solar disk: bright HDR radiance
    camEntity.transform.setRotation(10, 0, 0);
    engine.update();
    const [centerR] = readHDRPixel(texture, 32, 32);
    expect(centerR).toBeGreaterThan(5.0);

    // 2. Near solar limb (0.8 deg off center on a 1.0 deg radius disk): strictly dimmer than center via limb darkening
    camEntity.transform.setRotation(10.8, 0, 0);
    engine.update();
    const [limbR] = readHDRPixel(texture, 32, 32);
    expect(limbR).toBeGreaterThan(1.0);
    expect(limbR).toBeLessThan(centerR * 0.85);

    // 3. 4 deg off solar center in 38 km stratosphere: no unphysical fog halo in near-vacuum space
    camEntity.transform.setRotation(14, 0, 0);
    engine.update();
    const [offR, offG, offB] = readHDRPixel(texture, 32, 32);
    expect(Math.max(offR, offG, offB)).toBeLessThan(0.02);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("modulates celestial direct light color via atmospheric Transmittance LUT on PBR & BlinnPhong surfaces", () => {
    const scene = engine.sceneManager.activeScene!;
    scene.ambientLight.diffuseIntensity = 0;
    scene.ambientLight.specularIntensity = 0;

    const sunEntity = scene.createRootEntity("sun");
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(1, 1, 1, 1);

    // Vertical white plane facing -Z (Wait: PrimitiveMesh.createPlane normal is +Y; rotate X by 90 -> normal faces +Z)
    const planeEntity = scene.createRootEntity("plane");
    planeEntity.transform.setPosition(0, 2, -5);
    planeEntity.transform.setRotation(90, 0, 0);
    const pbr = new PBRMaterial(engine);
    pbr.baseColor.set(1, 1, 1, 1);
    pbr.metallic = 0;
    pbr.roughness = 1;
    const renderer = planeEntity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createPlane(engine, 10, 10);
    renderer.setMaterial(pbr);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 2, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    scene.environment.atmosphere.enabled = true;
    scene.environment.atmosphere.aerialPerspectiveScale = 0;

    // 1. High sun shining onto plane (+Z normal receives light traveling toward -Z: rotation X=-45, Y=0 -> forward=(0,-sin45,-cos45))
    sunEntity.transform.setRotation(-45, 0, 0);
    engine.update();
    const [noonR, , noonB] = readHDRPixel(texture, 32, 32);
    expect(noonR).toBeGreaterThan(0.2);
    expect(noonB).toBeGreaterThan(0.15);

    // 2. Low sunset sun (elevation = 2 deg): direct light shifts strongly warm orange (R >> B)
    sunEntity.transform.setRotation(-2, 0, 0);
    engine.update();
    const [sunsetR, sunsetG, sunsetB] = readHDRPixel(texture, 32, 32);
    expect(sunsetR).toBeGreaterThan(0.05);
    expect(sunsetR).toBeGreaterThan(sunsetG * 1.5);
    expect(sunsetR).toBeGreaterThan(sunsetB * 5.0);

    // 3. Also verify BlinnPhong receives the exact same sunset transmittance tinting
    const blinn = new BlinnPhongMaterial(engine);
    blinn.baseColor.set(1, 1, 1, 1);
    blinn.specularColor.set(0, 0, 0, 1);
    renderer.setMaterial(blinn);
    engine.update();
    const [bpR, bpG, bpB] = readHDRPixel(texture, 32, 32);
    expect(bpR).toBeGreaterThan(bpG * 1.5);
    expect(bpR).toBeGreaterThan(bpB * 5.0);

    // 4. Below geometric horizon (elevation = -10 deg): sun occluded by planet -> surface goes dark
    sunEntity.transform.setRotation(10, 0, 0);
    engine.update();
    const [belowR, belowG, belowB] = readHDRPixel(texture, 32, 32);
    expect(belowR + belowG + belowB).toBeLessThan(0.005);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("applies aerial perspective to both opaque and transparent geometry with correct screen orientation and honors CameraEnvironmentFlags & SolidColor coexistence", () => {
    const scene = engine.sceneManager.activeScene!;
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0.0, 0.8, 0.0, 1.0);
    scene.ambientLight.diffuseIntensity = 0;
    scene.ambientLight.specularIntensity = 0;

    // Sun high and to the upper-left of camera view (-X, +Y, -Z):
    // Camera looks toward -Z. Direction TOWARD sun should be (-0.5, 0.5, -0.707) -> light forward = (+0.5, -0.5, +0.707).
    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.lookAt(sunEntity.transform.worldPosition.clone().add({ x: 0.5, y: -0.5, z: 0.707 } as any));
    const sun = sunEntity.addComponent(DirectLight);
    sun.color.set(1, 1, 1, 1);

    // Far dark opaque plane on the left/right at distance 10,000 m covering most of the screen
    const farPlane = scene.createRootEntity("farOpaque");
    farPlane.transform.setPosition(0, 2, -10000);
    farPlane.transform.setRotation(90, 0, 0);
    const farMat = new UnlitMaterial(engine);
    farMat.baseColor.set(0.02, 0.02, 0.02, 1.0);
    const farRenderer = farPlane.addComponent(MeshRenderer);
    farRenderer.mesh = PrimitiveMesh.createPlane(engine, 16000, 16000);
    farRenderer.setMaterial(farMat);

    // Near dark opaque plane at 10 m covering only center-bottom
    const nearPlane = scene.createRootEntity("nearOpaque");
    nearPlane.transform.setPosition(0, -1, -10);
    nearPlane.transform.setRotation(90, 0, 0);
    const nearMat = new UnlitMaterial(engine);
    nearMat.baseColor.set(0.02, 0.02, 0.02, 1.0);
    const nearRenderer = nearPlane.addComponent(MeshRenderer);
    nearRenderer.mesh = PrimitiveMesh.createPlane(engine, 4, 4);
    nearRenderer.setMaterial(nearMat);

    // Main camera (environmentFlags = All)
    const camAEntity = scene.createRootEntity("camA");
    camAEntity.transform.setPosition(0, 2, 0);
    const camA = camAEntity.addComponent(Camera);
    camA.farClipPlane = 20000;
    camA.enableHDR = true;
    const targetA = createHDRTarget(engine);
    camA.renderTarget = targetA.target;

    // UI/Isolation camera (environmentFlags = None) looking at the exact same far plane
    const camBEntity = scene.createRootEntity("camB");
    camBEntity.transform.setPosition(0, 2, 0);
    const camB = camBEntity.addComponent(Camera);
    camB.farClipPlane = 20000;
    camB.enableHDR = true;
    camB.environmentFlags = CameraEnvironmentFlags.None;
    const targetB = createHDRTarget(engine);
    camB.renderTarget = targetB.target;

    const atmo = scene.environment.atmosphere;
    atmo.enabled = true;
    atmo.aerialPerspectiveScale = 1.5;

    engine.update();

    // 1. Far opaque plane (+Y half => low pixel y in flipProjection RT) gets strong blue atmospheric in-scattering;
    //    near plane (-Y half => high pixel y) stays dark
    const [farR, farG, farB] = readHDRPixel(targetA.texture, 32, 16);
    const [nearR, nearG, nearB] = readHDRPixel(targetA.texture, 32, 48);
    expect(farB).toBeGreaterThan(nearB * 3.0);
    expect(farB).toBeGreaterThan(farR);
    expect(farB).toBeGreaterThan(0.1);
    expect(nearR + nearG + nearB).toBeLessThan(0.15);

    // 2. Spatial orientation check: sun is in upper-left (-X, +Y => pixel x=10, y=10 in flipProjection RT),
    //    so Mie forward-scattering glow must be strictly brighter in upper-left than lower-right (x=54, y=54)
    const [ulR, ulG, ulB] = readHDRPixel(targetA.texture, 10, 10);
    const [lrR, lrG, lrB] = readHDRPixel(targetA.texture, 54, 54);
    expect(ulR + ulG + ulB).toBeGreaterThan((lrR + lrG + lrB) * 1.1);

    // 3. Multi-camera isolation: Camera B (environmentFlags = None) sees raw dark albedo and allocates zero AtmospherePass
    const [camBR, camBG, camBB] = readHDRPixel(targetB.texture, 32, 16);
    expect(camBR).toBeCloseTo(0.02, 2);
    expect(camBG).toBeCloseTo(0.02, 2);
    expect(camBB).toBeCloseTo(0.02, 2);
    expect(camB._renderPipeline["_atmospherePass"]).toBeNull();

    // 4. Transparent geometry at 10,000 m ALSO receives aerial perspective, and SolidColor background coexists cleanly
    farPlane.isActive = false;
    nearPlane.isActive = false;

    const transPlane = scene.createRootEntity("farTransparent");
    transPlane.transform.setPosition(0, 2, -10000);
    transPlane.transform.setRotation(90, 0, 0);
    const transMat = new PBRMaterial(engine);
    transMat.isTransparent = true;
    transMat.baseColor.set(0.02, 0.02, 0.02, 0.85);
    transMat.metallic = 0;
    transMat.roughness = 1;
    const transRenderer = transPlane.addComponent(MeshRenderer);
    transRenderer.mesh = PrimitiveMesh.createPlane(engine, 6000, 6000);
    transRenderer.setMaterial(transMat);

    engine.update();
    // Corner pixel outside the transparent plane keeps SolidColor green (0, 0.8, 0)
    const [bgR, bgG, bgB] = readHDRPixel(targetA.texture, 2, 2);
    expect(bgG).toBeGreaterThan(0.7);
    expect(bgR).toBeLessThan(0.05);
    expect(bgB).toBeLessThan(0.05);
    // Center pixel on the far transparent plane has atmospheric blue haze
    const [, , transB] = readHDRPixel(targetA.texture, 32, 32);
    expect(transB).toBeGreaterThan(0.1);

    // 5. Setting aerialPerspectiveScale = 0 releases AP target and removes haze
    atmo.aerialPerspectiveScale = 0;
    engine.update();
    expect(camA._renderPipeline["_atmospherePass"]!["_apTarget"]).toBeNull();
    const [, , transNoAPB] = readHDRPixel(targetA.texture, 32, 32);
    expect(transNoAPB).toBeLessThan(0.05);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("scales LUT memory across EnvironmentQuality (Low / Medium / High), preserves sky/AP accuracy, and leaks zero bytes on toggle", () => {
    const scene = engine.sceneManager.activeScene!;
    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-35, 0, 0);
    sunEntity.addComponent(DirectLight);

    const skyMat = new SkyProceduralMaterial(engine);
    scene.background.mode = BackgroundMode.Sky;
    scene.background.sky.material = skyMat;
    scene.background.sky.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);

    const camEntity = scene.createRootEntity("cam");
    camEntity.transform.setPosition(0, 10, 0);
    camEntity.transform.setRotation(15, 0, 0);
    const camera = camEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.farClipPlane = 40000;
    const { texture, target } = createHDRTarget(engine);
    camera.renderTarget = target;

    engine.update();
    const baseMem = engine.renderingStatistics._textureMemory;

    const atmo = scene.environment.atmosphere;
    atmo.enabled = true;
    atmo.aerialPerspectiveScale = 1.0;

    // Low quality uses compact mobile LUT budgets
    atmo.quality = EnvironmentQuality.Low;
    engine.update();
    const lowMem = engine.renderingStatistics._textureMemory - baseMem;
    const [lowR, , lowB] = readHDRPixel(texture, 32, 32);
    expect(lowB).toBeGreaterThan(lowR);

    // Medium quality uses balanced LUT budgets (> Low)
    atmo.quality = EnvironmentQuality.Medium;
    engine.update();
    const medMem = engine.renderingStatistics._textureMemory - baseMem;
    const [medR, , medB] = readHDRPixel(texture, 32, 32);
    expect(medMem).toBeGreaterThan(lowMem);
    expect(medB).toBeGreaterThan(medR);
    expect(Math.abs(medB - lowB)).toBeLessThan(0.15);

    // High quality increases SkyView precision (> Medium)
    atmo.quality = EnvironmentQuality.High;
    engine.update();
    const highMem = engine.renderingStatistics._textureMemory - baseMem;
    expect(highMem).toBeGreaterThan(medMem);

    // Disabling atmosphere releases all shared & per-camera GPU targets with zero byte leak
    atmo.enabled = false;
    engine.update();
    expect(scene.environment["_atmosphereShared"]).toBeNull();
    expect(camera._renderPipeline["_atmospherePass"]!["_skyViewTarget"]).toBeNull();
    expect(camera._renderPipeline["_atmospherePass"]!["_apTarget"]).toBeNull();
    expect(engine.renderingStatistics._textureMemory).toBe(baseMem);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps built-in atmosphere shader isolated from namesake shaders and works cleanly on HeadlessEngine", async () => {
    const scene = engine.sceneManager.activeScene!;
    const sunEntity = scene.createRootEntity("sun");
    sunEntity.transform.setRotation(-45, 0, 0);
    sunEntity.addComponent(DirectLight);

    const camEntity = scene.createRootEntity("cam");
    camEntity.addComponent(Camera);

    const fakeAtmo = Shader.create(`Shader "Environment/Atmosphere" {
      SubShader "Custom" { Pass "0" {
        void vert() { gl_Position = vec4(0.0); }
        void frag() { gl_FragColor = vec4(1.0); }
        VertexShader = vert; FragmentShader = frag;
      }}
    }`);

    try {
      scene.environment.atmosphere.enabled = true;
      engine.update();
      expect(scene.environment["_atmosphereShared"]!.material.shader).not.toBe(fakeAtmo);
    } finally {
      fakeAtmo.destroy(true);
    }

    // HeadlessEngine (NullGraphicDevice) compatibility
    const headless = await HeadlessEngine.create({ width: 32, height: 32 });
    const hScene = headless.sceneManager.activeScene!;
    hScene.environment.atmosphere.enabled = true;
    hScene.createRootEntity("cam").addComponent(Camera);
    expect(() => headless.update()).not.toThrow();
    headless.destroy();
  });
});
