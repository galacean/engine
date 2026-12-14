import {
  BackgroundMode,
  BlendMode,
  Camera,
  CameraEnvironmentFlags,
  DepthTextureMode,
  DiffuseMode,
  DirectLight,
  FogColorMode,
  FogMode,
  FogVolumetricQuality,
  Layer,
  MeshRenderer,
  PointLight,
  PrimitiveMesh,
  RenderFace,
  RenderTarget,
  ShadowCascadesMode,
  ShadowResolution,
  ShadowType,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { SphericalHarmonics3 } from "@galacean/engine-math";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("Global Full 3D Volumetric Fog (Stage A3)", () => {
  const width = 128;
  const height = 128;

  let engine: WebGLEngine;
  let camera: Camera;
  let targetTexture: Texture2D;
  let renderTarget: RenderTarget;
  let sunEntity: ReturnType<WebGLEngine["sceneManager"]["activeScene"]["createRootEntity"]>;
  let sunLight: DirectLight;
  let wallEntity: ReturnType<WebGLEngine["sceneManager"]["activeScene"]["createRootEntity"]>;
  let wallMat: UnlitMaterial;

  function readRegionMean(
    cx: number,
    cy: number,
    halfSize: number,
    tex: Texture2D = targetTexture
  ): [number, number, number] {
    engine.update();
    const side = halfSize * 2 + 1;
    const buf = new Float32Array(side * side * 4);
    tex.getPixelBuffer(cx - halfSize, cy - halfSize, side, side, 0, buf);
    let r = 0;
    let g = 0;
    let b = 0;
    const count = side * side;
    for (let i = 0; i < count; i++) {
      r += buf[i * 4];
      g += buf[i * 4 + 1];
      b += buf[i * 4 + 2];
    }
    return [r / count, g / count, b / count];
  }

  function resetScene(): void {
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    fog.density = 0.03;
    fog.baseHeight = 0;
    fog.heightFalloff = 0;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.colorMode = FogColorMode.Constant;
    fog.color.set(1, 1, 1, 1);
    fog.volumetricQuality = FogVolumetricQuality.High;
    fog.volumetricMaxDistance = 20;
    fog.scatteringIntensity = 1;
    fog.scatteringAnisotropy = 0.5;
    fog.scatteringAlbedo.set(1, 1, 1, 1);

    scene.ambientLight.diffuseMode = DiffuseMode.SolidColor;
    scene.ambientLight.diffuseSolidColor.set(0.3, 0.3, 0.3, 1);
    scene.ambientLight.diffuseIntensity = 1.0;
    scene.ambientLight.specularTexture = null;

    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0, 0, 0, 1);
    scene.castShadows = true;
    scene.shadowDistance = 80;
    scene.shadowFadeBorder = 0;
    scene.shadowCascades = ShadowCascadesMode.NoCascades;
    scene.shadowResolution = ShadowResolution.Medium;

    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.lookAt(new Vector3(0, 0, -1));
    camera.nearClipPlane = 0.1;
    camera.farClipPlane = 200;
    camera.fieldOfView = 60;
    camera.isOrthographic = false;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    camera.environmentFlags = CameraEnvironmentFlags.All;
    camera.cullingMask = Layer.Everything;
    camera.enablePostProcess = false;
    camera.enableHDR = true;

    sunEntity.isActive = true;
    sunEntity.transform.setPosition(0, 0, 0);
    sunEntity.transform.lookAt(new Vector3(-1, 0, 0));
    sunLight.color.set(1, 1, 1, 1);
    sunLight.shadowType = ShadowType.Hard;
    sunLight.shadowStrength = 1;
    sunLight.volumetricScatteringIntensity = 0;

    wallEntity.isActive = true;
    wallEntity.transform.setPosition(0, 0, -30);
    wallEntity.transform.setRotation(90, 0, 0);
    wallEntity.transform.setScale(140, 1, 140);
    wallMat.baseColor.set(1, 0, 0, 1);
  }

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const camEntity = scene.createRootEntity("Camera");
    camera = camEntity.addComponent(Camera);
    camera.aspectRatio = 1;

    targetTexture = new Texture2D(engine, width, height, TextureFormat.R32G32B32A32_SFloat, false, false);
    renderTarget = new RenderTarget(engine, width, height, targetTexture, TextureFormat.Depth24, 1);
    camera.renderTarget = renderTarget;

    sunEntity = scene.createRootEntity("Sun");
    sunLight = sunEntity.addComponent(DirectLight);

    wallEntity = scene.createRootEntity("Wall");
    const wallRenderer = wallEntity.addComponent(MeshRenderer);
    wallRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    wallMat = new UnlitMaterial(engine);
    wallMat.renderFace = RenderFace.Double;
    wallRenderer.setMaterial(wallMat);
    wallRenderer.castShadows = false;
  });

  afterAll(() => {
    renderTarget.destroy(true);
    engine.destroy();
  });

  it("applies exact 3D transmittance & ambient/sky in-scattering with zero double-fogging across volumetricMaxDistance", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.High;
    fog.density = 0.03;
    fog.heightFalloff = 0;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.colorMode = FogColorMode.Constant;
    fog.color.set(0.2, 0.5, 0.9, 1);
    fog.volumetricMaxDistance = 20;
    sunLight.volumetricScatteringIntensity = 0;

    // Bright red unlit wall tested inside (14m), straddling (19.5m / 20.5m), and far beyond (40m) volumetricMaxDistance
    wallMat.baseColor.set(1, 0, 0, 1);

    for (const dist of [14, 19.5, 20.5, 40]) {
      wallEntity.transform.setPosition(0, 0, -dist);
      const px = readRegionMean(64, 64, 2);
      const f = 1 - Math.exp(-0.03 * dist);
      const expR = 1 * (1 - f) + 0.2 * f;
      const expG = 0 * (1 - f) + 0.5 * f;
      const expB = 0 * (1 - f) + 0.9 * f;

      expect(Math.abs(px[0] - expR)).toBeLessThan(0.025);
      expect(Math.abs(px[1] - expG)).toBeLessThan(0.025);
      expect(Math.abs(px[2] - expB)).toBeLessThan(0.025);
    }

    // Verify FogColorMode.Sky with directional SH9 dipole matches analytic directional sky radiance in 3D Volumetric mode
    const sh = new SphericalHarmonics3();
    // Radiance L(dir) = 0.4 - 0.3 * dir.z => looking along -Z yields exact radiance 0.7
    sh.coefficients[0] = 0.4 / 0.282095;
    sh.coefficients[1] = 0.4 / 0.282095;
    sh.coefficients[2] = 0.4 / 0.282095;
    sh.coefficients[6] = -0.3 / 0.488603;
    sh.coefficients[7] = -0.3 / 0.488603;
    sh.coefficients[8] = -0.3 / 0.488603;
    scene.ambientLight.diffuseMode = DiffuseMode.SphericalHarmonics;
    scene.ambientLight.diffuseSphericalHarmonics = sh;
    scene.ambientLight.diffuseIntensity = 1.0;

    fog.colorMode = FogColorMode.Sky;
    fog.color.set(1, 1, 1, 1);
    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -15);
    const skyPx = readRegionMean(64, 64, 2);
    const f15 = 1 - Math.exp(-0.03 * 15);
    const expectedSkyFog = 0.7 * f15;
    expect(Math.abs(skyPx[0] - expectedSkyFog)).toBeLessThan(0.03);
  });

  it("integrates PointLight equi-angular scattering smoothly inside global 3D volumetric fog", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.density = 0.04;
    fog.maxOpacity = 1;
    fog.color.set(0, 0, 0, 1);
    fog.volumetricMaxDistance = 40;
    wallMat.baseColor.set(0, 0, 0, 1);

    const ptEntity = scene.createRootEntity("EquiAngularPoint");
    ptEntity.transform.setPosition(0, 0, -12);
    const pt = ptEntity.addComponent(PointLight);
    pt.color.set(1, 0.7, 0.2, 1);
    pt.distance = 8;
    pt.volumetricScatteringIntensity = 8.0;

    try {
      const center = readRegionMean(64, 64, 2);
      const edge = readRegionMean(18, 64, 2);
      expect(center[0]).toBeGreaterThan(0.25);
      expect(center[0]).toBeGreaterThan(edge[0] * 3.0);

      pt.volumetricScatteringIntensity = 0;
      const off = readRegionMean(64, 64, 2);
      expect(off[0]).toBeLessThan(0.02);
    } finally {
      ptEntity.destroy();
    }
  });

  it("fogs transparent meshes and additive particles proportionally by depth in global 3D Volumetric fog", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.density = 0.04;
    fog.maxOpacity = 1;
    fog.color.set(0.2, 0.3, 0.5, 1);
    fog.volumetricMaxDistance = 40;
    sunLight.volumetricScatteringIntensity = 2.0;

    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    const quadEntity = scene.createRootEntity("TransQuad");
    quadEntity.transform.setRotation(90, 0, 0);
    quadEntity.transform.setScale(10, 1, 10);
    const quadRenderer = quadEntity.addComponent(MeshRenderer);
    quadRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const quadMat = new UnlitMaterial(engine);
    quadMat.isTransparent = true;
    quadMat.blendMode = BlendMode.Normal;
    quadMat.renderFace = RenderFace.Double;
    quadMat.baseColor.set(0, 0, 0, 1);
    quadRenderer.setMaterial(quadMat);
    quadRenderer.castShadows = false;

    try {
      // Closer transparent quad receives proportionally less global fog + sunbeam than farther quad
      quadEntity.transform.setPosition(0, 0, -8);
      const nearTrans = readRegionMean(64, 64, 2);
      quadEntity.transform.setPosition(0, 0, -20);
      const farTrans = readRegionMean(64, 64, 2);
      expect(nearTrans[0]).toBeGreaterThan(0.08);
      expect(farTrans[0]).toBeGreaterThan(nearTrans[0] * 1.6);

      // Additive transparent quad is attenuated by transmittance only, never adds fog tint
      sunLight.volumetricScatteringIntensity = 0;
      fog.color.set(0, 0.6, 0.9, 1);
      quadMat.blendMode = BlendMode.Additive;
      quadMat.baseColor.set(1, 0, 0, 1);
      quadEntity.transform.setPosition(0, 0, -15);
      quadEntity.isActive = false;
      const bgOnly = readRegionMean(64, 64, 2);
      quadEntity.isActive = true;
      const withAdd = readRegionMean(64, 64, 2);
      const addedR = withAdd[0] - bgOnly[0];
      const addedG = withAdd[1] - bgOnly[1];
      const expectedT = Math.exp(-0.04 * 15);
      expect(Math.abs(addedR - expectedT)).toBeLessThan(0.04);
      expect(Math.abs(addedG)).toBeLessThan(0.02);
    } finally {
      quadEntity.destroy();
    }
  });

  it("carves 3D crepuscular god rays through SCENE_CLOUD_SHADOW gaps without requiring CSM shadows", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    scene.castShadows = false;
    sunLight.shadowType = ShadowType.None;
    sunLight.color.set(1, 0.85, 0.55, 1);
    sunLight.volumetricScatteringIntensity = 2.5;
    sunEntity.transform.setPosition(0, 10, 0);
    sunEntity.transform.lookAt(new Vector3(0, 0, -2));

    wallMat.baseColor.set(0, 0, 0, 1);
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.High;
    fog.density = 0.08;
    fog.heightFalloff = 0;
    fog.startDistance = 0;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 40;
    fog.scatteringIntensity = 2.0;
    fog.scatteringAnisotropy = 0.2;
    fog.scatteringAlbedo.set(1, 0.9, 0.7, 1);

    const N = 64;
    const pixels = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = (x + 0.5) / N;
        const v = (y + 0.5) / N;
        const dx = u + v - 1.0;
        const cloudAlpha = dx > 0.0 ? 255 : 0;
        const idx = (y * N + x) * 4;
        pixels[idx] = 255;
        pixels[idx + 1] = 255;
        pixels[idx + 2] = 255;
        pixels[idx + 3] = cloudAlpha;
      }
    }
    const cloudCache = new Texture2D(engine, N, N, TextureFormat.R8G8B8A8, false, false);
    cloudCache.setPixelBuffer(pixels);
    cloudCache.wrapModeU = TextureWrapMode.Clamp;
    cloudCache.wrapModeV = TextureWrapMode.Clamp;
    cloudCache.filterMode = TextureFilterMode.Bilinear;

    const camShaderData = camera.shaderData;
    const sunToLight = new Vector3(-sunLight.direction.x, -sunLight.direction.y, -sunLight.direction.z).normalize();
    try {
      camShaderData.enableMacro("SCENE_CLOUD_SHADOW");
      camShaderData.setTexture("scene_CloudDirectionCache", cloudCache);
      camShaderData.setVector4("scene_CloudShadowOrigin", new Vector4(0, 0, 0, 0.95));
      camShaderData.setVector4("scene_CloudShadowSunDir", new Vector4(sunToLight.x, sunToLight.y, sunToLight.z, 1 / N));
      camShaderData.setVector4("scene_CloudLayerParams", new Vector4(6371000, 20, 10, 1));

      const sunlitGap = readRegionMean(24, 64, 2);
      const cloudShadowed = readRegionMean(104, 64, 2);

      expect(sunlitGap[0]).toBeGreaterThan(0.35);
      expect(cloudShadowed[0]).toBeLessThan(sunlitGap[0] * 0.25);

      camShaderData.disableMacro("SCENE_CLOUD_SHADOW");
      const disabledSample = readRegionMean(24, 64, 2);
      expect(disabledSample[0]).toBeLessThan(0.02);
    } finally {
      camShaderData.disableMacro("SCENE_CLOUD_SHADOW");
      camShaderData.setTexture("scene_CloudDirectionCache", null);
      cloudCache.destroy();
    }
  });
});
