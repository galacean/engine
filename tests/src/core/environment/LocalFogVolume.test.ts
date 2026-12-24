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
  LocalFogVolume,
  LocalFogVolumeShape,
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
  SpotLight,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFormat,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("LocalFogVolume", () => {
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

  it("renders standalone LocalFogVolume (Box & Sphere) when global FogMode.None and illuminates them with Direct & Point lights", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    wallMat.baseColor.set(1, 1, 1, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // Green Box LocalFogVolume on LEFT (x = -4.2, z = -14, depth = 6m)
    const boxEntity = scene.createRootEntity("GreenMistBox");
    boxEntity.transform.setPosition(-4.2, 0, -14);
    const boxVol = boxEntity.addComponent(LocalFogVolume);
    boxVol.shape = LocalFogVolumeShape.Box;
    boxVol.size.set(4.5, 6, 6);
    boxVol.density = 0.25;
    boxVol.albedo.set(0.1, 0.9, 0.2, 1);
    boxVol.edgeFalloff = 0;

    // Blue Sphere LocalFogVolume on RIGHT (x = +4.2, z = -14, diameter = 5.5m)
    const sphereEntity = scene.createRootEntity("BlueMistSphere");
    sphereEntity.transform.setPosition(4.2, 0, -14);
    const sphereVol = sphereEntity.addComponent(LocalFogVolume);
    sphereVol.shape = LocalFogVolumeShape.Sphere;
    sphereVol.size.set(5.5, 5.5, 5.5);
    sphereVol.density = 0.28;
    sphereVol.albedo.set(0.1, 0.3, 1.0, 1);
    sphereVol.edgeFalloff = 0.2;

    const ptEntity = scene.createRootEntity("MistPointLight");
    ptEntity.transform.setPosition(-4.2, 0, -14);
    const pt = ptEntity.addComponent(PointLight);
    pt.color.set(1, 0.9, 0.5, 1);
    pt.distance = 8;
    pt.volumetricScatteringIntensity = 0;

    try {
      // 1. Ambient-only illumination (global FogMode.None)
      const leftAmb = readRegionMean(30, 64, 2);
      const centerClear = readRegionMean(64, 64, 2);
      const rightAmb = readRegionMean(98, 64, 2);

      // Center misses both volumes -> completely untouched white wall
      expect(centerClear[0]).toBeCloseTo(1, 2);
      expect(centerClear[1]).toBeCloseTo(1, 2);
      expect(centerClear[2]).toBeCloseTo(1, 2);

      // Left Box extinguishes red (T ≈ exp(-0.25*6) ≈ 0.22) and adds green ambient fog
      expect(leftAmb[0]).toBeLessThan(0.35);
      expect(leftAmb[1]).toBeGreaterThan(leftAmb[0] + 0.12);

      // Right Sphere extinguishes red and adds blue ambient fog
      expect(rightAmb[0]).toBeLessThan(0.45);
      expect(rightAmb[2]).toBeGreaterThan(rightAmb[0] + 0.12);

      // 2. Illuminate LocalFogVolumes with a directional light (casts shadows too!)
      sunLight.volumetricScatteringIntensity = 3.0;
      const leftSunLit = readRegionMean(30, 64, 2);
      const centerSunStillClear = readRegionMean(64, 64, 2);
      expect(leftSunLit[1]).toBeGreaterThan(leftAmb[1] + 0.35);
      // Empty air outside LocalFogVolume remains untouched because global FogMode.None!
      expect(centerSunStillClear[0]).toBeCloseTo(1, 2);

      // 3. Illuminate Left LocalFogVolume with a PointLight inside it (sun off)
      sunLight.volumetricScatteringIntensity = 0;
      pt.volumetricScatteringIntensity = 10.0;
      const leftPtLit = readRegionMean(30, 64, 2);
      const centerPtStillClear = readRegionMean(64, 64, 2);
      expect(leftPtLit[1]).toBeGreaterThan(leftAmb[1] + 0.25);
      expect(centerPtStillClear[0]).toBeCloseTo(1, 2);

      // 4. Verify Entity rotation (45-deg rotated thin OBB slab cuts diagonally across center)
      pt.volumetricScatteringIntensity = 0;
      sphereEntity.isActive = false;
      boxEntity.transform.setPosition(0, 0, -14);
      boxEntity.transform.setRotation(0, 0, 45);
      boxVol.size.set(14, 1.8, 4);
      // Rotation +45 deg around +Z aligns long axis along (-x,-y) <-> (+x,+y);
      // in FBO coords (row 0 = top +Y, row 128 = bottom -Y): (32, 96) is (-x,-y) ON-diagonal, (32, 32) is (-x,+y) OFF-diagonal!
      const diagHit = readRegionMean(32, 96, 2);
      const offDiagMiss = readRegionMean(32, 32, 2);
      expect(diagHit[0]).toBeLessThan(0.5);
      expect(offDiagMiss[0]).toBeGreaterThan(0.95);

      // 5. Verify Box squared soft edge avoids grazing Beer-Lambert hard wall near top boundary
      boxEntity.transform.setRotation(0, 0, 0);
      boxEntity.transform.setPosition(0, -7.0, -15);
      boxVol.size.set(24, 16.0, 20); // Top face at y = +1.0, center ray (y = 0) grazes at aq.y = 0.875 (75% into 0.5 falloff)
      boxVol.density = 0.25;
      boxVol.edgeFalloff = 0.5;
      const defaultEntity = scene.createRootEntity("DefaultLocalFogCheck");
      const defaultVol = defaultEntity.addComponent(LocalFogVolume);
      expect(defaultVol.shape).toBe(LocalFogVolumeShape.Sphere);
      expect(defaultVol.edgeFalloff).toBe(0.5);
      defaultEntity.destroy();
      // With squared soft edge: w.y = 1 - smoothstep(0.5, 1.0, 0.875) = 0.15625 => w^2 = 0.0244 => tau ≈ 0.09 => T ≈ 0.91!
      // (Without squared falloff, tau ≈ 0.65 => T ≈ 0.52, producing a harsh flat roof line.)
      const grazingTop = readRegionMean(64, 64, 2);
      expect(grazingTop[0]).toBeGreaterThan(0.78);
      expect(grazingTop[0]).toBeLessThan(0.96);
    } finally {
      boxEntity.destroy();
      sphereEntity.destroy();
      ptEntity.destroy();
    }
  });

  it("honors camera.cullingMask, CameraEnvironmentFlags, Height fog coexistence, precondition warnings, and lifecycle cleanup", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    wallMat.baseColor.set(1, 1, 1, 1);

    const volEntity = scene.createRootEntity("MaskedMist");
    volEntity.layer = Layer.Layer2;
    volEntity.transform.setPosition(0, 0, -14);
    const vol = volEntity.addComponent(LocalFogVolume);
    vol.size.set(10, 10, 6);
    vol.density = 0.3;
    vol.albedo.set(0.1, 0.2, 0.8, 1);
    vol.edgeFalloff = 0;

    try {
      expect(scene.environment._localFogVolumes.length).toBe(1);

      // Filtered out by camera.cullingMask -> untouched white wall
      camera.cullingMask = Layer.Layer0;
      const culled = readRegionMean(64, 64, 2);
      expect(culled[0]).toBeCloseTo(1, 2);

      // Visible when layer matches
      camera.cullingMask = Layer.Layer0 | Layer.Layer2;
      const visible = readRegionMean(64, 64, 2);
      expect(visible[0]).toBeLessThan(0.3);

      // Filtered out by CameraEnvironmentFlags.None
      camera.environmentFlags = CameraEnvironmentFlags.None;
      const flagOff = readRegionMean(64, 64, 2);
      expect(flagOff[0]).toBeCloseTo(1, 2);

      // Missing DepthTextureMode.PrePass warns once without mutating depthTextureMode
      camera.environmentFlags = CameraEnvironmentFlags.All;
      camera.depthTextureMode = DepthTextureMode.None;
      const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
      engine.update();
      engine.update();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(camera.depthTextureMode).toBe(DepthTextureMode.None);
      warnSpy.mockRestore();

      // Coexists cleanly with global FogMode.Height (zero double-fogging of global fog)
      camera.depthTextureMode = DepthTextureMode.PrePass;
      fog.mode = FogMode.Height;
      fog.density = 0.02;
      fog.heightFalloff = 0;
      fog.color.set(0.8, 0.8, 0.8, 1);
      wallMat.baseColor.set(0, 0, 0, 1);
      volEntity.transform.setPosition(-20, 0, -14); // Move volume off center ray
      const heightOnlyCenter = readRegionMean(64, 64, 2);
      const expectedHeight = 0.8 * (1 - Math.exp(-0.02 * 30));
      expect(Math.abs(heightOnlyCenter[0] - expectedHeight)).toBeLessThan(0.02);
    } finally {
      volEntity.destroy();
    }

    // Lifecycle cleanup verified
    expect(scene.environment._localFogVolumes.length).toBe(0);
    fog.mode = FogMode.None;
    wallMat.baseColor.set(1, 1, 1, 1);
    const afterDestroy = readRegionMean(64, 64, 2);
    expect(afterDestroy[0]).toBeCloseTo(1, 2);
  });

  it("fogs transparent meshes and additive particles accurately in front of, inside, and behind LocalFogVolume and 3D Volumetric fog", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    scene.ambientLight.diffuseSolidColor.set(1, 1, 1, 1);
    scene.ambientLight.diffuseIntensity = 1.0;

    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // LocalFogVolume spanning z in [-18, -12] (depth = 6m, cyan albedo)
    const volEntity = scene.createRootEntity("TransMist");
    volEntity.transform.setPosition(0, 0, -15);
    const vol = volEntity.addComponent(LocalFogVolume);
    vol.shape = LocalFogVolumeShape.Box;
    vol.size.set(18, 18, 6);
    vol.density = 0.35;
    vol.albedo.set(0.0, 0.8, 0.9, 1);
    vol.edgeFalloff = 0;

    // Transparent quad (normal alpha blend, alpha = 1 bright red so we can measure exact extinction + cyan in-scatter)
    const quadEntity = scene.createRootEntity("TransQuad");
    quadEntity.transform.setRotation(90, 0, 0);
    quadEntity.transform.setScale(10, 1, 10);
    const quadRenderer = quadEntity.addComponent(MeshRenderer);
    quadRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const quadMat = new UnlitMaterial(engine);
    quadMat.isTransparent = true;
    quadMat.blendMode = BlendMode.Normal;
    quadMat.renderFace = RenderFace.Double;
    quadMat.baseColor.set(1, 0, 0, 1);
    quadRenderer.setMaterial(quadMat);
    quadRenderer.castShadows = false;

    try {
      // 1. Transparent quad IN FRONT of LocalFogVolume (z = -6): 0% local fog!
      quadEntity.transform.setPosition(0, 0, -6);
      const inFront = readRegionMean(64, 64, 2);
      expect(inFront[0]).toBeGreaterThan(0.95);
      expect(inFront[1]).toBeLessThan(0.03);
      expect(inFront[2]).toBeLessThan(0.03);

      // 2. Transparent quad HALFWAY INSIDE LocalFogVolume (z = -15): partial Beer-Lambert extinction + partial cyan in-scatter!
      quadEntity.transform.setPosition(0, 0, -15);
      const inside = readRegionMean(64, 64, 2);
      expect(inside[0]).toBeGreaterThan(0.22);
      expect(inside[0]).toBeLessThan(0.50);
      expect(inside[1]).toBeGreaterThan(0.35);

      // 3. Transparent quad BEHIND LocalFogVolume (z = -24): full extinction matching opaque behind volume!
      quadEntity.transform.setPosition(0, 0, -24);
      const behind = readRegionMean(64, 64, 2);
      expect(behind[0]).toBeLessThan(0.20);
      expect(behind[1]).toBeGreaterThan(inside[1] + 0.12);

      // 4. Additive transparent quad BEHIND LocalFogVolume: attenuated by transmittance, NEVER adds cyan fog over additive quad
      quadMat.blendMode = BlendMode.Additive;
      quadMat.baseColor.set(1, 0, 0, 1);
      // Read background-only vs background+additive: additive quad should add only attenuated red (~0.12), zero extra green/blue
      quadEntity.isActive = false;
      const bgOnly = readRegionMean(64, 64, 2);
      quadEntity.isActive = true;
      const withAdd = readRegionMean(64, 64, 2);
      const addedR = withAdd[0] - bgOnly[0];
      const addedG = withAdd[1] - bgOnly[1];
      expect(addedR).toBeGreaterThan(0.06);
      expect(addedR).toBeLessThan(0.22);
      expect(Math.abs(addedG)).toBeLessThan(0.02);
    } finally {
      volEntity.destroy();
      quadEntity.destroy();
    }
  });

  it("supports DepthTextureMode.CopyAfterOpaque, PrePass, None, SAO precedence, and opaqueTextureEnabled for LocalFogVolume", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    const pipeline = camera._renderPipeline as any;
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});

    fog.mode = FogMode.None;
    scene.ambientLight.diffuseSolidColor.set(1, 1, 1, 1);
    scene.ambientLight.diffuseIntensity = 1.0;
    wallMat.baseColor.set(1, 1, 1, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // LocalFogVolume spanning z in [-18, -12] (depth = 6m, cyan albedo)
    const volEntity = scene.createRootEntity("CopyDepthMist");
    volEntity.transform.setPosition(0, 0, -15);
    const vol = volEntity.addComponent(LocalFogVolume);
    vol.shape = LocalFogVolumeShape.Box;
    vol.size.set(18, 18, 6);
    vol.density = 0.3;
    vol.albedo.set(0.05, 0.8, 0.9, 1);
    vol.edgeFalloff = 0;

    // Transparent shader sampling both camera_OpaqueTexture (r) and camera_DepthTexture (g)
    const opaqueAndDepthShader = Shader.create(`Shader "Test/LocalFogOpaqueAndDepth" {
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

    const readerEntity = scene.createRootEntity("LocalFogOpaqueReader");
    readerEntity.transform.setRotation(90, 0, 0);
    readerEntity.transform.setPosition(0, 0, -5);
    readerEntity.transform.setScale(20, 1, 20);
    const readerRenderer = readerEntity.addComponent(MeshRenderer);
    readerRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    readerRenderer.setMaterial(new Material(engine, opaqueAndDepthShader));
    readerRenderer.castShadows = false;
    readerEntity.isActive = false;

    const transEntity = scene.createRootEntity("LocalFogTransQuad");
    transEntity.transform.setRotation(90, 0, 0);
    transEntity.transform.setScale(10, 1, 10);
    const transRenderer = transEntity.addComponent(MeshRenderer);
    transRenderer.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const transMat = new UnlitMaterial(engine);
    transMat.isTransparent = true;
    transMat.blendMode = BlendMode.Normal;
    transMat.renderFace = RenderFace.Double;
    transMat.baseColor.set(1, 0, 0, 1);
    transRenderer.setMaterial(transMat);
    transRenderer.castShadows = false;
    transEntity.isActive = false;

    try {
      // 1. PrePass baseline (SAO off)
      scene.ambientOcclusion.enabled = false;
      camera.depthTextureMode = DepthTextureMode.PrePass;
      const prePassMean = readRegionMean(64, 64, 2);
      expect(prePassMean[0]).toBeLessThan(0.35);
      expect(prePassMean[2]).toBeGreaterThan(prePassMean[0] + 0.4);
      expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();
      expect(pipeline._copyDepthTarget).toBeNull();

      // 2. CopyAfterOpaque (SAO off): renders LocalFogVolume matching PrePass without DepthOnlyPass
      camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
      const copyMean = readRegionMean(64, 64, 2);
      expect(Math.abs(copyMean[0] - prePassMean[0])).toBeLessThan(0.03);
      expect(Math.abs(copyMean[2] - prePassMean[2])).toBeLessThan(0.03);
      expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
      expect(pipeline._copyDepthTarget).not.toBeNull();

      // 3. CopyAfterOpaque + SAO on: SAO forces PrePass precedence and frees copyDepthTarget
      scene.ambientOcclusion.enabled = true;
      const copyWithSaoMean = readRegionMean(64, 64, 2);
      expect(Math.abs(copyWithSaoMean[0] - prePassMean[0])).toBeLessThan(0.03);
      expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();
      expect(pipeline._copyDepthTarget).toBeNull();

      // 4. Disable SAO while keeping CopyAfterOpaque: seamlessly returns to CopyAfterOpaque
      scene.ambientOcclusion.enabled = false;
      const copyResumedMean = readRegionMean(64, 64, 2);
      expect(Math.abs(copyResumedMean[0] - prePassMean[0])).toBeLessThan(0.03);
      expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
      expect(pipeline._copyDepthTarget).not.toBeNull();

      // 5. None + SAO off: skips LocalFogVolume cleanly without sampling prior frame depth
      camera.depthTextureMode = DepthTextureMode.None;
      const noneMean = readRegionMean(64, 64, 2);
      expect(noneMean[0]).toBeCloseTo(1, 2);
      expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
      expect(pipeline._copyDepthTarget).toBeNull();
      expect(pipeline._fogVolumetricPass._rtA).toBeNull();

      // 6. None + SAO on: SAO forces PrePass so LocalFogVolume renders
      scene.ambientOcclusion.enabled = true;
      const noneWithSaoMean = readRegionMean(64, 64, 2);
      expect(Math.abs(noneWithSaoMean[0] - prePassMean[0])).toBeLessThan(0.03);
      expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();

      // 7. CopyAfterOpaque on a no-depth RenderTarget: skips LocalFogVolume cleanly without sampling whiteTexture
      scene.ambientOcclusion.enabled = false;
      const noDepthTex = new Texture2D(engine, width, height, TextureFormat.R32G32B32A32_SFloat, false, false);
      const noDepthRT = new RenderTarget(engine, width, height, noDepthTex, null, 1);
      try {
        camera.renderTarget = noDepthRT;
        camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
        const noDepthMean = readRegionMean(64, 64, 2, noDepthTex);
        expect(noDepthMean[0]).toBeCloseTo(1, 2);
        expect(pipeline._copyDepthTarget).toBeNull();
        expect(pipeline._fogVolumetricPass._rtA).toBeNull();
      } finally {
        camera.renderTarget = renderTarget;
        noDepthRT.destroy(true);
      }

      // 8. CopyAfterOpaque + opaqueTextureEnabled + Transparent:
      //    camera_OpaqueTexture already includes LocalFogVolume extinction/in-scatter and depth is valid
      camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
      camera.opaqueTextureEnabled = true;
      readerEntity.isActive = true;
      const opaqueSample = readRegionMean(64, 64, 2);
      expect(opaqueSample[0]).toBeLessThan(0.35);
      expect(opaqueSample[1]).toBeGreaterThan(0.9);
      expect(opaqueSample[1]).toBeLessThan(0.999);
      expect(opaqueSample[2]).toBeGreaterThan(opaqueSample[0] + 0.4);

      // Standard transparent mesh in front vs behind LocalFogVolume under CopyAfterOpaque + opaqueTextureEnabled
      readerEntity.isActive = false;
      transEntity.isActive = true;
      transEntity.transform.setPosition(0, 0, -6);
      const frontPx = readRegionMean(64, 64, 2);
      expect(frontPx[0]).toBeGreaterThan(0.95);
      expect(frontPx[2]).toBeLessThan(0.05);

      transEntity.transform.setPosition(0, 0, -24);
      const behindPx = readRegionMean(64, 64, 2);
      expect(behindPx[0]).toBeLessThan(0.28);
      expect(behindPx[2]).toBeGreaterThan(0.5);
    } finally {
      scene.ambientOcclusion.enabled = false;
      camera.opaqueTextureEnabled = false;
      camera.renderTarget = renderTarget;
      volEntity.destroy();
      readerEntity.destroy();
      transEntity.destroy();
      warnSpy.mockRestore();
    }
  });

  it("composites LocalFogVolume into target mip 1 without polluting mip 0 and falls back cleanly on TextureCube faces", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    scene.ambientLight.diffuseSolidColor.set(1, 1, 1, 1);
    scene.ambientLight.diffuseIntensity = 1.0;
    wallMat.baseColor.set(1, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -25);

    const volEntity = scene.createRootEntity("MipLocalMist");
    volEntity.transform.setPosition(0, 0, -14);
    const vol = volEntity.addComponent(LocalFogVolume);
    vol.shape = LocalFogVolumeShape.Box;
    vol.size.set(18, 18, 6);
    vol.density = 0.3;
    vol.albedo.set(0.05, 0.85, 0.95, 1);
    vol.edgeFalloff = 0;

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

    const cubeSize = 64;
    const cubeColor = new TextureCube(engine, cubeSize, TextureFormat.R8G8B8A8_UNorm, false, false);
    const cubeRT = new RenderTarget(engine, cubeSize, cubeSize, cubeColor, TextureFormat.Depth24, 1);

    try {
      // 1. LocalFogVolume targeting mip 1 on both PrePass and CopyAfterOpaque: mip 0 stays exact blue, mip 1 receives cyan fog
      camera.renderTarget = mipRT;
      camera.enableHDR = false;
      camera.enablePostProcess = false;

      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        mipColor.setPixelBuffer(blueMip0, 0);
        camera.depthTextureMode = depthMode;
        camera.render(undefined, 1);

        const mip0Px = new Uint8Array(4);
        const mip1Px = new Uint8Array(4);
        mipColor.getPixelBuffer(64, 64, 1, 1, 0, mip0Px);
        mipColor.getPixelBuffer(32, 32, 1, 1, 1, mip1Px);

        expect(mip0Px[0]).toBe(0);
        expect(mip0Px[1]).toBe(0);
        expect(mip0Px[2]).toBe(255);
        expect(mip0Px[3]).toBe(255);

        // Red wall attenuated by LocalFogVolume and tinted cyan in mip 1
        expect(mip1Px[0]).toBeLessThan(110);
        expect(mip1Px[1]).toBeGreaterThan(130);
        expect(mip1Px[2]).toBeGreaterThan(150);

        const screenParams = camera.shaderData.getVector4(Camera._cameraVolumetricScreenParamsProperty);
        expect(screenParams).not.toBeNull();
        expect(screenParams!.x).toBeCloseTo(1 / 64, 5);
        expect(screenParams!.y).toBeCloseTo(1 / 64, 5);
      }

      // 2. TextureCube face with LocalFogVolume + FogMode.Volumetric: falls back to full A1 height fog cleanly
      fog.mode = FogMode.Volumetric;
      fog.volumetricQuality = FogVolumetricQuality.Medium;
      fog.density = 0.09;
      fog.heightFalloff = 0;
      fog.maxOpacity = 1;
      fog.color.set(1, 1, 1, 1);
      fog.volumetricMaxDistance = 24;
      wallEntity.transform.setPosition(0, 0, -16);
      camera.renderTarget = cubeRT;

      for (const depthMode of [DepthTextureMode.None, DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;
        camera.render(TextureCubeFace.PositiveX);
        const px = new Uint8Array(4);
        cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 32, 32, 1, 1, 0, px);
        expect(px[0]).toBeGreaterThan(240);
        expect(px[1]).toBeGreaterThan(175);
        expect(px[1]).toBeLessThan(215);
      }
    } finally {
      volEntity.destroy();
      camera.renderTarget = renderTarget;
      camera.enableHDR = true;
      mipRT.destroy(true);
      cubeRT.destroy(true);
    }
  });

  it("occludes rear PointLight and SpotLight volumetric scatter through foreground absorbing LocalFogVolume", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    scene.ambientLight.diffuseSolidColor.set(0, 0, 0, 1);
    scene.ambientLight.diffuseIntensity = 0;
    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // Foreground absorbing black LocalFogVolume: z in [-11, -5] (thickness = 6m)
    const frontEnt = scene.createRootEntity("FrontAbsorber");
    frontEnt.transform.setPosition(0, 0, -8);
    const frontVol = frontEnt.addComponent(LocalFogVolume);
    frontVol.shape = LocalFogVolumeShape.Box;
    frontVol.size.set(16, 16, 6);
    frontVol.albedo.set(0, 0, 0, 1);
    frontVol.edgeFalloff = 0;

    // Rear scattering white LocalFogVolume: z in [-23, -17] (thickness = 6m)
    const rearEnt = scene.createRootEntity("RearScatterer");
    rearEnt.transform.setPosition(0, 0, -20);
    const rearVol = rearEnt.addComponent(LocalFogVolume);
    rearVol.shape = LocalFogVolumeShape.Box;
    rearVol.size.set(16, 16, 6);
    rearVol.density = 0.25;
    rearVol.albedo.set(1, 1, 1, 1);
    rearVol.edgeFalloff = 0;

    const ptEnt = scene.createRootEntity("RearPointLight");
    ptEnt.transform.setPosition(1, 0, -20);
    const pt = ptEnt.addComponent(PointLight);
    pt.color.set(1, 1, 1, 1);
    pt.distance = 4;
    pt.volumetricScatteringIntensity = 12;

    const spotEnt = scene.createRootEntity("RearSpotLight");
    spotEnt.transform.setPosition(1, 0, -20);
    spotEnt.transform.lookAt(new Vector3(0, 0, -20));
    const spot = spotEnt.addComponent(SpotLight);
    spot.color.set(1, 1, 1, 1);
    spot.distance = 5;
    spot.angle = Math.PI / 4;
    spot.penumbra = 0.2;
    spot.volumetricScatteringIntensity = 12;

    try {
      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;

        // 1. PointLight behind foreground absorber
        ptEnt.isActive = true;
        spotEnt.isActive = false;
        frontVol.density = 0;
        const ptBase = readRegionMean(64, 64, 2)[0];
        expect(ptBase).toBeGreaterThan(0.15);

        frontVol.density = 0.2; // exp(-1.2) ≈ 0.301
        const pt02 = readRegionMean(64, 64, 2)[0];
        expect(pt02 / ptBase).toBeCloseTo(Math.exp(-1.2), 1);

        frontVol.density = 0.6; // exp(-3.6) ≈ 0.027
        const pt06 = readRegionMean(64, 64, 2)[0];
        expect(pt06 / ptBase).toBeLessThan(0.05);

        frontVol.density = 2.0; // exp(-12) ≈ 6e-6
        const pt20 = readRegionMean(64, 64, 2)[0];
        expect(pt20).toBeLessThan(0.001);

        // 2. SpotLight behind foreground absorber
        ptEnt.isActive = false;
        spotEnt.isActive = true;
        frontVol.density = 0;
        const spotBase = readRegionMean(64, 64, 2)[0];
        expect(spotBase).toBeGreaterThan(0.15);

        frontVol.density = 0.2;
        const spot02 = readRegionMean(64, 64, 2)[0];
        expect(spot02 / spotBase).toBeCloseTo(Math.exp(-1.2), 1);

        frontVol.density = 2.0;
        const spot20 = readRegionMean(64, 64, 2)[0];
        expect(spot20).toBeLessThan(0.001);
      }
    } finally {
      frontEnt.destroy();
      rearEnt.destroy();
      ptEnt.destroy();
      spotEnt.destroy();
    }
  });

  it("keeps LocalFogVolume active regardless of global fog startDistance, volumetricMaxDistance, or quality tier", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    scene.ambientLight.diffuseSolidColor.set(0, 0, 0, 1);
    scene.ambientLight.diffuseIntensity = 0;
    wallMat.baseColor.set(1, 1, 1, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // Foreground black absorber: z in [-11, -5] (T = exp(-0.6 * 6) ≈ 0.027)
    const volEnt = scene.createRootEntity("IndependentMist");
    volEnt.transform.setPosition(0, 0, -8);
    const vol = volEnt.addComponent(LocalFogVolume);
    vol.shape = LocalFogVolumeShape.Box;
    vol.size.set(18, 18, 6);
    vol.density = 0.6;
    vol.albedo.set(0, 0, 0, 1);
    vol.edgeFalloff = 0;

    try {
      camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
      fog.density = 0.001;
      fog.heightFalloff = 0;
      fog.maxOpacity = 1;
      fog.volumetricMaxDistance = 40;

      const modes: Array<{ mode: FogMode; quality: FogVolumetricQuality }> = [
        { mode: FogMode.None, quality: FogVolumetricQuality.Medium },
        { mode: FogMode.Height, quality: FogVolumetricQuality.Medium },
        { mode: FogMode.Volumetric, quality: FogVolumetricQuality.Low },
        { mode: FogMode.Volumetric, quality: FogVolumetricQuality.Medium },
        { mode: FogMode.Volumetric, quality: FogVolumetricQuality.High }
      ];

      // Even when global startDistance = 15 (behind the 5-11m local volume), local volume MUST still extinguish the white wall!
      for (const { mode, quality } of modes) {
        fog.mode = mode;
        fog.volumetricQuality = quality;
        fog.startDistance = 0;
        const atStart0 = readRegionMean(64, 64, 2)[0];
        fog.startDistance = 15;
        const atStart15 = readRegionMean(64, 64, 2)[0];
        expect(atStart0).toBeLessThan(0.12);
        expect(atStart15).toBeLessThan(0.12);
      }

      // Even when volumetricMaxDistance = 15 (shorter than a 21-27m distant local volume), distant local volume MUST still render!
      volEnt.transform.setPosition(0, 0, -24);
      fog.mode = FogMode.Volumetric;
      fog.volumetricQuality = FogVolumetricQuality.Medium;
      fog.startDistance = 0;
      fog.volumetricMaxDistance = 15;
      const farLocal = readRegionMean(64, 64, 2)[0];
      expect(farLocal).toBeLessThan(0.12);
    } finally {
      volEnt.destroy();
    }
  });

  it("prevents rear LocalFogVolumes from bleeding color onto foreground alpha=1 transparent meshes", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    scene.ambientLight.diffuseSolidColor.set(1, 1, 1, 1);
    scene.ambientLight.diffuseIntensity = 1.0;
    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // Foreground red LocalFogVolume at z = -8 (span [-11, -5])
    const frontEnt = scene.createRootEntity("FrontRedMist");
    frontEnt.transform.setPosition(0, 0, -8);
    const frontVol = frontEnt.addComponent(LocalFogVolume);
    frontVol.shape = LocalFogVolumeShape.Box;
    frontVol.size.set(18, 18, 6);
    frontVol.density = 0.1;
    frontVol.albedo.set(1, 0, 0, 1);
    frontVol.edgeFalloff = 0;

    // Rear LocalFogVolume at z = -22 (span [-25, -19]), behind the z = -15 transparent plane
    const rearEnt = scene.createRootEntity("RearColorMist");
    rearEnt.transform.setPosition(0, 0, -22);
    const rearVol = rearEnt.addComponent(LocalFogVolume);
    rearVol.shape = LocalFogVolumeShape.Box;
    rearVol.size.set(18, 18, 6);
    rearVol.density = 0.25;
    rearVol.albedo.set(0, 0, 1, 1);
    rearVol.edgeFalloff = 0;

    // Black alpha=1 plane at z = -15 between front and rear volumes
    const midEnt = scene.createRootEntity("MidPlane");
    midEnt.transform.setRotation(90, 0, 0);
    midEnt.transform.setPosition(0, 0, -15);
    midEnt.transform.setScale(20, 1, 20);
    const midRen = midEnt.addComponent(MeshRenderer);
    midRen.mesh = PrimitiveMesh.createPlane(engine, 1, 1);
    const midMat = new UnlitMaterial(engine);
    midMat.renderFace = RenderFace.Double;
    midMat.baseColor.set(0, 0, 0, 1);
    midRen.setMaterial(midMat);
    midRen.castShadows = false;

    try {
      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;

        // Opaque control
        midMat.isTransparent = false;
        rearEnt.isActive = true;
        rearVol.albedo.set(0, 0, 1, 1);
        const opaqueControl = readRegionMean(64, 64, 2);
        expect(opaqueControl[0]).toBeGreaterThan(0.35);
        expect(opaqueControl[1]).toBeLessThan(0.01);
        expect(opaqueControl[2]).toBeLessThan(0.01);

        // Transparent alpha=1 with rear volume OFF
        midMat.isTransparent = true;
        rearEnt.isActive = false;
        const transRearOff = readRegionMean(64, 64, 2);

        // Transparent alpha=1 with rear BLUE volume ON -> must NOT leak blue or reduce red!
        rearEnt.isActive = true;
        rearVol.albedo.set(0, 0, 1, 1);
        const transRearBlue = readRegionMean(64, 64, 2);

        // Transparent alpha=1 with rear GREEN volume ON -> must NOT leak green or reduce red!
        rearVol.albedo.set(0, 1, 0, 1);
        const transRearGreen = readRegionMean(64, 64, 2);

        expect(Math.abs(transRearOff[0] - opaqueControl[0])).toBeLessThan(0.03);
        expect(Math.abs(transRearBlue[0] - opaqueControl[0])).toBeLessThan(0.03);
        expect(Math.abs(transRearGreen[0] - opaqueControl[0])).toBeLessThan(0.03);
        expect(transRearBlue[2]).toBeLessThan(0.01);
        expect(transRearGreen[1]).toBeLessThan(0.01);
      }
    } finally {
      frontEnt.destroy();
      rearEnt.destroy();
      midEnt.destroy();
    }
  });

  it("keeps near global 3D fog unaffected when a distant LocalFogVolume sits far beyond volumetricMaxDistance", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.Volumetric;
    fog.volumetricQuality = FogVolumetricQuality.Medium;
    fog.colorMode = FogColorMode.Constant;
    fog.color.set(1, 1, 1, 1);
    fog.density = 0.06;
    fog.heightFalloff = 0;
    fog.startDistance = 0;
    fog.maxOpacity = 1;
    fog.volumetricMaxDistance = 20;
    fog.scatteringIntensity = 0;

    // Dark wall at 260m (behind a distant local fog volume at 180..190m along the +10 deg ray: y ≈ 185 * tan(10°) ≈ 32.6m)
    camera.farClipPlane = 300;
    wallMat.baseColor.set(1, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -260);
    wallEntity.transform.setScale(500, 1, 500);

    // Distant LocalFogVolume centered on the +10 deg center ray at z = -185 (span [180, 190], far beyond volumetricMaxDistance = 20)
    const farVolEnt = scene.createRootEntity("DistantLocalMist");
    farVolEnt.transform.setPosition(0, 33, -185);
    const farVol = farVolEnt.addComponent(LocalFogVolume);
    farVol.shape = LocalFogVolumeShape.Box;
    farVol.size.set(60, 40, 10);
    farVol.density = 0.0005; // negligible extinction so any near-fog stretching stands out immediately
    farVol.albedo.set(1, 1, 1, 1);
    farVol.edgeFalloff = 0;

    try {
      fog.color.set(0, 1, 0, 1);
      fog.density = 0.04;
      fog.heightFalloff = 0.25;
      fog.baseHeight = 0;
      fog.maxOpacity = 1;
      camera.entity.transform.setRotation(10, 0, 0);

      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;

        // Baseline: distant volume inactive
        farVolEnt.isActive = false;
        const basePx = readRegionMean(64, 64, 2);
        expect(basePx[1]).toBeGreaterThan(0.35);

        // With distant volume active on the exact same center ray at [180, 190m]: near [0, 20m] global fog must NOT be stretched or degraded!
        farVolEnt.isActive = true;
        const withFarPx = readRegionMean(64, 64, 2);
        expect(Math.abs(withFarPx[1] - basePx[1])).toBeLessThan(0.02);
        expect(Math.abs(withFarPx[0] - basePx[0])).toBeLessThan(0.02);
      }
    } finally {
      camera.entity.transform.setRotation(0, 0, 0);
      camera.farClipPlane = 200;
      wallEntity.transform.setScale(140, 1, 140);
      farVolEnt.destroy();
    }
  });

  it("attenuates large-range (30m) PointLight and SpotLight scatter whose span encloses a foreground absorbing LocalFogVolume", () => {
    resetScene();
    const scene = engine.sceneManager.activeScene!;
    const fog = scene.environment.fog;
    fog.mode = FogMode.None;
    fog.scatteringIntensity = 1.0;
    scene.ambientLight.diffuseIntensity = 0;
    wallMat.baseColor.set(0, 0, 0, 1);
    wallEntity.transform.setPosition(0, 0, -30);

    // Foreground high-density black absorbing volume at z = -8 (span [5, 11], tau = 12 => exp(-12) ≈ 6e-6)
    const frontEnt = scene.createRootEntity("AbsorbingFront30m");
    frontEnt.transform.setPosition(0, 0, -8);
    const frontVol = frontEnt.addComponent(LocalFogVolume);
    frontVol.shape = LocalFogVolumeShape.Box;
    frontVol.size.set(20, 20, 6);
    frontVol.density = 2.0;
    frontVol.albedo.set(0, 0, 0, 1);
    frontVol.edgeFalloff = 0;

    // Rear white scattering volume at z = -20 (span [17, 23])
    const rearEnt = scene.createRootEntity("RearScatter30m");
    rearEnt.transform.setPosition(0, 0, -20);
    const rearVol = rearEnt.addComponent(LocalFogVolume);
    rearVol.shape = LocalFogVolumeShape.Box;
    rearVol.size.set(20, 20, 6);
    rearVol.density = 0.2;
    rearVol.albedo.set(1, 1, 1, 1);
    rearVol.edgeFalloff = 0;

    // Large-range (30m) PointLight at z = -20 -> segStart = 0 encloses the foreground [5, 11] absorbing volume!
    const ptEnt = scene.createRootEntity("LargeRangePoint");
    ptEnt.transform.setPosition(0, 0, -20);
    const pt = ptEnt.addComponent(PointLight);
    pt.color.set(1, 1, 1, 1);
    pt.intensity = 10;
    pt.distance = 30;
    pt.volumetricScatteringIntensity = 1.0;

    // Large-range (30m) SpotLight at z = -23 pointing +Z toward camera -> 30m cone encloses BOTH rear [17, 23] and foreground [5, 11] volumes!
    const spotEnt = scene.createRootEntity("LargeRangeSpot");
    spotEnt.transform.setPosition(0, 0, -23);
    spotEnt.transform.setRotation(0, 180, 0);
    const spot = spotEnt.addComponent(SpotLight);
    spot.color.set(1, 1, 1, 1);
    spot.intensity = 12;
    spot.distance = 30;
    spot.angle = 0.6;
    spot.penumbra = 0.25;
    spot.volumetricScatteringIntensity = 1.0;

    try {
      for (const depthMode of [DepthTextureMode.PrePass, DepthTextureMode.CopyAfterOpaque]) {
        camera.depthTextureMode = depthMode;

        // 1. Large-range PointLight: unoccluded bright -> fully occluded by foreground density=2.0 black fog
        ptEnt.isActive = true;
        spotEnt.isActive = false;
        frontVol.density = 0;
        const ptUnoccluded = readRegionMean(64, 64, 2)[0];
        expect(ptUnoccluded).toBeGreaterThan(0.08);

        frontVol.density = 2.0;
        const ptBlocked = readRegionMean(64, 64, 2)[0];
        expect(ptBlocked).toBeLessThan(ptUnoccluded * 0.01);

        // 2. Large-range SpotLight: unoccluded bright -> fully occluded by foreground density=2.0 black fog
        ptEnt.isActive = false;
        spotEnt.isActive = true;
        frontVol.density = 0;
        const spotUnoccluded = readRegionMean(64, 64, 2)[0];
        expect(spotUnoccluded).toBeGreaterThan(0.08);

        frontVol.density = 2.0;
        const spotBlocked = readRegionMean(64, 64, 2)[0];
        expect(spotBlocked).toBeLessThan(spotUnoccluded * 0.01);
      }
    } finally {
      frontEnt.destroy();
      rearEnt.destroy();
      ptEnt.destroy();
      spotEnt.destroy();
    }
  });
});
