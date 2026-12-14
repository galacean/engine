import {
  AmbientLight,
  BackgroundMode,
  BlendMode,
  BlinnPhongMaterial,
  Burst,
  Camera,
  CameraEnvironmentFlags,
  Color,
  DiffuseMode,
  FogColorMode,
  FogMode,
  Logger,
  MeshRenderer,
  PBRMaterial,
  ParticleCompositeCurve,
  ParticleMaterial,
  ParticleRenderer,
  PrimitiveMesh,
  RenderFace,
  RenderTarget,
  ShaderData,
  SkyBoxMaterial,
  SkyProceduralMaterial,
  SunMode,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFormat,
  TrailMaterial,
  TrailRenderer,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { SphericalHarmonics3 } from "@galacean/engine-math";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

function expectedHeightFogFactor(
  originY: number,
  targetY: number,
  dist: number,
  density: number,
  baseHeight: number,
  heightFalloff: number,
  startDistance: number,
  maxOpacity: number
): number {
  const effectiveDist = Math.max(dist - startDistance, 0);
  if (density <= 0 || maxOpacity <= 0 || effectiveDist <= 0) {
    return 0;
  }
  const startFraction = startDistance / Math.max(dist, 1e-6);
  const y0 = originY + (targetY - originY) * startFraction;
  const a = heightFalloff * (y0 - baseHeight);
  const b = heightFalloff * (targetY - baseHeight);
  const minExp = Math.max(-40, Math.min(80, Math.min(a, b)));
  const delta = Math.abs(b - a);
  const phi = delta > 1e-3 ? (1 - Math.exp(-delta)) / delta : 1 - delta * (0.5 - delta / 6);
  const opticalDepth = density * effectiveDist * Math.exp(-minExp) * phi;
  return Math.min(1 - Math.exp(-opticalDepth), maxOpacity);
}

function createSolidCubeTexture(
  engine: WebGLEngine,
  faceColors: Record<TextureCubeFace, [number, number, number, number]>
): TextureCube {
  const size = 4;
  const cube = new TextureCube(engine, size, TextureFormat.R8G8B8A8, true, false);
  for (let face = TextureCubeFace.PositiveX; face <= TextureCubeFace.NegativeZ; face++) {
    const rgba = faceColors[face];
    const pixels = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      pixels[i * 4 + 0] = rgba[0];
      pixels[i * 4 + 1] = rgba[1];
      pixels[i * 4 + 2] = rgba[2];
      pixels[i * 4 + 3] = rgba[3];
    }
    cube.setPixelBuffer(face, pixels);
  }
  cube.generateMipmaps();
  return cube;
}

describe("Physical Height Fog (Stage A1)", () => {
  // Odd size so center pixel samples exact NDC (0, 0)
  const size = 9;
  const center = size >> 1;

  let engine: WebGLEngine;
  let camera: Camera;
  let targetTexture: Texture2D;
  let renderTarget: RenderTarget;
  let planeEntity: ReturnType<WebGLEngine["sceneManager"]["activeScene"]["createRootEntity"]>;
  let planeRenderer: MeshRenderer;
  let unlitMaterial: UnlitMaterial;
  let pbrMaterial: PBRMaterial;
  let blinnMaterial: BlinnPhongMaterial;

  function readCenter(tex: Texture2D = targetTexture): Float32Array {
    engine.update();
    const out = new Float32Array(4);
    tex.getPixelBuffer(center, center, 1, 1, 0, out);
    return out;
  }

  function resetScene(): void {
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    fog.density = 0.01;
    fog.baseHeight = 0;
    fog.heightFalloff = 0.2;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.colorMode = FogColorMode.Constant;
    fog.color.set(1, 1, 1, 1);

    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0, 0, 0, 1);
    scene.ambientLight.diffuseMode = DiffuseMode.SolidColor;
    scene.ambientLight.diffuseSolidColor.set(0, 0, 0, 1);
    scene.ambientLight.diffuseIntensity = 1;
    scene.ambientLight.specularIntensity = 1;
    scene.ambientLight.specularTexture = null;

    camera.isOrthographic = false;
    camera.fieldOfView = 45;
    camera.nearClipPlane = 0.1;
    camera.farClipPlane = 1000;
    camera.environmentFlags = CameraEnvironmentFlags.All;
    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));

    planeEntity.isActive = true;
    planeEntity.transform.setPosition(0, 0, -10);
    planeEntity.transform.setRotation(90, 0, 0);
    planeEntity.transform.setScale(20, 20, 20);
    planeRenderer.setMaterial(unlitMaterial);
    unlitMaterial.isTransparent = false;
    unlitMaterial.blendMode = BlendMode.Normal;
    unlitMaterial.renderFace = RenderFace.Front;
    unlitMaterial.baseColor.set(0.2, 0.3, 0.4, 1);
  }

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const root = scene.createRootEntity("Root");
    camera = root.createChild("Camera").addComponent(Camera);

    targetTexture = new Texture2D(engine, size, size, TextureFormat.R32G32B32A32_SFloat, false, false);
    renderTarget = new RenderTarget(engine, size, size, targetTexture);
    camera.renderTarget = renderTarget;

    planeEntity = root.createChild("Plane");
    planeRenderer = planeEntity.addComponent(MeshRenderer);
    planeRenderer.mesh = PrimitiveMesh.createPlane(engine, 2, 2);

    unlitMaterial = new UnlitMaterial(engine);
    pbrMaterial = new PBRMaterial(engine);
    pbrMaterial.baseColor.set(0, 0, 0, 1);
    pbrMaterial.emissiveColor.set(0.2, 0.3, 0.4, 1);
    pbrMaterial.metallic = 0;
    pbrMaterial.roughness = 1;

    blinnMaterial = new BlinnPhongMaterial(engine);
    blinnMaterial.baseColor.set(0, 0, 0, 1);
    blinnMaterial.emissiveColor.set(0.2, 0.3, 0.4, 1);
  });

  afterAll(() => {
    camera.renderTarget = null;
    renderTarget.destroy();
    targetTexture.destroy();
    engine.destroy();
  });

  it("exposes locked API defaults, removes legacy Scene.fog*, clamps invalid values, and stays zero-cost when None", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;

    expect("fogMode" in scene).to.equal(false);
    expect("fogStart" in scene).to.equal(false);
    expect("fogEnd" in scene).to.equal(false);
    expect("fogDensity" in scene).to.equal(false);
    expect("fogColor" in scene).to.equal(false);

    expect(fog.mode).to.equal(FogMode.None);
    expect(fog.density).to.equal(0.01);
    expect(fog.baseHeight).to.equal(0);
    expect(fog.heightFalloff).to.equal(0.2);
    expect(fog.startDistance).to.equal(0);
    expect(fog.maxOpacity).to.equal(1);
    expect(fog.colorMode).to.equal(FogColorMode.Constant);
    expect(fog.color).to.deep.equal(new Color(1, 1, 1, 1));
    expect(camera.environmentFlags).to.equal(CameraEnvironmentFlags.All);

    // Zero-cost when None: no fog macros or uniforms populated on camera
    const noFogPixel = readCenter();
    expect(noFogPixel[0]).to.be.closeTo(0.2, 1e-3);
    expect(noFogPixel[1]).to.be.closeTo(0.3, 1e-3);
    expect(noFogPixel[2]).to.be.closeTo(0.4, 1e-3);
    expect(camera.shaderData.getMacros().some((m) => m.name.includes("FOG"))).to.equal(false);

    // Parameter clamping / sanitization
    fog.density = -5;
    expect(fog.density).to.equal(0);
    fog.density = Number.NaN;
    expect(fog.density).to.equal(0);
    fog.density = Infinity;
    expect(fog.density).to.equal(0);

    fog.heightFalloff = -2;
    expect(fog.heightFalloff).to.equal(0);
    fog.startDistance = -10;
    expect(fog.startDistance).to.equal(0);
    fog.maxOpacity = 2.5;
    expect(fog.maxOpacity).to.equal(1);
    fog.maxOpacity = -0.5;
    expect(fog.maxOpacity).to.equal(0);
    fog.maxOpacity = Number.NaN;
    expect(fog.maxOpacity).to.equal(0);
    fog.baseHeight = Infinity;
    expect(fog.baseHeight).to.equal(0);
  });

  it("matches exact closed-form exponential height fog integral across Unlit, PBR, and BlinnPhong", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.density = 0.08;
    fog.baseHeight = 0;
    fog.heightFalloff = 0.25;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.color.set(0.9, 0.8, 0.6, 1);

    for (const material of [unlitMaterial, pbrMaterial, blinnMaterial]) {
      planeRenderer.setMaterial(material);

      // 1. Horizontal ray at y = 0 (delta == 0 singularity guard)
      camera.entity.transform.setPosition(0, 0, 0);
      camera.entity.transform.lookAt(new Vector3(0, 0, -10));
      planeEntity.transform.setPosition(0, 0, -10);
      planeEntity.transform.setRotation(90, 0, 0);

      const lowPixel = readCenter();
      const expectedLowFactor = expectedHeightFogFactor(0, 0, 10, 0.08, 0, 0.25, 0, 1);
      expect(lowPixel[0]).to.be.closeTo(0.2 + (0.9 - 0.2) * expectedLowFactor, 2e-3);
      expect(lowPixel[1]).to.be.closeTo(0.3 + (0.8 - 0.3) * expectedLowFactor, 2e-3);
      expect(lowPixel[2]).to.be.closeTo(0.4 + (0.6 - 0.4) * expectedLowFactor, 2e-3);

      // 2. Horizontal ray at higher altitude y = 8 (exponentially thinner fog at same distance)
      camera.entity.transform.setPosition(0, 8, 0);
      camera.entity.transform.lookAt(new Vector3(0, 8, -10));
      planeEntity.transform.setPosition(0, 8, -10);

      const highPixel = readCenter();
      const expectedHighFactor = expectedHeightFogFactor(8, 8, 10, 0.08, 0, 0.25, 0, 1);
      expect(expectedLowFactor).to.be.greaterThan(expectedHighFactor * 4);
      expect(highPixel[0]).to.be.closeTo(0.2 + (0.9 - 0.2) * expectedHighFactor, 2e-3);
    }
  });

  it("obeys Helmholtz reciprocity on slanted rays, exact startDistance ray-shift, maxOpacity, and uniform degeneration", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.density = 0.06;
    fog.baseHeight = 0;
    fog.heightFalloff = 0.2;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.color.set(1, 1, 1, 1);
    unlitMaterial.baseColor.set(0, 0, 0, 1);
    unlitMaterial.renderFace = RenderFace.Double;

    // Slanted ray: camera (0, 12, 0) -> target (0, 0, -16), distance = 20
    camera.entity.transform.setPosition(0, 12, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -16));
    planeEntity.transform.setPosition(0, 0, -16);
    planeEntity.transform.lookAt(new Vector3(0, 12, 0));
    planeEntity.transform.rotate(new Vector3(90, 0, 0));
    const downFactor = readCenter()[0];

    // Reciprocal slanted ray: camera (0, 0, -16) -> target (0, 12, 0), distance = 20
    camera.entity.transform.setPosition(0, 0, -16);
    camera.entity.transform.lookAt(new Vector3(0, 12, 0));
    planeEntity.transform.setPosition(0, 12, 0);
    planeEntity.transform.lookAt(new Vector3(0, 0, -16));
    planeEntity.transform.rotate(new Vector3(90, 0, 0));
    const upFactor = readCenter()[0];

    const expectedSlanted = expectedHeightFogFactor(12, 0, 20, 0.06, 0, 0.2, 0, 1);
    expect(downFactor).to.be.closeTo(expectedSlanted, 2e-3);
    expect(upFactor).to.be.closeTo(expectedSlanted, 2e-3);

    // startDistance exact ray-shift on slanted ray: camera (0, 12, 0) -> target (0, 0, -16), startDistance = 10
    // Start point is midpoint (0, 6, -8) -> denser lower half [6 -> 0], NOT upper half!
    fog.startDistance = 10;
    camera.entity.transform.setPosition(0, 12, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -16));
    planeEntity.transform.setPosition(0, 0, -16);
    planeEntity.transform.lookAt(new Vector3(0, 12, 0));
    planeEntity.transform.rotate(new Vector3(90, 0, 0));
    const shiftedFactor = readCenter()[0];
    const expectedShifted = expectedHeightFogFactor(12, 0, 20, 0.06, 0, 0.2, 10, 1);
    expect(shiftedFactor).to.be.closeTo(expectedShifted, 2e-3);

    // Inside startDistance (dist = 20 <= startDistance = 25): exact 0 fog
    fog.startDistance = 25;
    expect(readCenter()[0]).to.be.closeTo(0, 1e-4);

    // maxOpacity cap and zero-opacity mode
    fog.startDistance = 0;
    fog.density = 5;
    fog.maxOpacity = 0.42;
    expect(readCenter()[0]).to.be.closeTo(0.42, 2e-3);

    fog.maxOpacity = 0;
    expect(readCenter()[0]).to.be.closeTo(0, 1e-4);

    // heightFalloff = 0 degenerates continuously to uniform exponential fog at any altitude
    fog.density = 0.05;
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    camera.entity.transform.setPosition(0, 50, 0);
    camera.entity.transform.lookAt(new Vector3(0, 50, -20));
    planeEntity.transform.setPosition(0, 50, -20);
    planeEntity.transform.setRotation(90, 0, 0);
    const uniformFactor = readCenter()[0];
    expect(uniformFactor).to.be.closeTo(1 - Math.exp(-0.05 * 20), 2e-3);
  });

  it("stays strictly finite under extreme altitude spans (no 0 * Inf NaN) and supports orthographic cameras", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.baseHeight = 0;
    fog.heightFalloff = 1.0;
    fog.maxOpacity = 0.85;
    fog.color.set(1, 0.5, 0.25, 1);
    unlitMaterial.baseColor.set(0.1, 0.2, 0.3, 1);

    // Camera high above (+200) looking straight down to deep valley (-200)
    camera.entity.transform.setPosition(0, 200, 0);
    camera.entity.transform.lookAt(new Vector3(0, -200, -1));
    planeEntity.transform.setPosition(0, -200, -1);
    planeEntity.transform.setRotation(0, 0, 0);
    planeEntity.transform.setScale(500, 500, 500);

    fog.density = 0.05;
    const denseExtreme = readCenter();
    for (let i = 0; i < 4; i++) expect(Number.isFinite(denseExtreme[i])).to.equal(true);
    expect(denseExtreme[0]).to.be.closeTo(0.1 + (1.0 - 0.1) * 0.85, 2e-3);

    fog.density = 0;
    const zeroExtreme = readCenter();
    for (let i = 0; i < 4; i++) expect(Number.isFinite(zeroExtreme[i])).to.equal(true);
    expect(zeroExtreme[0]).to.be.closeTo(0.1, 1e-3);

    // Orthographic camera: distance is perpendicular to camera plane
    camera.isOrthographic = true;
    camera.orthographicSize = 10;
    camera.entity.transform.setPosition(0, 2, 0);
    camera.entity.transform.lookAt(new Vector3(0, 2, -15));
    planeEntity.transform.setPosition(0, 2, -15);
    planeEntity.transform.setRotation(90, 0, 0);
    planeEntity.transform.setScale(30, 30, 30);
    fog.density = 0.1;
    fog.heightFalloff = 0.2;
    fog.maxOpacity = 1;
    const orthoPixel = readCenter();
    const expectedOrtho = expectedHeightFogFactor(2, 2, 15, 0.1, 0, 0.2, 0, 1);
    expect(orthoPixel[0]).to.be.closeTo(0.1 + (1.0 - 0.1) * expectedOrtho, 2e-3);
  });

  it("evaluates directional FogColorMode.Sky from specular IBL, SH, and warns once on SolidColor fallback", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.colorMode = FogColorMode.Sky;
    fog.density = 10; // saturate fogFactor -> 1.0
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    unlitMaterial.baseColor.set(0, 0, 0, 1);

    // 1. Specular IBL cubemap with distinct -Z (warm) and +Z (cool) faces + tint multiplier
    const cube = createSolidCubeTexture(engine, {
      [TextureCubeFace.PositiveX]: [128, 128, 128, 255],
      [TextureCubeFace.NegativeX]: [128, 128, 128, 255],
      [TextureCubeFace.PositiveY]: [128, 128, 128, 255],
      [TextureCubeFace.NegativeY]: [128, 128, 128, 255],
      [TextureCubeFace.PositiveZ]: [51, 102, 255, 255], // cool blue
      [TextureCubeFace.NegativeZ]: [255, 128, 26, 255] // warm orange
    });
    scene.ambientLight.specularTexture = cube;
    scene.ambientLight.specularIntensity = 1.0;
    fog.color.set(0.5, 1.0, 1.0, 1.0); // tint red channel by 0.5x

    // Looking along -Z -> warm orange tinted by (0.5, 1, 1)
    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));
    planeEntity.transform.setPosition(0, 0, -10);
    planeEntity.transform.setRotation(90, 0, 0);
    const negZPixel = readCenter();

    // Looking along +Z -> cool blue tinted by (0.5, 1, 1)
    camera.entity.transform.lookAt(new Vector3(0, 0, 10));
    planeEntity.transform.setPosition(0, 0, 10);
    planeEntity.transform.setRotation(-90, 0, 0);
    const posZPixel = readCenter();

    // Directionality: -Z is warmer (higher R, lower B) than +Z (lower R, higher B)
    expect(negZPixel[0]).to.be.greaterThan(posZPixel[0] * 2);
    expect(posZPixel[2]).to.be.greaterThan(negZPixel[2] * 3);
    // Tint multiplier verified: red channel stays <= 0.5 despite 1.0 cubemap red
    expect(negZPixel[0]).to.be.lessThan(0.55);

    // 2. SH ambient fallback when specularTexture is removed (verifies per-band A0/A1/A2 radiance deconvolution)
    scene.ambientLight.specularTexture = null;
    cube.destroy();
    const sh = new SphericalHarmonics3();
    // Radiance L(dir) = (0.4, 0.6, 0.8) + (0.3, 0.0, -0.3) * dir.z
    // c0 = L0 / Y0 (Y0 = 0.282095), c2 = L1 / Y10 (Y10 = 0.488603)
    sh.coefficients[0] = 0.4 / 0.282095;
    sh.coefficients[1] = 0.6 / 0.282095;
    sh.coefficients[2] = 0.8 / 0.282095;
    sh.coefficients[6] = 0.3 / 0.488603;
    sh.coefficients[8] = -0.3 / 0.488603;
    scene.ambientLight.diffuseMode = DiffuseMode.SphericalHarmonics;
    scene.ambientLight.diffuseSphericalHarmonics = sh;
    scene.ambientLight.diffuseIntensity = 1.0;
    fog.color.set(1, 0.5, 1, 1);

    // Camera is currently looking along +Z (dir.z = +1) -> exact radiance (0.7, 0.6, 0.5) tinted by (1, 0.5, 1)
    const shPosZPixel = readCenter();
    expect(shPosZPixel[0]).to.be.closeTo(0.7, 1e-2);
    expect(shPosZPixel[1]).to.be.closeTo(0.3, 1e-2);
    expect(shPosZPixel[2]).to.be.closeTo(0.5, 1e-2);

    // Looking along -Z (dir.z = -1) -> exact radiance (0.1, 0.6, 1.1) tinted by (1, 0.5, 1)
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));
    planeEntity.transform.setPosition(0, 0, -10);
    planeEntity.transform.setRotation(90, 0, 0);
    const shNegZPixel = readCenter();
    expect(shNegZPixel[0]).to.be.closeTo(0.1, 1e-2);
    expect(shNegZPixel[1]).to.be.closeTo(0.3, 1e-2);
    expect(shNegZPixel[2]).to.be.closeTo(1.1, 1e-2);

    // 3. SolidColor fallback: graceful ambient color + single deduplicated Logger.warn
    scene.ambientLight.diffuseMode = DiffuseMode.SolidColor;
    scene.ambientLight.diffuseSolidColor.set(0.2, 0.4, 0.6, 1);
    scene.ambientLight.diffuseIntensity = 1.5;
    fog.color.set(1, 1, 0.5, 1);

    const prevLoggerEnabled = Logger.isEnabled;
    Logger.enable();
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});

    const fallback1 = readCenter();
    const fallback2 = readCenter();
    expect(fallback1[0]).to.be.closeTo(0.3, 1e-2);
    expect(fallback1[1]).to.be.closeTo(0.6, 1e-2);
    expect(fallback1[2]).to.be.closeTo(0.45, 1e-2);
    expect(fallback2[0]).to.be.closeTo(fallback1[0], 1e-4);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
    if (!prevLoggerEnabled) Logger.disable();
  });

  it("attenuates Additive transparent materials without fog box washout and blends Sky horizon smoothly", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.density = 0.2;
    fog.baseHeight = 0;
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    fog.color.set(0.8, 0.9, 1.0, 1);
    scene.background.solidColor.set(0.1, 0.2, 0.3, 1);

    // Background with fog enabled (heightFalloff = 0, maxOpacity = 1) saturates to fog.color
    planeEntity.isActive = false;
    const bgPixel = readCenter();
    expect(bgPixel[0]).to.be.closeTo(0.8, 2e-3);
    expect(bgPixel[1]).to.be.closeTo(0.9, 2e-3);
    expect(bgPixel[2]).to.be.closeTo(1.0, 2e-3);
    planeEntity.isActive = true;

    // Additive transparent plane at dist = 10 -> T = exp(-2) ≈ 0.1353
    unlitMaterial.isTransparent = true;
    unlitMaterial.blendMode = BlendMode.Additive;

    // Black additive emitter must add ZERO fog brightening (no glowing quad artifact!)
    unlitMaterial.baseColor.set(0, 0, 0, 1);
    const blackAddPixel = readCenter();
    expect(blackAddPixel[0]).to.be.closeTo(bgPixel[0], 2e-3);
    expect(blackAddPixel[1]).to.be.closeTo(bgPixel[1], 2e-3);
    expect(blackAddPixel[2]).to.be.closeTo(bgPixel[2], 2e-3);

    // Bright additive emitter attenuates by transmittance T = exp(-2), NOT mixed toward fogColor
    unlitMaterial.baseColor.set(1.0, 0.5, 0.0, 1.0);
    const brightAddPixel = readCenter();
    const T = Math.exp(-0.2 * 10);
    expect(brightAddPixel[0]).to.be.closeTo(bgPixel[0] + 1.0 * T, 2e-3);
    expect(brightAddPixel[1]).to.be.closeTo(bgPixel[1] + 0.5 * T, 2e-3);
    expect(brightAddPixel[2]).to.be.closeTo(bgPixel[2], 2e-3);

    // Skybox & SkyProcedural horizon vs zenith height fog
    planeEntity.isActive = false;
    fog.density = 0.05;
    fog.heightFalloff = 0.5;
    fog.baseHeight = 0;
    fog.color.set(0.9, 0.9, 0.9, 1);

    const skyCube = createSolidCubeTexture(engine, {
      [TextureCubeFace.PositiveX]: [26, 51, 102, 255],
      [TextureCubeFace.NegativeX]: [26, 51, 102, 255],
      [TextureCubeFace.PositiveY]: [26, 51, 102, 255],
      [TextureCubeFace.NegativeY]: [26, 51, 102, 255],
      [TextureCubeFace.PositiveZ]: [26, 51, 102, 255],
      [TextureCubeFace.NegativeZ]: [26, 51, 102, 255]
    });
    const skyboxMat = new SkyBoxMaterial(engine);
    skyboxMat.texture = skyCube;
    const skyMesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    scene.background.mode = BackgroundMode.Sky;
    scene.background.sky.mesh = skyMesh;
    scene.background.sky.material = skyboxMat;

    // Horizon (rayDir.y = 0): sky saturates to fog color (0.9)
    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));
    const horizonPixel = readCenter();
    expect(horizonPixel[0]).to.be.closeTo(0.9, 1e-2);

    // Zenith (rayDir.y ≈ 1): opticalDepth = 0.05 / 0.5 = 0.1 -> f = 1 - exp(-0.1) ≈ 0.095 -> stays mostly sky blue
    camera.entity.transform.lookAt(new Vector3(0, 10, -0.01));
    const zenithPixel = readCenter();
    const expectedSkyZenithFactor = 1 - Math.exp(-0.05 / 0.5);
    expect(zenithPixel[0]).to.be.closeTo(
      (26 / 255) * (1 - expectedSkyZenithFactor) + 0.9 * expectedSkyZenithFactor,
      2e-2
    );
    expect(horizonPixel[0]).to.be.greaterThan(zenithPixel[0] * 3);

    // SkyProcedural compiles and applies horizon fog cleanly too
    const procSkyMat = new SkyProceduralMaterial(engine);
    procSkyMat.sunMode = SunMode.None;
    scene.background.sky.material = procSkyMat;
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));
    const procHorizon = readCenter();
    expect(procHorizon[0]).to.be.closeTo(0.9, 1e-2);

    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.sky.material = null;
    scene.background.sky.mesh = null;
    skyboxMat.destroy();
    procSkyMat.destroy();
    skyMesh.destroy();
    skyCube.destroy();
  });

  it("isolates fog per camera via Camera.environmentFlags with zero steady-state macro thrashing", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.density = 0.3;
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    fog.color.set(1, 0, 0, 1);
    unlitMaterial.baseColor.set(0, 0, 1, 1);

    // Second camera with Fog disabled via environmentFlags
    const noFogCamEntity = scene.createRootEntity("NoFogCamera");
    noFogCamEntity.transform.setPosition(0, 0, 0);
    noFogCamEntity.transform.lookAt(new Vector3(0, 0, -10));
    const noFogCamera = noFogCamEntity.addComponent(Camera);
    noFogCamera.environmentFlags = CameraEnvironmentFlags.All & ~CameraEnvironmentFlags.Fog;
    const noFogTex = new Texture2D(engine, size, size, TextureFormat.R32G32B32A32_SFloat, false, false);
    const noFogRT = new RenderTarget(engine, size, size, noFogTex);
    noFogCamera.renderTarget = noFogRT;

    // Warm-up frame (first transition allowed)
    engine.update();

    const foggedOut = new Float32Array(4);
    const cleanOut = new Float32Array(4);
    targetTexture.getPixelBuffer(center, center, 1, 1, 0, foggedOut);
    noFogTex.getPixelBuffer(center, center, 1, 1, 0, cleanOut);

    const expectedFactor = 1 - Math.exp(-0.3 * 10);
    expect(foggedOut[0]).to.be.closeTo(expectedFactor, 2e-3);
    expect(foggedOut[2]).to.be.closeTo(1 - expectedFactor, 2e-3);
    expect(cleanOut[0]).to.be.closeTo(0, 1e-3);
    expect(cleanOut[2]).to.be.closeTo(1, 1e-3);

    // Steady-state multi-camera frames must perform ZERO enableMacro/disableMacro calls on either camera
    const camEnableSpy = vi.spyOn(camera.shaderData, "enableMacro");
    const camDisableSpy = vi.spyOn(camera.shaderData, "disableMacro");
    const noFogEnableSpy = vi.spyOn(noFogCamera.shaderData, "enableMacro");
    const noFogDisableSpy = vi.spyOn(noFogCamera.shaderData, "disableMacro");
    for (let i = 0; i < 5; i++) {
      engine.update();
    }
    expect(camEnableSpy).toHaveBeenCalledTimes(0);
    expect(camDisableSpy).toHaveBeenCalledTimes(0);
    expect(noFogEnableSpy).toHaveBeenCalledTimes(0);
    expect(noFogDisableSpy).toHaveBeenCalledTimes(0);

    camEnableSpy.mockRestore();
    camDisableSpy.mockRestore();
    noFogEnableSpy.mockRestore();
    noFogDisableSpy.mockRestore();
    noFogCamera.renderTarget = null;
    noFogRT.destroy();
    noFogTex.destroy();
    noFogCamEntity.destroy();
  });

  it("applies height fog and additive attenuation cleanly to ParticleRenderer and TrailRenderer", () => {
    resetScene();
    planeEntity.isActive = false;
    camera.enableFrustumCulling = false;
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.density = 0.2;
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    fog.color.set(0.8, 0.8, 0.8, 1);

    let now = performance.now();
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    const step = (dtMs = 50) => {
      now += dtMs;
      engine.update();
    };

    // 1. Normal-blend Particle at (0, 0, -10) facing camera at origin
    const particleEntity = scene.createRootEntity("FogParticle");
    particleEntity.transform.setPosition(0, 0, -10);
    const particleRenderer = particleEntity.addComponent(ParticleRenderer);
    const particleMat = new ParticleMaterial(engine);
    particleMat.baseColor.set(0, 0, 1, 1);
    particleRenderer.setMaterial(particleMat);
    const gen = particleRenderer.generator;
    gen.main.startSpeed.constant = 0;
    gen.main.startSize.constant = 20;
    gen.main.startLifetime.constant = 10;
    gen.emission.rateOverTime.constant = 0;
    gen.emission.shape = null;
    gen.emission.addBurst(new Burst(0, new ParticleCompositeCurve(1)));
    gen.play();

    step(50);
    const particlePixel = new Float32Array(4);
    targetTexture.getPixelBuffer(center, center, 1, 1, 0, particlePixel);
    const expectedFog = 1 - Math.exp(-0.2 * 10);
    expect(particlePixel[0]).to.be.closeTo(0.8 * expectedFog, 2e-2);
    expect(particlePixel[2]).to.be.closeTo(1 - expectedFog + 0.8 * expectedFog, 2e-2);

    // 2. Additive Trail across (0, 0, -10) over fogged background -> adds (0, T, 0) with zero red washout
    particleEntity.isActive = false;
    const trailBgPixel = readCenter();
    const trailEntity = scene.createRootEntity("FogTrail");
    trailEntity.transform.setPosition(-5, 0, -10);
    const trailRenderer = trailEntity.addComponent(TrailRenderer);
    const trailMat = new TrailMaterial(engine);
    trailMat.baseColor.set(0, 1, 0, 1);
    trailMat.blendMode = BlendMode.Additive;
    trailRenderer.setMaterial(trailMat);
    trailRenderer.width = 10;
    trailRenderer.time = 5;

    step(50);
    trailEntity.transform.setPosition(5, 0, -10);
    step(50);
    const trailPixel = new Float32Array(4);
    targetTexture.getPixelBuffer(center, center, 1, 1, 0, trailPixel);
    const expectedTransmittance = Math.exp(-0.2 * 10);
    // Additive green trail adds ZERO red fog washout and green attenuated by exp(-2)
    expect(trailPixel[0] - trailBgPixel[0]).to.be.closeTo(0, 1e-3);
    expect(trailPixel[1] - trailBgPixel[1]).to.be.closeTo(expectedTransmittance, 2e-2);

    // Sky color mode compiles and renders finitely on Particle & Trail too
    fog.colorMode = FogColorMode.Sky;
    particleEntity.isActive = true;
    step(50);
    const skyPixel = new Float32Array(4);
    targetTexture.getPixelBuffer(center, center, 1, 1, 0, skyPixel);
    for (let i = 0; i < 4; i++) expect(Number.isFinite(skyPixel[i])).to.equal(true);

    perfSpy.mockRestore();
    camera.enableFrustumCulling = true;
    particleMat.destroy();
    trailMat.destroy();
    particleEntity.destroy();
    trailEntity.destroy();
  });

  it("applies analytic height fog to BackgroundMode.SolidColor while preserving transparent canvas and BackgroundMode.Texture", () => {
    resetScene();
    planeEntity.isActive = false;
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Height;
    fog.density = 0.05;
    fog.baseHeight = 0;
    fog.heightFalloff = 0.5;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.color.set(0.9, 0.85, 0.75, 1);
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0.1, 0.2, 0.4, 1);

    // 1. Perspective horizon (rayDir.y = 0) saturates to fog.color
    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));
    const horizon = readCenter();
    expect(horizon[0]).to.be.closeTo(0.9, 1e-2);
    expect(horizon[1]).to.be.closeTo(0.85, 1e-2);
    expect(horizon[2]).to.be.closeTo(0.75, 1e-2);
    expect(horizon[3]).to.be.closeTo(1.0, 1e-3);

    // 2. Perspective zenith (rayDir.y ≈ 1) matches closed-form D -> inf limit
    camera.entity.transform.lookAt(new Vector3(0, 10, -0.01));
    const zenith = readCenter();
    const expectedZenithF = 1 - Math.exp(-0.05 / 0.5);
    expect(zenith[0]).to.be.closeTo(0.1 * (1 - expectedZenithF) + 0.9 * expectedZenithF, 2e-2);
    expect(zenith[2]).to.be.closeTo(0.4 * (1 - expectedZenithF) + 0.75 * expectedZenithF, 2e-2);
    expect(horizon[0]).to.be.greaterThan(zenith[0] * 3);

    // 3. Respects depth buffer: foreground opaque geometry is NOT overwritten by SolidColor fog pass
    camera.entity.transform.lookAt(new Vector3(0, 0, -10));
    planeEntity.isActive = true;
    planeEntity.transform.setPosition(0, 0, -2);
    unlitMaterial.baseColor.set(0.0, 0.0, 0.0, 1.0);
    const geomPixel = readCenter();
    const expectedGeomF = expectedHeightFogFactor(0, 0, 2, 0.05, 0, 0.5, 0, 1);
    expect(geomPixel[0]).to.be.closeTo(0.9 * expectedGeomF, 2e-2);
    planeEntity.isActive = false;

    // 4. Transparent canvas (solidColor.a === 0) skips SolidColor fog pass and preserves exact (0, 0, 0, 0)
    scene.background.solidColor.set(0.1, 0.2, 0.4, 0.0);
    const transparentCanvas = readCenter();
    expect(transparentCanvas[0]).to.be.closeTo(0, 1e-4);
    expect(transparentCanvas[1]).to.be.closeTo(0, 1e-4);
    expect(transparentCanvas[2]).to.be.closeTo(0, 1e-4);
    expect(transparentCanvas[3]).to.be.closeTo(0, 1e-4);

    // 5. Camera without Fog flag (~CameraEnvironmentFlags.Fog) keeps exact un-fogged SolidColor
    scene.background.solidColor.set(0.1, 0.2, 0.4, 1.0);
    camera.environmentFlags = CameraEnvironmentFlags.All & ~CameraEnvironmentFlags.Fog;
    const noFogSolid = readCenter();
    expect(noFogSolid[0]).to.be.closeTo(0.1, 1e-3);
    expect(noFogSolid[1]).to.be.closeTo(0.2, 1e-3);
    expect(noFogSolid[2]).to.be.closeTo(0.4, 1e-3);
    camera.environmentFlags = CameraEnvironmentFlags.All;

    // 6. BackgroundMode.Texture remains untouched (2D backdrop/AR feed is not fogged)
    const bgTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8, false, false);
    bgTex.setPixelBuffer(new Uint8Array([25, 204, 51, 255, 25, 204, 51, 255, 25, 204, 51, 255, 25, 204, 51, 255]));
    scene.background.mode = BackgroundMode.Texture;
    scene.background.texture = bgTex;
    const texBgPixel = readCenter();
    expect(texBgPixel[0]).to.be.closeTo(25 / 255, 2e-2);
    expect(texBgPixel[1]).to.be.closeTo(204 / 255, 2e-2);
    expect(texBgPixel[2]).to.be.closeTo(51 / 255, 2e-2);

    // 7. BackgroundMode.Sky missing mesh/material downgrades to SolidColor and still receives analytic fog
    scene.background.texture = null;
    bgTex.destroy();
    scene.background.mode = BackgroundMode.Sky;
    scene.background.sky.material = null;
    scene.background.sky.mesh = null;
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    const downgradedSky = readCenter();
    expect(downgradedSky[0]).to.be.closeTo(0.9, 1e-2);
    warnSpy.mockRestore();

    // 8. Orthographic camera looking upward on SolidColor computes finite analytic height fog
    scene.background.mode = BackgroundMode.SolidColor;
    camera.isOrthographic = true;
    camera.orthographicSize = 10;
    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.lookAt(new Vector3(0, 10, -10));
    const orthoSolid = readCenter();
    const expectedOrthoSolidF = 1 - Math.exp(-0.05 / (0.5 * Math.SQRT1_2));
    expect(orthoSolid[0]).to.be.closeTo(0.1 * (1 - expectedOrthoSolidF) + 0.9 * expectedOrthoSolidF, 2e-2);
    camera.isOrthographic = false;
  });
});
