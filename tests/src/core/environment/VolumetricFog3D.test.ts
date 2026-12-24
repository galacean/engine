import {
  BackgroundMode,
  BlendMode,
  Camera,
  CameraClearFlags,
  CameraEnvironmentFlags,
  DepthTextureMode,
  DiffuseMode,
  DirectLight,
  FogColorMode,
  FogMode,
  FogVolumetricQuality,
  Layer,
  Logger,
  Material,
  MeshRenderer,
  MSAASamples,
  PointLight,
  PrimitiveMesh,
  RenderBufferStoreAction,
  RenderFace,
  RenderTarget,
  Shader,
  ShadowCascadesMode,
  ShadowResolution,
  ShadowType,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { SphericalHarmonics3 } from "@galacean/engine-math";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("Global 3D Volumetric Fog", () => {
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
    scene.ambientOcclusion.enabled = false;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    camera.opaqueTextureEnabled = false;
    camera.renderTarget = renderTarget;
    camera.viewport.set(0, 0, 1, 1);
    camera.clearFlags = CameraClearFlags.All;
    camera.msaaSamples = MSAASamples.None;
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
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });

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

  it("supports DepthTextureMode.CopyAfterOpaque, PrePass, None, and SAO precedence for Medium/High/Low volumetric fog", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    const pipeline = camera._renderPipeline as any;
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});

    fog.mode = FogMode.Volumetric;
    fog.density = 0.04;
    fog.maxOpacity = 0;
    fog.volumetricMaxDistance = 40;
    fog.scatteringIntensity = 1.0;
    fog.scatteringAnisotropy = 0.5;
    sunLight.volumetricScatteringIntensity = 1.5;
    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -25);

    try {
      for (const quality of [FogVolumetricQuality.Medium, FogVolumetricQuality.High]) {
        fog.volumetricQuality = quality;
        scene.ambientOcclusion.enabled = false;

        // 1. PrePass baseline (SAO off)
        camera.depthTextureMode = DepthTextureMode.PrePass;
        const prePassMean = readRegionMean(64, 64, 2);
        expect(prePassMean[0]).toBeGreaterThan(0.25);
        expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();
        expect(pipeline._copyDepthTarget).toBeNull();

        // 2. CopyAfterOpaque (SAO off): matches PrePass without running DepthOnlyPass
        camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
        const copyMean = readRegionMean(64, 64, 2);
        expect(copyMean[0]).toBeGreaterThan(0.25);
        expect(Math.abs(copyMean[0] - prePassMean[0]) / prePassMean[0]).toBeLessThan(0.03);
        expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
        expect(pipeline._copyDepthTarget).not.toBeNull();

        // 3. CopyAfterOpaque + SAO on: SAO forces PrePass precedence and frees copyDepthTarget
        scene.ambientOcclusion.enabled = true;
        const copyWithSaoMean = readRegionMean(64, 64, 2);
        expect(copyWithSaoMean[0]).toBeGreaterThan(0.25);
        expect(Math.abs(copyWithSaoMean[0] - prePassMean[0]) / prePassMean[0]).toBeLessThan(0.03);
        expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();
        expect(pipeline._copyDepthTarget).toBeNull();

        // 4. Turn SAO back off while keeping CopyAfterOpaque: cleanly resumes CopyAfterOpaque
        scene.ambientOcclusion.enabled = false;
        const copyResumedMean = readRegionMean(64, 64, 2);
        expect(Math.abs(copyResumedMean[0] - prePassMean[0]) / prePassMean[0]).toBeLessThan(0.03);
        expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
        expect(pipeline._copyDepthTarget).not.toBeNull();

        // 5. None + SAO off: skips volumetric pass cleanly (must NOT sample stale prior frame depth)
        camera.depthTextureMode = DepthTextureMode.None;
        const noneMean = readRegionMean(64, 64, 2);
        expect(noneMean[0]).toBeCloseTo(0, 4);
        expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
        expect(pipeline._copyDepthTarget).toBeNull();
        expect(pipeline._fogVolumetricPass._rtA).toBeNull();

        // 6. None + SAO on: SAO forces PrePass so volumetric renders
        scene.ambientOcclusion.enabled = true;
        const noneWithSaoMean = readRegionMean(64, 64, 2);
        expect(Math.abs(noneWithSaoMean[0] - prePassMean[0]) / prePassMean[0]).toBeLessThan(0.03);
        expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();
      }

      // 7. CopyAfterOpaque on a render target without a depth buffer: degrades to A1 analytic fog without missing near fog
      scene.ambientOcclusion.enabled = false;
      scene.background.solidColor.set(0, 0, 0, 0);
      fog.volumetricQuality = FogVolumetricQuality.Medium;
      fog.maxOpacity = 1;
      fog.color.set(0.2, 0.5, 0.8, 1);
      sunLight.volumetricScatteringIntensity = 0;
      const noDepthTex = new Texture2D(engine, width, height, TextureFormat.R32G32B32A32_SFloat, false, false);
      const noDepthRT = new RenderTarget(engine, width, height, noDepthTex, null, 1);
      try {
        camera.renderTarget = noDepthRT;
        camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
        const fallbackMean = readRegionMean(64, 64, 2, noDepthTex);
        const expectedA1Factor = 1 - Math.exp(-0.04 * 25);
        expect(Math.abs(fallbackMean[2] - expectedA1Factor * 0.8)).toBeLessThan(0.05);
        expect(pipeline._copyDepthTarget).toBeNull();
        expect(pipeline._fogVolumetricPass._rtA).toBeNull();
      } finally {
        scene.background.solidColor.set(0, 0, 0, 1);
        camera.renderTarget = renderTarget;
        noDepthRT.destroy(true);
      }

      // 8. Low quality retains zero-depth path on None and consumes depth on CopyAfterOpaque
      fog.volumetricQuality = FogVolumetricQuality.Low;
      fog.maxOpacity = 0;
      fog.scatteringAnisotropy = 0.6;
      sunEntity.transform.lookAt(new Vector3(0, 0, 1));
      sunLight.volumetricScatteringIntensity = 1.5;
      scene.background.solidColor.set(2.0, 1.5, 1.0, 1);
      wallEntity.isActive = false;

      warnSpy.mockClear();
      camera.depthTextureMode = DepthTextureMode.None;
      const lowNone = readRegionMean(64, 64, 2);
      expect(lowNone[0]).toBeGreaterThan(2.05);
      expect(warnSpy).not.toHaveBeenCalled();

      camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
      const lowCopy = readRegionMean(64, 64, 2);
      expect(lowCopy[0]).toBeGreaterThan(2.05);
      expect(pipeline._copyDepthTarget).not.toBeNull();
    } finally {
      scene.ambientOcclusion.enabled = false;
      camera.renderTarget = renderTarget;
      warnSpy.mockRestore();
    }
  });

  it("renders CopyAfterOpaque -> VolumetricFog -> OpaqueTexture -> Transparent in order without extra RT switches when fog is off", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.density = 0.05;
    fog.maxOpacity = 1;
    fog.color.set(0.15, 0.25, 0.45, 1);
    fog.volumetricMaxDistance = 40;
    sunLight.volumetricScatteringIntensity = 2.0;

    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -25);

    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    camera.opaqueTextureEnabled = true;

    // Transparent shader sampling both camera_OpaqueTexture (r) and camera_DepthTexture (g)
    const opaqueAndDepthShader = Shader.create(`Shader "Test/VolumetricOpaqueAndDepth" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          RenderQueueType = Transparent;
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          mat4 camera_VPMat;
          mat4 renderer_ModelMat;
          sampler2D camera_OpaqueTexture;
          highp sampler2D camera_DepthTexture;
          struct Attributes { vec3 POSITION; };
          struct Varyings { vec4 clipPos; };
          Varyings vert(Attributes attr) {
            Varyings v;
            v.clipPos = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
            gl_Position = v.clipPos;
            return v;
          }
          void frag(Varyings v) {
            vec2 uv = (v.clipPos.xy / v.clipPos.w) * 0.5 + 0.5;
            vec3 op = texture2D(camera_OpaqueTexture, uv).rgb;
            float d = texture2D(camera_DepthTexture, uv).r;
            gl_FragColor = vec4(op.r, d, op.b, 1.0);
          }
        }
      }
    }`);

    const readerEntity = scene.createRootEntity("OpaqueDepthReader");
    readerEntity.transform.setRotation(90, 0, 0);
    readerEntity.transform.setPosition(0, 0, -5);
    readerEntity.transform.setScale(20, 1, 20);
    const readerRenderer = readerEntity.addComponent(MeshRenderer);
    readerRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    readerRenderer.setMaterial(new Material(engine, opaqueAndDepthShader));
    readerRenderer.castShadows = false;

    const stdTransEntity = scene.createRootEntity("StandardTransparent");
    stdTransEntity.transform.setRotation(90, 0, 0);
    stdTransEntity.transform.setPosition(0, 0, -10);
    stdTransEntity.transform.setScale(20, 1, 20);
    const stdTransRenderer = stdTransEntity.addComponent(MeshRenderer);
    stdTransRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const stdTransMat = new UnlitMaterial(engine);
    stdTransMat.isTransparent = true;
    stdTransMat.renderFace = RenderFace.Double;
    stdTransMat.baseColor.set(0, 0, 0, 1);
    stdTransRenderer.setMaterial(stdTransMat);
    stdTransRenderer.castShadows = false;

    try {
      // 1. Reader verifies camera_OpaqueTexture already includes volumetric fog & scatter (op.r > 0.3) and depth is valid (< 1)
      stdTransEntity.isActive = false;
      const withVol = readRegionMean(64, 64, 2);
      expect(withVol[0]).toBeGreaterThan(0.3);
      expect(withVol[1]).toBeGreaterThan(0.9);
      expect(withVol[1]).toBeLessThan(0.999);

      // Compare against FogMode.None: opaque wall is pure black (0) without volumetric fog
      fog.mode = FogMode.None;
      const withoutVol = readRegionMean(64, 64, 2);
      expect(withoutVol[0]).toBeCloseTo(0, 4);
      expect(withoutVol[1]).toBeCloseTo(withVol[1], 3);

      // Verify zero extra RT switches when volumetric fog is disabled (internalColorTarget activated exactly twice: draw + single restore)
      const rhi = engine._hardwareRenderer as any;
      const activateSpy = vi.spyOn(rhi, "activeRenderTarget");
      engine.update();
      const internalTarget = activateSpy.mock.calls.find(
        (call) => call[0] && call[0] !== renderTarget && call[0].colorTextureCount > 0 && call[0]._depthFormat != null
      )?.[0];
      expect(internalTarget).toBeDefined();
      const targetActivations = activateSpy.mock.calls.filter((call) => call[0] === internalTarget).length;
      expect(targetActivations).toBe(2);
      activateSpy.mockRestore();

      // 2. Standard transparent mesh with CopyAfterOpaque + opaqueTextureEnabled receives depth-proportional volumetric fog
      fog.mode = FogMode.Volumetric;
      readerEntity.isActive = false;
      stdTransEntity.isActive = true;
      stdTransEntity.transform.setPosition(0, 0, -6);
      const nearPx = readRegionMean(64, 64, 2);
      stdTransEntity.transform.setPosition(0, 0, -18);
      const farPx = readRegionMean(64, 64, 2);
      expect(nearPx[0]).toBeGreaterThan(0.08);
      expect(farPx[0]).toBeGreaterThan(nearPx[0] * 1.5);
    } finally {
      readerEntity.destroy();
      stdTransEntity.destroy();
    }
  });

  it("preserves outside-viewport MSAA color and depth on CopyAfterOpaque for opaqueTextureEnabled and Low volumetric shafts", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    const rhi = engine._hardwareRenderer as any;

    // Explicitly update scene once so _lightManager._sunlight is initialized even when this test runs in isolation
    engine.update();
    expect(scene._lightManager._sunlight).toBe(sunLight);

    const blueFill = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      blueFill[i * 4] = 0;
      blueFill[i * 4 + 1] = 0;
      blueFill[i * 4 + 2] = 255;
      blueFill[i * 4 + 3] = 255;
    }

    // Helper: create a 4x MSAA external RGBA8 RT with either Depth24 Texture or Depth24 RBO
    const runSubViewportCase = (useDepthTexture: boolean, mode: "opaqueOnly" | "lowVolumetric") => {
      const extColor = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
      extColor.setPixelBuffer(blueFill);
      const extDepth = useDepthTexture
        ? new Texture2D(engine, width, height, TextureFormat.Depth24, false, false)
        : null;
      if (extDepth) {
        extDepth.filterMode = TextureFilterMode.Point;
      }
      const extRT = new RenderTarget(
        engine,
        width,
        height,
        extColor,
        extDepth ?? TextureFormat.Depth24,
        MSAASamples.FourX
      );
      extRT.autoGenerateMipmaps = false;

      const depthProbeShader = Shader.create(`Shader "Test/ExternalDepthProbe_${useDepthTexture}_${mode}" {
        SubShader "Default" {
          Pass "Forward" {
            Tags { pipelineStage = "Forward" }
            DepthState = { Enabled = false; WriteEnabled = false; }
            VertexShader = vert;
            FragmentShader = frag;
            highp sampler2D material_DepthTex;
            struct Attributes { vec3 POSITION; };
            struct Varyings { vec2 uv; };
            Varyings vert(Attributes attr) {
              Varyings v;
              gl_Position = vec4(attr.POSITION.x * 2.0, attr.POSITION.z * 2.0, 0.0, 1.0);
              v.uv = vec2(attr.POSITION.x + 0.5, attr.POSITION.z + 0.5);
              return v;
            }
            void frag(Varyings v) {
              float d = texture2D(material_DepthTex, v.uv).r;
              gl_FragColor = vec4(d, d, d, 1.0);
            }
          }
        }
      }`);

      try {
        camera.nearClipPlane = 1;
        camera.farClipPlane = 100;
        camera.enableHDR = false;
        camera.enablePostProcess = false;

        // Pre-populate shared extDepth via an INDEPENDENT 1x RT (so extRT's 4x MSAA depth RBO never holds the left-half depth!)
        // Wall at z = -2 with near=1, far=100 => rawDepth = (100 * (2 - 1)) / (2 * 99) ≈ 0.505
        if (extDepth) {
          const prefillColor = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
          const prefill1xRT = new RenderTarget(engine, width, height, prefillColor, extDepth, MSAASamples.None);
          try {
            fog.mode = FogMode.None;
            camera.depthTextureMode = DepthTextureMode.None;
            camera.opaqueTextureEnabled = false;
            camera.msaaSamples = MSAASamples.None;
            camera.viewport.set(0, 0, 1, 1);
            camera.renderTarget = prefill1xRT;
            wallMat.baseColor.set(0, 0, 1, 1);
            wallEntity.transform.setPosition(0, 0, -2);
            camera.render();
          } finally {
            camera.renderTarget = null;
            prefill1xRT.destroy(false);
            prefillColor.destroy();
          }
        }

        // Now render ONLY right half into the 4x MSAA extRT with CopyAfterOpaque
        camera.renderTarget = extRT;
        camera.msaaSamples = MSAASamples.FourX;
        camera.viewport.set(0.5, 0, 0.5, 1);
        camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
        wallEntity.transform.setPosition(0, 0, -25); // rawDepth ≈ 0.970

        if (mode === "opaqueOnly") {
          fog.mode = FogMode.None;
          camera.opaqueTextureEnabled = true;
          wallMat.baseColor.set(1, 0, 0, 1);
          camera.render();
        } else {
          fog.mode = FogMode.Volumetric;
          fog.volumetricQuality = FogVolumetricQuality.Low;
          fog.density = 0.05;
          fog.maxOpacity = 0;
          fog.scatteringIntensity = 1.5;
          fog.scatteringAnisotropy = 0.6;
          sunEntity.transform.lookAt(new Vector3(0, 0, 1));
          sunLight.color.set(1, 1, 1, 1);
          sunLight.volumetricScatteringIntensity = 2.0;
          scene.background.solidColor.set(1, 1, 0, 1);
          wallMat.baseColor.set(1, 0, 0, 1);
          // Place wall on lower half so sky is visible above and Low radial god rays visibly scatter onto the red wall
          wallEntity.transform.setPosition(0, -14, -25);
          wallEntity.transform.setScale(140, 1, 20);
          camera.opaqueTextureEnabled = false;
          // Refresh sunlight uniforms in light manager after modifying sun orientation/color
          scene._lightManager._updateShaderData(scene.shaderData);

          const finishSpy = vi.spyOn(rhi, "finishRenderTarget");
          camera.render();

          // Assert Low color-only resolve ACTUALLY executed (proving Low path did not early-exit!)
          const lowColorOnlyResolves = finishSpy.mock.calls.filter(
            (call) =>
              call[0] === extRT &&
              call[1] === RenderBufferStoreAction.StoreAndResolve &&
              call[2] === RenderBufferStoreAction.Store
          );
          expect(lowColorOnlyResolves.length).toBe(1);

          // Assert ONLY frame-end resolved depth on extRT (no duplicate depth resolve in Low pass!)
          const depthResolves = finishSpy.mock.calls.filter(
            (call) => call[0] === extRT && call[2] === RenderBufferStoreAction.StoreAndResolve
          );
          expect(depthResolves.length).toBe(1);
          finishSpy.mockRestore();
        }

        // Full left-half pixel check: EVERY pixel outside viewport (x < 64) must remain exact [0, 0, 255, 255]
        const fullPixels = new Uint8Array(width * height * 4);
        extColor.getPixelBuffer(0, 0, width, height, 0, fullPixels);
        let corruptedLeft = 0;
        for (let py = 0; py < height; py++) {
          for (let px = 0; px < width / 2; px++) {
            const idx = (py * width + px) * 4;
            if (
              fullPixels[idx] !== 0 ||
              fullPixels[idx + 1] !== 0 ||
              fullPixels[idx + 2] !== 255 ||
              fullPixels[idx + 3] !== 255
            ) {
              corruptedLeft++;
            }
          }
        }
        expect(corruptedLeft).toBe(0);

        const rightIdx = (96 * width + 96) * 4;
        expect(fullPixels[rightIdx]).toBeGreaterThan(240);
        if (mode === "opaqueOnly") {
          expect(fullPixels[rightIdx + 2]).toBeLessThan(15);
        } else {
          // Low god-rays from yellow sky visibly bleed green energy onto the red lower wall
          expect(fullPixels[rightIdx + 1]).toBeGreaterThan(10);
        }

        // Verify outside-viewport left-half depth in shared extDepth stayed ~0.505 (NOT overwritten by MSAA RBO's 0 or 1!)
        if (extDepth) {
          const probeTex = new Texture2D(engine, width, height, TextureFormat.R32G32B32A32_SFloat, false, false);
          const probeRT = new RenderTarget(engine, width, height, probeTex, null, 1);
          const probeMat = new Material(engine, depthProbeShader);
          probeMat.shaderData.setTexture("material_DepthTex", extDepth);
          const probeEnt = scene.createRootEntity("DepthProbeQuad");
          probeEnt.transform.setPosition(0, 0, -2);
          probeEnt.transform.setRotation(90, 0, 0);
          const probeRen = probeEnt.addComponent(MeshRenderer);
          probeRen.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
          probeRen.setMaterial(probeMat);
          wallEntity.isActive = false;
          fog.mode = FogMode.None;
          camera.depthTextureMode = DepthTextureMode.None;
          camera.opaqueTextureEnabled = false;
          camera.viewport.set(0, 0, 1, 1);
          camera.renderTarget = probeRT;
          camera.render();

          const dLeft = new Float32Array(4);
          const dRight = new Float32Array(4);
          probeTex.getPixelBuffer(32, 96, 1, 1, 0, dLeft);
          probeTex.getPixelBuffer(96, 96, 1, 1, 0, dRight);
          expect(dLeft[0]).toBeCloseTo(0.505, 2);
          expect(dRight[0]).toBeCloseTo(0.97, 2);

          wallEntity.isActive = true;
          probeEnt.destroy();
          probeRT.destroy(true);
        }
      } finally {
        wallEntity.transform.setScale(140, 1, 140);
        camera.nearClipPlane = 0.1;
        camera.farClipPlane = 200;
        camera.renderTarget = renderTarget;
        camera.viewport.set(0, 0, 1, 1);
        camera.opaqueTextureEnabled = false;
        camera.enableHDR = true;
        camera.msaaSamples = MSAASamples.None;
        extRT.destroy(true);
      }
    };

    runSubViewportCase(false, "opaqueOnly");
    runSubViewportCase(true, "opaqueOnly");
    runSubViewportCase(false, "lowVolumetric");
    runSubViewportCase(true, "lowVolumetric");
  });

  it("preserves every pixel outside non-integer MSAA viewports (64x64 fractional and 127x127 odd-width)", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    wallMat.baseColor.set(1, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -10);

    const cases = [
      {
        size: 64,
        vp: new Vector4(0.1, 0.25, 0.4, 0.5),
        depthMode: DepthTextureMode.None,
        opaqueTex: false
      },
      {
        size: 64,
        vp: new Vector4(0.1, 0.1, 0.4, 0.4),
        depthMode: DepthTextureMode.CopyAfterOpaque,
        opaqueTex: true
      },
      {
        size: 127,
        vp: new Vector4(0.5, 0, 0.5, 1),
        depthMode: DepthTextureMode.CopyAfterOpaque,
        opaqueTex: false
      }
    ];

    try {
      camera.enableHDR = false;
      camera.enablePostProcess = false;
      camera.msaaSamples = MSAASamples.FourX;

      for (const { size, vp, depthMode, opaqueTex } of cases) {
        const blueFill = new Uint8Array(size * size * 4);
        for (let i = 0; i < size * size; i++) {
          blueFill[i * 4] = 0;
          blueFill[i * 4 + 1] = 0;
          blueFill[i * 4 + 2] = 255;
          blueFill[i * 4 + 3] = 255;
        }
        const tex = new Texture2D(engine, size, size, TextureFormat.R8G8B8A8_UNorm, false, false);
        tex.setPixelBuffer(blueFill);
        const rt = new RenderTarget(engine, size, size, tex, TextureFormat.Depth24, MSAASamples.FourX);
        rt.autoGenerateMipmaps = false;

        try {
          camera.renderTarget = rt;
          camera.viewport.copyFrom(vp);
          camera.depthTextureMode = depthMode;
          camera.opaqueTextureEnabled = opaqueTex;
          camera.render();

          const vx = Math.trunc(vp.x * size);
          const vy = Math.trunc(vp.y * size);
          const vw = Math.trunc(vp.z * size);
          const vh = Math.trunc(vp.w * size);

          const out = new Uint8Array(size * size * 4);
          tex.getPixelBuffer(0, 0, size, size, 0, out);

          let corruptedOutside = 0;
          let drawnInside = 0;
          for (let py = 0; py < size; py++) {
            for (let px = 0; px < size; px++) {
              const inside = px >= vx && px < vx + vw && py >= vy && py < vy + vh;
              const idx = (py * size + px) * 4;
              if (inside) {
                if (out[idx] > 240 && out[idx + 2] < 15) {
                  drawnInside++;
                }
              } else {
                if (out[idx] !== 0 || out[idx + 1] !== 0 || out[idx + 2] !== 255 || out[idx + 3] !== 255) {
                  corruptedOutside++;
                }
              }
            }
          }
          expect(corruptedOutside).toBe(0);
          expect(drawnInside).toBe(vw * vh);
        } finally {
          camera.renderTarget = renderTarget;
          rt.destroy(true);
        }
      }
    } finally {
      camera.renderTarget = renderTarget;
      camera.viewport.set(0, 0, 1, 1);
      camera.depthTextureMode = DepthTextureMode.PrePass;
      camera.opaqueTextureEnabled = false;
      camera.enableHDR = true;
      camera.msaaSamples = MSAASamples.None;
    }
  });

  it("composites volumetric fog into the target mip level without polluting mip 0 for both PrePass and CopyAfterOpaque", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.density = 0.09;
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    fog.color.set(1, 1, 1, 1);
    fog.volumetricMaxDistance = 24;
    sunLight.volumetricScatteringIntensity = 0;
    wallMat.baseColor.set(1, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -16);

    const mipColor = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, true, false);
    const mipRT = new RenderTarget(engine, width, height, mipColor, TextureFormat.Depth24, 1);
    mipRT.autoGenerateMipmaps = false;

    const blueMip0 = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      blueMip0[i * 4] = 0;
      blueMip0[i * 4 + 1] = 0;
      blueMip0[i * 4 + 2] = 255;
      blueMip0[i * 4 + 3] = 255;
    }

    // Transparent quad placed at z = -8 inside the fogged mip 1 target to verify screenParams use mip 1 dims (64x64)
    const transEnt = scene.createRootEntity("Mip1TransQuad");
    transEnt.transform.setRotation(90, 0, 0);
    transEnt.transform.setPosition(0, 0, -8);
    transEnt.transform.setScale(20, 1, 20);
    const transRen = transEnt.addComponent(MeshRenderer);
    transRen.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const transMat = new UnlitMaterial(engine);
    transMat.isTransparent = true;
    transMat.renderFace = RenderFace.Double;
    transMat.baseColor.set(0, 0, 0, 1);
    transRen.setMaterial(transMat);
    transRen.castShadows = false;

    try {
      camera.renderTarget = mipRT;
      camera.enableHDR = false;
      camera.enablePostProcess = false;

      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        mipColor.setPixelBuffer(blueMip0, 0);
        camera.depthTextureMode = depthMode;

        // 1. Opaque red wall rendered to mip 1: mip 0 must stay exact blue, mip 1 must be fogged (not pure red)
        transEnt.isActive = false;
        camera.render(undefined, 1);

        const mip0Px = new Uint8Array(4);
        const mip1Px = new Uint8Array(4);
        mipColor.getPixelBuffer(64, 64, 1, 1, 0, mip0Px);
        mipColor.getPixelBuffer(32, 32, 1, 1, 1, mip1Px);

        expect(mip0Px[0]).toBe(0);
        expect(mip0Px[1]).toBe(0);
        expect(mip0Px[2]).toBe(255);
        expect(mip0Px[3]).toBe(255);

        // Red wall at 16m with density 0.09 (T ≈ 0.237, white fog ≈ 0.763 -> ~195/255 in linear or ~226 sRGB)
        expect(mip1Px[0]).toBeGreaterThan(240);
        expect(mip1Px[1]).toBeGreaterThan(150);
        expect(mip1Px[2]).toBeGreaterThan(150);

        // 2. Transparent mesh at mip 1: verify camera_VolumetricScreenParams matches 64x64 mip 1 size
        transEnt.isActive = true;
        camera.render(undefined, 1);
        const screenParams = camera.shaderData.getVector4(Camera._cameraVolumetricScreenParamsProperty);
        expect(screenParams).not.toBeNull();
        expect(screenParams!.x).toBeCloseTo(1 / 64, 5);
        expect(screenParams!.y).toBeCloseTo(1 / 64, 5);
        // mip 0 still untouched blue
        mipColor.getPixelBuffer(64, 64, 1, 1, 0, mip0Px);
        expect(mip0Px[0]).toBe(0);
        expect(mip0Px[1]).toBe(0);
        expect(mip0Px[2]).toBe(255);
      }
    } finally {
      transEnt.destroy();
      camera.renderTarget = renderTarget;
      camera.enableHDR = true;
      mipRT.destroy(true);
    }
  });

  it("falls back to full A1 analytic height fog on TextureCube faces across None, PrePass, and CopyAfterOpaque", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.density = 0.09;
    fog.heightFalloff = 0;
    fog.maxOpacity = 1;
    fog.color.set(1, 1, 1, 1);
    fog.volumetricMaxDistance = 24;
    sunLight.volumetricScatteringIntensity = 0;

    // Red wall at 16m in front of camera (inside volumetricMaxDistance = 24m)
    wallMat.baseColor.set(1, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -16);

    const cubeSize = 64;
    const cubeColor = new TextureCube(engine, cubeSize, TextureFormat.R8G8B8A8_UNorm, false, false);
    const cubeRT = new RenderTarget(engine, cubeSize, cubeSize, cubeColor, TextureFormat.Depth24, 1);

    try {
      camera.renderTarget = cubeRT;
      camera.enableHDR = false;
      camera.enablePostProcess = false;

      const results: number[] = [];
      for (const depthMode of [DepthTextureMode.None, DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;
        camera.render(TextureCubeFace.PositiveX);

        const px = new Uint8Array(4);
        cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 32, 32, 1, 1, 0, px);
        // Full A1 height fog at 16m: 1 - exp(-0.09 * 16) ≈ 0.763 -> ~195 in linear UNorm8 (NOT pure red [255, 0, 0]!)
        expect(px[0]).toBeGreaterThan(240);
        expect(px[1]).toBeGreaterThan(175);
        expect(px[1]).toBeLessThan(215);
        expect(px[2]).toBeGreaterThan(175);
        expect(px[2]).toBeLessThan(215);
        results.push(px[1]);
      }
      // PrePass and CopyAfterOpaque cube faces must match None identically
      expect(Math.abs(results[1] - results[0])).toBeLessThanOrEqual(2);
      expect(Math.abs(results[2] - results[0])).toBeLessThanOrEqual(2);
    } finally {
      camera.renderTarget = renderTarget;
      camera.enableHDR = true;
      cubeRT.destroy(true);
    }
  });

  it("enforces exact single maxOpacity cap across Stage 5 near 3D fog and far A1 opaque/sky/transparent tail", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.heightFalloff = 0;
    fog.maxOpacity = 0.5;
    fog.color.set(1, 1, 1, 1);
    fog.volumetricMaxDistance = 20;
    sunLight.volumetricScatteringIntensity = 0;

    wallMat.baseColor.set(1, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -60);

    const transEnt = scene.createRootEntity("FarMaxOpacityTrans");
    transEnt.transform.setRotation(90, 0, 0);
    transEnt.transform.setPosition(0, 0, -58);
    transEnt.transform.setScale(140, 1, 140);
    const transRen = transEnt.addComponent(MeshRenderer);
    transRen.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const transMat = new UnlitMaterial(engine);
    transMat.isTransparent = true;
    transMat.renderFace = RenderFace.Double;
    transMat.baseColor.set(1, 0, 0, 1);
    transRen.setMaterial(transMat);
    transRen.castShadows = false;

    try {
      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;

        // Case A: high density (near segment alone saturates maxOpacity = 0.5, far segment would double-clamp to 0.75 if buggy)
        // Case B: medium density (near segment ~0.33 < 0.5, combined 60m ~0.70 > 0.5 -> must cap at exact 0.50)
        for (const density of [0.12, 0.02]) {
          fog.density = density;

          // 1. Opaque red wall at 60m: G == fogOpacity must be 0.50 (never 0.75!)
          wallEntity.isActive = true;
          transEnt.isActive = false;
          scene.background.solidColor.set(0, 0, 0, 1);
          const opaquePx = readRegionMean(64, 64, 2);
          expect(opaquePx[1]).toBeCloseTo(0.5, 2);

          // 2. Infinite-distance red background (SkyFog path): G == fogOpacity must be 0.50
          wallEntity.isActive = false;
          scene.background.solidColor.set(1, 0, 0, 1);
          const skyPx = readRegionMean(64, 64, 2);
          expect(skyPx[1]).toBeCloseTo(0.5, 2);

          // 3. Red alpha=1 transparent plane at 58m: G == fogOpacity must be 0.50
          scene.background.solidColor.set(0, 0, 0, 1);
          transEnt.isActive = true;
          const transPx = readRegionMean(64, 64, 2);
          expect(transPx[1]).toBeCloseTo(0.5, 2);
        }
      }
    } finally {
      wallEntity.isActive = true;
      transEnt.destroy();
    }
  });

  it("prevents Low volumetric god-rays from bleeding exterior fill into fractional sub-viewports", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;

    engine.update();
    expect(scene._lightManager._sunlight).toBe(sunLight);

    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Low;
    fog.density = 0.08;
    fog.maxOpacity = 0;
    fog.scatteringIntensity = 2.0;
    fog.scatteringAnisotropy = 0.6;
    sunEntity.transform.lookAt(new Vector3(0, 0, 1));
    sunLight.color.set(1, 1, 1, 1);
    sunLight.volumetricScatteringIntensity = 2.0;
    scene.background.solidColor.set(0, 0, 0, 1);
    wallEntity.isActive = false;
    scene._lightManager._updateShaderData(scene.shaderData);

    const size = 64;
    const vp = new Vector4(0.1, 0.1, 0.4, 0.4); // integer pixels [6, 31) x [6, 31)
    const vx = Math.trunc(vp.x * size);
    const vy = Math.trunc(vp.y * size);
    const vw = Math.trunc(vp.z * size);
    const vh = Math.trunc(vp.w * size);

    const whiteFill = new Uint8Array(size * size * 4).fill(255);

    try {
      camera.enableHDR = false;
      camera.enablePostProcess = false;

      for (const samples of [MSAASamples.None, MSAASamples.FourX]) {
        for (const depthMode of [DepthTextureMode.None, DepthTextureMode.CopyAfterOpaque]) {
          const tex = new Texture2D(engine, size, size, TextureFormat.R8G8B8A8_UNorm, false, false);
          tex.setPixelBuffer(whiteFill);
          const rt = new RenderTarget(engine, size, size, tex, TextureFormat.Depth24, samples);
          rt.autoGenerateMipmaps = false;
          try {
            camera.renderTarget = rt;
            camera.msaaSamples = samples;
            camera.viewport.copyFrom(vp);
            camera.depthTextureMode = depthMode;
            camera.render();

            const out = new Uint8Array(size * size * 4);
            tex.getPixelBuffer(0, 0, size, size, 0, out);

            let leakedInside = 0;
            let corruptedOutside = 0;
            for (let py = 0; py < size; py++) {
              for (let px = 0; px < size; px++) {
                const inside = px >= vx && px < vx + vw && py >= vy && py < vy + vh;
                const idx = (py * size + px) * 4;
                if (inside) {
                  if (out[idx] > 0) leakedInside++;
                } else {
                  if (out[idx] !== 255 || out[idx + 1] !== 255 || out[idx + 2] !== 255 || out[idx + 3] !== 255) {
                    corruptedOutside++;
                  }
                }
              }
            }
            expect(leakedInside).toBe(0);
            expect(corruptedOutside).toBe(0);
          } finally {
            camera.renderTarget = renderTarget;
            rt.destroy(true);
          }
        }
      }
    } finally {
      wallEntity.isActive = true;
      camera.renderTarget = renderTarget;
      camera.viewport.set(0, 0, 1, 1);
      camera.enableHDR = true;
      camera.msaaSamples = MSAASamples.None;
    }
  });

  it("preserves exact sky fog when camera.farClipPlane is smaller than fog.volumetricMaxDistance", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    wallEntity.isActive = false;
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0, 0, 0, 1);

    fog.colorMode = FogColorMode.Constant;
    fog.color.set(1, 1, 1, 1);
    fog.density = 0.05;
    fog.baseHeight = 0;
    fog.heightFalloff = 0.2;
    fog.maxOpacity = 1;
    fog.volumetricMaxDistance = 80;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.scatteringIntensity = 0;

    // Tilt camera slightly upward so analytic sky optical depth is finite and sensitive to [farClipPlane, volumetricMaxDistance]
    camera.entity.transform.setRotation(15, 0, 0);

    try {
      for (const { farClip, startDist } of [
        { farClip: 20, startDist: 0 },
        { farClip: 15, startDist: 25 }
      ]) {
        camera.farClipPlane = farClip;
        fog.startDistance = startDist;

        // Ground-truth analytic A1 sky fog
        fog.mode = FogMode.Height;
        camera.depthTextureMode = DepthTextureMode.None;
        const refSky = readRegionMean(64, 64, 2);
        expect(refSky[0]).toBeGreaterThan(0.15);

        for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
          fog.mode = FogMode.Volumetric;
          camera.depthTextureMode = depthMode;
          const volSky = readRegionMean(64, 64, 2);
          expect(Math.abs(volSky[0] - refSky[0])).toBeLessThan(0.03);
        }
      }
    } finally {
      wallEntity.isActive = true;
      camera.entity.transform.setRotation(0, 0, 0);
      camera.farClipPlane = 200;
    }
  });
});
