import {
  BackgroundMode,
  Camera,
  CameraEnvironmentFlags,
  DepthTextureMode,
  DirectLight,
  Engine,
  FogMode,
  FogVolumetricQuality,
  Logger,
  MeshRenderer,
  PointLight,
  PrimitiveMesh,
  RenderFace,
  RenderTarget,
  ShadowCascadesMode,
  ShadowResolution,
  ShadowType,
  SpotLight,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

function cornetteShanksPhase(cosTheta: number, g: number): number {
  const g2 = g * g;
  const num = 1.5 * (1 - g2) * (1 + cosTheta * cosTheta);
  const base = Math.max(1 + g2 - 2 * g * cosTheta, 1e-4);
  const den = (2 + g2) * base * Math.sqrt(base);
  return num / den;
}

describe("Physical Volumetric Light Shafts (Stage A2)", () => {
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

  function readPixel(x: number, y: number, tex: Texture2D = targetTexture): Float32Array {
    engine.update();
    const out = new Float32Array(4);
    tex.getPixelBuffer(x, y, 1, 1, 0, out);
    return out;
  }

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
    fog.density = 0.02;
    fog.baseHeight = 0;
    fog.heightFalloff = 0;
    fog.startDistance = 0;
    fog.maxOpacity = 0;
    fog.color.set(1, 1, 1, 1);
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.volumetricMaxDistance = 80;
    fog.scatteringIntensity = 1;
    fog.scatteringAnisotropy = 0.55;
    fog.scatteringAlbedo.set(1, 1, 1, 1);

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
    camera.enablePostProcess = false;
    camera.enableHDR = true;

    sunEntity.isActive = true;
    sunEntity.transform.setPosition(0, 0, 0);
    sunEntity.transform.lookAt(new Vector3(-1, 0, 0));
    sunLight.color.set(1, 1, 1, 1);
    sunLight.shadowType = ShadowType.SoftLow;
    sunLight.shadowStrength = 1;
    sunLight.volumetricScatteringIntensity = 0;

    wallEntity.isActive = true;
    wallEntity.transform.setPosition(0, 0, -20);
    wallEntity.transform.setRotation(90, 0, 0);
    wallEntity.transform.setScale(120, 1, 120);
    wallMat.baseColor.set(0, 0, 0, 1);
  }

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    engine = await WebGLEngine.create({ canvas });
    engine.canvas.resizeByClientSize?.();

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

  it("enforces defaults, clamping, and zero-cost lazy initialization when volumetric mode is unused", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    const baseShaderRef = Engine._builtinShaders.fogVolumetric._getReferCount();

    // Defaults
    expect(fog.volumetricQuality).toBe(FogVolumetricQuality.Medium);
    expect(fog.volumetricMaxDistance).toBe(80);
    expect(fog.scatteringIntensity).toBe(1);
    expect(fog.scatteringAnisotropy).toBeCloseTo(0.55, 5);
    expect(sunLight.volumetricScatteringIntensity).toBe(0);

    const tmpSpot = scene.createRootEntity("TmpSpot");
    const spot = tmpSpot.addComponent(SpotLight);
    const pt = tmpSpot.addComponent(PointLight);
    expect(spot.volumetricScatteringIntensity).toBe(0);
    expect(pt.volumetricScatteringIntensity).toBe(0);
    tmpSpot.destroy();

    // Safe clamping
    fog.scatteringAnisotropy = 0.99;
    expect(fog.scatteringAnisotropy).toBeCloseTo(0.92, 5);
    fog.scatteringAnisotropy = -2;
    expect(fog.scatteringAnisotropy).toBeCloseTo(-0.85, 5);
    fog.scatteringAnisotropy = Number.NaN;
    expect(fog.scatteringAnisotropy).toBe(0);
    fog.volumetricMaxDistance = -10;
    expect(fog.volumetricMaxDistance).toBe(0);
    fog.scatteringIntensity = -5;
    expect(fog.scatteringIntensity).toBe(0);
    sunLight.volumetricScatteringIntensity = -3;
    expect(sunLight.volumetricScatteringIntensity).toBe(0);

    // Zero-cost lazy init while in FogMode.None and FogMode.Height
    resetScene();
    fog.mode = FogMode.Height;
    engine.update();
    expect((camera._renderPipeline as any)._fogVolumetricPass).toBeNull();
    expect(Engine._builtinShaders.fogVolumetric._getReferCount()).toBe(baseShaderRef);
  });

  it("conserves energy in the Volumetric White Furnace across g values and step counts (Medium 16 vs High 32)", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.density = 0.04;
    fog.heightFalloff = 0;
    fog.startDistance = 0;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 80;
    fog.scatteringIntensity = 1;
    fog.scatteringAlbedo.set(1, 1, 1, 1);

    // Wall at dist = 20m (< 0.85 * 80m so farFade == 1.0 everywhere)
    wallEntity.transform.setPosition(0, 0, -20);
    sunLight.volumetricScatteringIntensity = 1;
    sunLight.color.set(1, 1, 1, 1);

    // Perpendicular sun: dir = (-1, 0, 0) => toSun = (+1, 0, 0), center ray = (0, 0, -1) => cosTheta = 0
    sunEntity.transform.lookAt(new Vector3(-1, 0, 0));

    const slabIntegral = 1 - Math.exp(-0.04 * 20);
    const cases: Array<{ g: number; sunLook: Vector3; cosTheta: number }> = [
      { g: 0.0, sunLook: new Vector3(-1, 0, 0), cosTheta: 0.0 },
      { g: 0.55, sunLook: new Vector3(-1, 0, 0), cosTheta: 0.0 },
      { g: 0.55, sunLook: new Vector3(0, 0, 1), cosTheta: 1.0 },
      { g: 0.85, sunLook: new Vector3(-0.7071, 0, 0.7071), cosTheta: 0.7071 }
    ];

    for (const c of cases) {
      sunEntity.transform.lookAt(c.sunLook);
      fog.scatteringAnisotropy = c.g;
      const expected = cornetteShanksPhase(c.cosTheta, c.g) * slabIntegral;

      fog.volumetricQuality = FogVolumetricQuality.Medium;
      const medMean = readRegionMean(64, 64, 2);

      fog.volumetricQuality = FogVolumetricQuality.High;
      const highMean = readRegionMean(64, 64, 2);

      // Both 16-step Medium and 32-step High match analytic RTE within 5%
      expect(Math.abs(medMean[0] - expected) / expected).toBeLessThan(0.05);
      expect(Math.abs(highMean[0] - expected) / expected).toBeLessThan(0.05);
      // Step-count invariance between Medium and High (< 2%)
      expect(Math.abs(medMean[0] - highMean[0]) / expected).toBeLessThan(0.02);
    }
  });

  it("carves true 3D shadow-blocked shafts at 90-degree side lighting with exact vertical orientation and without PostProcess", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.High;
    fog.density = 0.05;
    fog.heightFalloff = 0;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 60;
    fog.scatteringIntensity = 1.5;
    fog.scatteringAnisotropy = 0.2;

    // 90-degree side light from +X toward -X (impossible for 2D screen-space god-rays!)
    sunEntity.transform.lookAt(new Vector3(-1, 0, 0));
    sunLight.volumetricScatteringIntensity = 1.0;
    sunLight.shadowType = ShadowType.Hard;
    wallEntity.transform.setPosition(0, 0, -30);

    // Blocker casts shadow across the UPPER half of the view frustum (y in [1.5, 16], z in [-28, -2])
    const blocker = scene.createRootEntity("UpperBlocker");
    blocker.transform.setPosition(10, 9, -15);
    const blockerRenderer = blocker.addComponent(MeshRenderer);
    blockerRenderer.mesh = PrimitiveMesh.createCuboid(engine, 2, 15, 28);
    blockerRenderer.setMaterial(wallMat);
    blockerRenderer.castShadows = true;

    expect(camera.enablePostProcess).toBe(false);

    // Note: in FBO with flipProjection=true, row y=0 is v_uv.y=0 (TOP, world +Y),
    // and row y=height-1 is v_uv.y=1 (BOTTOM, world -Y).
    const upperShadowed = readRegionMean(64, 24, 3);
    const lowerLit = readRegionMean(64, 104, 3);

    expect(lowerLit[0]).toBeGreaterThan(0.3);
    expect(upperShadowed[0]).toBeLessThan(lowerLit[0] * 0.4);

    // Combine with height fog (maxOpacity = 1): distant fog + volumetric shafts coexist cleanly
    fog.maxOpacity = 1;
    fog.color.set(0.1, 0.2, 0.4, 1);
    const upperWithFog = readRegionMean(64, 24, 3);
    const lowerWithFog = readRegionMean(64, 104, 3);
    expect(upperWithFog[2]).toBeGreaterThan(0.25); // Blue height fog on shadowed background
    expect(lowerWithFog[0]).toBeGreaterThan(upperWithFog[0] + 0.25); // Shaft adds bright scatter on top

    blocker.destroy();
  });

  it("renders analytic 3D SpotLight cones and PointLight halos and produces zero scatter when intensity is 0", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.High;
    fog.density = 0.05;
    fog.heightFalloff = 0;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 50;
    fog.scatteringAnisotropy = 0.3;

    // Directional volumetric disabled; only local lights active (forces RGBA16F path)
    sunLight.volumetricScatteringIntensity = 0;
    wallEntity.transform.setPosition(0, 0, -25);

    // Cyan SpotLight on LEFT side (x = -4, y = 4, z = -12) pointing straight down (-Y)
    // (Use setRotation(-90, 0, 0) rather than lookAt straight down to avoid worldUp=(0,1,0) singularity)
    const spotEntity = scene.createRootEntity("SpotLight");
    spotEntity.transform.setPosition(-4, 4, -12);
    spotEntity.transform.setRotation(-90, 0, 0);
    const spot = spotEntity.addComponent(SpotLight);
    spot.color.set(0, 1, 1, 1);
    spot.distance = 16;
    spot.angle = 0.25;
    spot.penumbra = 0.1;
    spot.volumetricScatteringIntensity = 30;

    // Warm orange PointLight on RIGHT side (x = +4.5, y = 0, z = -12)
    const pointEntity = scene.createRootEntity("PointLight");
    pointEntity.transform.setPosition(4.5, 0, -12);
    const point = pointEntity.addComponent(PointLight);
    point.color.set(1, 0.4, 0, 1);
    point.distance = 4.5;
    point.volumetricScatteringIntensity = 18;

    try {
      // Left pixel intersects cyan spotlight cone; center misses both; right intersects orange point light sphere
      const leftSpot = readRegionMean(28, 64, 2);
      const centerEmpty = readRegionMean(64, 64, 2);
      const rightPoint = readRegionMean(100, 64, 2);

      expect(leftSpot[1]).toBeGreaterThan(0.05);
      expect(leftSpot[2]).toBeGreaterThan(0.05);
      expect(leftSpot[0]).toBeLessThan(0.005);

      expect(centerEmpty[0]).toBeLessThan(0.005);
      expect(centerEmpty[1]).toBeLessThan(0.005);
      expect(centerEmpty[2]).toBeLessThan(0.005);

      expect(rightPoint[0]).toBeGreaterThan(0.04);
      expect(rightPoint[1]).toBeGreaterThan(0.015);
      expect(rightPoint[2]).toBeLessThan(0.005);

      // Zeroing local intensities eliminates scatter completely without warnings
      const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
      spot.volumetricScatteringIntensity = 0;
      point.volumetricScatteringIntensity = 0;
      const leftOff = readPixel(28, 64);
      const rightOff = readPixel(100, 64);
      expect(leftOff[1]).toBeCloseTo(0, 4);
      expect(rightOff[0]).toBeCloseTo(0, 4);
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    } finally {
      spotEntity.destroy();
      pointEntity.destroy();
    }
  });

  it("renders Low-tier 2D radial god-rays with zero shadows and zero depth prepass, fading out behind the camera", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Low;
    fog.density = 0.05;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 80;
    fog.scatteringIntensity = 2.0;
    fog.scatteringAnisotropy = 0.6;

    // Explicitly no shadow map and no depth prepass!
    scene.castShadows = false;
    camera.depthTextureMode = DepthTextureMode.None;
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(1, 1, 1, 1);

    // Sun directly in front of camera (light shines +Z toward camera => sun is along -Z)
    sunEntity.transform.lookAt(new Vector3(0, 0, 1));
    sunLight.color.set(1, 0.8, 0.5, 1);
    sunLight.volumetricScatteringIntensity = 2.0;

    // Place a dark foreground pillar to the LEFT of the visible sun disk (x = -2.2, width = 2.4 => u in [0.21, 0.41])
    // leaving the center sun disk (u = 0.5) bright so radial shafts stream across the dark pillar
    wallEntity.transform.setPosition(-2.2, 0, -10);
    wallEntity.transform.setRotation(90, 0, 0);
    wallEntity.transform.setScale(2.4, 1, 8);
    wallMat.baseColor.set(0, 0, 0, 1);

    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    const litBoxEdge = readRegionMean(44, 64, 2);
    expect(litBoxEdge[0]).toBeGreaterThan(0.05);
    expect(litBoxEdge[0]).toBeGreaterThan(litBoxEdge[2]); // Warm sun tint preserved
    expect(warnSpy).not.toHaveBeenCalled();

    // Turn sun behind camera (light shines -Z away from camera => toSun = +Z, opposite cameraForward)
    sunEntity.transform.lookAt(new Vector3(0, 0, -1));
    const behindBox = readRegionMean(44, 64, 2);
    expect(behindBox[0]).toBeCloseTo(0, 4);
    warnSpy.mockRestore();
  });

  it("emits deduplicated precondition warnings without mutating public state, isolates multi-camera flags, and has zero steady-state macro churn", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.density = 0.04;
    fog.maxOpacity = 0;

    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});

    // 1. Legal empty combination (all lights = 0, depthTextureMode = None): silent skip, zero warnings
    camera.depthTextureMode = DepthTextureMode.None;
    sunLight.volumetricScatteringIntensity = 0;
    engine.update();
    expect(warnSpy).not.toHaveBeenCalled();

    // 2. Missing DepthTextureMode.PrePass in Medium: deduplicated warn once, never mutates depthTextureMode
    sunLight.volumetricScatteringIntensity = 1.0;
    engine.update();
    engine.update();
    engine.update();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(camera.depthTextureMode).toBe(DepthTextureMode.None);
    expect(fog.volumetricQuality).toBe(FogVolumetricQuality.Medium);

    // 3. Enable PrePass, disable shadows: deduplicated warn once, never downgrades quality or mutates castShadows
    warnSpy.mockClear();
    camera.depthTextureMode = DepthTextureMode.PrePass;
    scene.castShadows = false;
    engine.update();
    engine.update();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(scene.castShadows).toBe(false);
    expect(fog.volumetricQuality).toBe(FogVolumetricQuality.Medium);

    // 4. Restore shadows: steady-state renders cleanly with 0 macro flips and multi-camera isolation
    warnSpy.mockClear();
    scene.castShadows = true;
    sunLight.shadowType = ShadowType.SoftLow;
    engine.update(); // Warm up steady state

    const volPass = (camera._renderPipeline as any)._fogVolumetricPass;
    expect(volPass).not.toBeNull();
    const enableSpy = vi.spyOn(volPass._material.shaderData, "enableMacro");
    const disableSpy = vi.spyOn(volPass._material.shaderData, "disableMacro");

    const noFogCamEntity = scene.createRootEntity("NoFogCamera");
    const noFogCam = noFogCamEntity.addComponent(Camera);
    noFogCam.aspectRatio = 1;
    noFogCam.fieldOfView = 60;
    noFogCam.depthTextureMode = DepthTextureMode.PrePass;
    noFogCam.environmentFlags = CameraEnvironmentFlags.None;
    noFogCam.enableHDR = true;
    const noFogTex = new Texture2D(engine, width, height, TextureFormat.R32G32B32A32_SFloat, false, false);
    const noFogRT = new RenderTarget(engine, width, height, noFogTex, TextureFormat.Depth24, 1);
    noFogCam.renderTarget = noFogRT;

    for (let i = 0; i < 5; i++) {
      engine.update();
    }

    expect(enableSpy).not.toHaveBeenCalled();
    expect(disableSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();

    const fogCamPx = readRegionMean(64, 64, 2, targetTexture);
    const noFogPx = readRegionMean(64, 64, 2, noFogTex);
    const expectedCenter = cornetteShanksPhase(0, 0.55) * (1 - Math.exp(-0.04 * 20));
    expect(Math.abs(fogCamPx[0] - expectedCenter) / expectedCenter).toBeLessThan(0.05);
    expect(noFogPx[0]).toBeCloseTo(0, 4);

    enableSpy.mockRestore();
    disableSpy.mockRestore();
    warnSpy.mockRestore();
    noFogRT.destroy(true);
    noFogCamEntity.destroy();
  });

  it("supports FourCascades CSM incremental stepping and orthographic cameras accurately", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.High;
    fog.density = 0.04;
    fog.heightFalloff = 0;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 80;
    fog.scatteringAnisotropy = 0.3;

    // Enable 4-cascade CSM
    scene.shadowCascades = ShadowCascadesMode.FourCascades;
    sunEntity.transform.lookAt(new Vector3(-1, 0, 0));
    sunLight.volumetricScatteringIntensity = 1;
    sunLight.shadowType = ShadowType.Hard;
    wallEntity.transform.setPosition(0, 0, -30);

    const blocker = scene.createRootEntity("CascadeBlocker");
    blocker.transform.setPosition(10, 9, -15);
    const blockerRenderer = blocker.addComponent(MeshRenderer);
    blockerRenderer.mesh = PrimitiveMesh.createCuboid(engine, 2, 15, 28);
    blockerRenderer.setMaterial(wallMat);
    blockerRenderer.castShadows = true;

    try {
      const upperShadowed = readRegionMean(64, 24, 3);
      const lowerLit = readRegionMean(64, 104, 3);
      expect(lowerLit[0]).toBeGreaterThan(0.2);
      expect(upperShadowed[0]).toBeLessThan(lowerLit[0] * 0.45);

      // Switch to orthographic camera (unobstructed wall at dist = 20m)
      blocker.isActive = false;
      scene.shadowCascades = ShadowCascadesMode.NoCascades;
      wallEntity.transform.setPosition(0, 0, -20);
      camera.isOrthographic = true;
      camera.orthographicSize = 10;
      const expectedOrtho = cornetteShanksPhase(0, 0.3) * (1 - Math.exp(-0.04 * 20));
      const orthoMean = readRegionMean(64, 64, 2);
      expect(Math.abs(orthoMean[0] - expectedOrtho) / expectedOrtho).toBeLessThan(0.06);
    } finally {
      blocker.destroy();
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

    // Build a 64x64 hemi-octahedron cloud direction cache: clear gap for relDir.x < 0, dense cloud for relDir.x > 0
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
