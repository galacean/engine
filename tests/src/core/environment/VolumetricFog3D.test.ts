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
  Logger,
  Material,
  MeshRenderer,
  PointLight,
  PrimitiveMesh,
  RenderFace,
  RenderTarget,
  Shader,
  ShadowCascadesMode,
  ShadowResolution,
  ShadowType,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  Vector3,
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
});
