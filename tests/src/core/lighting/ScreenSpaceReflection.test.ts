import {
  BackgroundMode,
  Blitter,
  BloomEffect,
  Camera,
  CameraClearFlags,
  Color,
  DepthTextureMode,
  DiffuseMode,
  Entity,
  Logger,
  Material,
  MeshRenderer,
  ModelMesh,
  MSAASamples,
  PBRMaterial,
  PostProcess,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  ScreenSpaceReflection,
  ScreenSpaceReflectionResolution,
  Shader,
  ShaderMacro,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TonemappingEffect,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { EngineEventType } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const SIZE = 128;
const HALF = ScreenSpaceReflectionResolution.Half;
const FULL = ScreenSpaceReflectionResolution.Full;
const DNR = DepthTextureMode.DepthNormalsRoughness;
const R16F = TextureFormat.R16_SFloat;
const RGBA16F = TextureFormat.R16G16B16A16_SFloat;
const RGBA8 = TextureFormat.R8G8B8A8_UNorm;

const CUSTOM_SSR_SHADER_SRC = `Shader "Test/CustomSSR" {
  SubShader "Default" {
    Pass "DepthNormals" {
      Tags { pipelineStage = "DepthNormals" }
      DepthState = { Enabled = true; WriteEnabled = true; CompareFunction = CompareFunction.LessEqual; }
      BlendState = { Enabled = false; }
      VertexShader = rV;
      FragmentShader = rF;
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
      float material_Roughness;
      void rV(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void rF() { gl_FragColor = packDepthNormals(vec3(0.0, 1.0, 0.0), material_Roughness); }
    }
    Pass "Forward" {
      Tags { pipelineStage = "Forward" }
      VertexShader = fV;
      FragmentShader = fF;
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      #ifdef CAMERA_ENABLE_SSR
        sampler2D camera_SSRTexture;
      #endif
      vec3 material_BaseColor;
      struct Varyings { vec4 posCS; };
      Varyings fV(Attributes a) {
        Varyings v;
        v.posCS = renderer_MVPMat * vec4(a.POSITION, 1.0);
        gl_Position = v.posCS;
        return v;
      }
      void fF(Varyings v) {
        vec3 col = material_BaseColor;
        #ifdef CAMERA_ENABLE_SSR
          vec4 ssr = texture2D(camera_SSRTexture, clamp(v.posCS.xy / v.posCS.w * 0.5 + 0.5, vec2(0.0), vec2(1.0)));
          col = col * (1.0 - ssr.a) + ssr.rgb;
        #endif
        gl_FragColor = vec4(col, 1.0);
      }
    }
  }
}`;

const HDR_NAN_SHADER_SRC = `Shader "Test/HDRNanEmitter" {
  SubShader "Default" {
    Pass "Forward" {
      Tags { pipelineStage = "Forward" }
      VertexShader = v;
      FragmentShader = f;
      #include "ShaderLibrary/Common/Common.glsl"
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      float material_Zero;
      void v(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void f() { gl_FragColor = vec4(0.0 / material_Zero, 1.0 / material_Zero, -5.0, 1.0); }
    }
  }
}`;

const getPass = (cam: Camera): any => (cam._renderPipeline as any)._ssrPass ?? null;
const getDepthTex = (pass: any): Texture2D =>
  pass._linearDepthRT[1 - pass._linearDepthPingPongIndex]!.getColorTexture(0) as Texture2D;

function retainedBytes(pass: any): number {
  let bytes = 0;
  for (const rt of [pass?._prevColorPyramidRT, pass?._linearDepthRT[0], pass?._linearDepthRT[1]]) {
    for (let i = 0; rt && i < rt.colorTextureCount; i++) {
      bytes += rt.getColorTexture(i)!._memorySize;
    }
  }
  return bytes;
}

function assertUnbound(cam: Camera): void {
  expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(cam.engine._basicResources.transparentBlackTexture2D);
  expect(getPass(cam)?._traceOutRT ?? null).toBeNull();
  expect(cam.engine._macroCollection.isEnable(ShaderMacro.getByName("CAMERA_ENABLE_SSR"))).toBe(false);
}

function captureTraceRT(pass: any, engine: WebGLEngine, fn: (rt: RenderTarget) => void): void {
  const orig = pass.onFrameEnd.bind(pass);
  let hit = false;
  const spy = vi.spyOn(pass, "onFrameEnd").mockImplementation(() => {
    if (pass._traceOutRT) {
      hit = true;
      fn(pass._traceOutRT);
    }
    orig();
  });
  try {
    engine.update();
  } finally {
    spy.mockRestore();
  }
  expect(hit).toBe(true);
}

function readRegion(tex: Texture2D, x0r = 0.35, y0r = 0.68, x1r = 0.65, y1r = 0.95) {
  const x0 = Math.floor(tex.width * x0r);
  const y0 = Math.floor(tex.height * y0r);
  const rw = Math.max(1, Math.ceil(tex.width * x1r) - x0);
  const rh = Math.max(1, Math.ceil(tex.height * y1r) - y0);
  const px = new Uint8Array(rw * rh * 4);
  tex.getPixelBuffer(x0, y0, rw, rh, 0, px);
  const sum = [0, 0, 0];
  const max = [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      sum[c] += px[i + c];
      if (px[i + c] > max[c]) max[c] = px[i + c];
    }
  }
  const count = rw * rh;
  return {
    avgR: sum[0] / count,
    avgG: sum[1] / count,
    avgB: sum[2] / count,
    maxR: max[0],
    maxG: max[1],
    maxB: max[2]
  };
}

function readMaxFloatR(tex: Texture2D, x0r = 0, y0r = 0, x1r = 1, y1r = 1): number {
  const x0 = Math.floor(tex.width * x0r);
  const y0 = Math.floor(tex.height * y0r);
  const rw = Math.max(1, Math.ceil(tex.width * x1r) - x0);
  const rh = Math.max(1, Math.ceil(tex.height * y1r) - y0);
  const px = new Float32Array(rw * rh * 4);
  tex.getPixelBuffer(x0, y0, rw, rh, 0, px);
  let maxR = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] > maxR) maxR = px[i];
  }
  return maxR;
}

function readR16FDepth(tex: Texture2D): Float32Array {
  const raw = new Float32Array(tex.width * tex.height * 4);
  tex.getPixelBuffer(0, 0, tex.width, tex.height, 0, raw);
  return Float32Array.from({ length: tex.width * tex.height }, (_, i) => raw[i * 4]);
}

describe("ScreenSpaceReflection", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let gl: WebGL2RenderingContext;
  let ssrShader: Shader;
  let readbackTex: Texture2D;
  let readbackRT: RenderTarget;
  let customSSRShader: Shader;
  let root: Entity;
  let camera: Camera;
  const disposables: Array<{ destroy(force?: boolean): void; destroyed?: boolean }> = [];

  const own = <T extends { destroy(force?: boolean): void; destroyed?: boolean }>(resource: T): T => {
    disposables.push(resource);
    return resource;
  };
  const step = (frames = 2) => {
    for (let i = 0; i < frames; i++) engine.update();
  };
  const pbr = (props: Partial<PBRMaterial> = {}) => Object.assign(new PBRMaterial(engine), props);
  const addMesh = (mesh: ModelMesh, pos: [number, number, number], mat: Material) => {
    const entity = root.createChild("mesh");
    entity.transform.setPosition(pos[0], pos[1], pos[2]);
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = mesh;
    renderer.setMaterial(mat);
    return entity;
  };
  const addBox = (pos: [number, number, number], size: [number, number, number], mat: Material) =>
    addMesh(PrimitiveMesh.createCuboid(engine, size[0], size[1], size[2]), pos, mat);
  const addPlane = (pos: [number, number, number], w: number, h: number, mat: Material) =>
    addMesh(PrimitiveMesh.createPlane(engine, w, h), pos, mat);
  const trackRT = (w: number, h: number, fmt = RGBA8, sRGB = true, mip = false) => {
    const tex = own(new Texture2D(engine, w, h, fmt, mip, sRGB));
    const rt = own(new RenderTarget(engine, w, h, tex, TextureFormat.Depth24Stencil8, 1));
    if (mip) rt.autoGenerateMipmaps = false;
    return { rt, tex };
  };
  const setupFloorWall = (emissive = new Color(4, 0, 0, 1)) => {
    camera.entity.transform.setPosition(0, 1.35, 3.6);
    camera.entity.transform.lookAt(new Vector3(0, 0.35, -1.2));
    Object.assign(camera, { nearClipPlane: 0.2, farClipPlane: 50, depthTextureMode: DNR });
    const floorMat = pbr({ baseColor: new Color(0.02, 0.02, 0.02, 1), metallic: 0, roughness: 0.03 });
    const wallMat = pbr({ baseColor: new Color(0.1, 0, 0, 1), roughness: 1, emissiveColor: emissive });
    const floorEnt = addPlane([0, 0, -0.8], 10, 10, floorMat);
    const wallEnt = addBox([0, 1.85, -1.8], [3.2, 2.0, 0.4], wallMat);
    return { floorMat, floorEnt, wallMat, wallEnt };
  };

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    engine = await WebGLEngine.create({
      canvas,
      shaderCompiler: new ShaderCompiler(),
      graphicDeviceOptions: { alpha: false, stencil: true, preserveDrawingBuffer: true }
    });
    scene = engine.sceneManager.activeScene!;
    gl = engine._hardwareRenderer.gl;
    ssrShader = Shader.find("Lighting/ScreenSpaceReflection")!;
    customSSRShader = Shader.create(CUSTOM_SSR_SHADER_SRC);
    Object.assign(scene.ambientLight, {
      diffuseMode: DiffuseMode.SolidColor,
      diffuseIntensity: 0,
      specularIntensity: 0
    });
    scene.ambientLight.diffuseSolidColor.set(0, 0, 0, 1);
    readbackTex = Object.assign(new Texture2D(engine, SIZE, SIZE, RGBA8, false, true), { isGCIgnored: true });
    readbackRT = Object.assign(new RenderTarget(engine, SIZE, SIZE, readbackTex, TextureFormat.Depth24Stencil8, 1), {
      isGCIgnored: true
    });
  });

  afterAll(() => {
    readbackRT.destroy(true);
    readbackTex.destroy(true);
    customSSRShader.destroy(true);
    if (!engine.destroyed) engine.destroy();
  });

  beforeEach(() => {
    Object.assign(scene.screenSpaceReflection, {
      resolution: HALF,
      intensity: 1,
      maxRoughness: 0.5,
      maxDistance: 25,
      thickness: 0.15,
      edgeFade: 0.1
    });
    scene.ambientOcclusion.enabled = false;
    scene.background.mode = BackgroundMode.SolidColor;
    scene.background.solidColor.set(0, 0, 0, 1);
    root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.5, 4);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    camera = camEnt.addComponent(Camera);
    while (gl.getError() !== gl.NO_ERROR);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (engine._isDeviceLost) {
      const restored = new Promise<void>((resolve) => engine.once(EngineEventType.DeviceRestored, () => resolve()));
      // @ts-ignore restore shared engine if aborted mid-DeviceLost
      engine._onDeviceRestored();
      await restored;
    } else {
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
    root.destroy();
    while (disposables.length) {
      const item = disposables.pop()!;
      if (!item.destroyed) item.destroy(true);
    }
    engine._renderTargetPool.gc();
    engine.resourceManager.gc();
  });

  it("enforces Scene.screenSpaceReflection defaults, clamping, _isValid(), and independent Camera.enableScreenSpaceReflection", () => {
    const ssr = scene.screenSpaceReflection;
    const macro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");
    expect(ssr).toBeInstanceOf(ScreenSpaceReflection);
    expect("enabled" in ssr).toBe(false);
    expect("quality" in ssr).toBe(false);
    expect(HALF).toBe(0);
    expect(FULL).toBe(1);
    expect(ssr.resolution).toBe(HALF);
    expect(ssr.intensity).toBe(1);
    expect(ssr.maxRoughness).toBe(0.5);
    expect(ssr.maxDistance).toBe(25);
    expect(ssr.thickness).toBe(0.15);
    expect(ssr.edgeFade).toBe(0.1);
    expect(camera.enableScreenSpaceReflection).toBe(false);
    expect(camera.depthTextureMode).toBe(DepthTextureMode.None);

    for (const [key, lo, expLo, mid, hi, expHi] of [
      ["intensity", -2, 0, 0.4, 1.25, 1],
      ["maxRoughness", -0.5, 0, 0.4, 3, 1],
      ["maxDistance", 0.001, 0.1, 15, 2000, 1000],
      ["thickness", 0, 0.005, 0.25, 99, 5],
      ["edgeFade", -0.5, 0, 0.2, 2, 0.5]
    ] as const) {
      ssr[key] = lo;
      expect(ssr[key]).toBe(expLo);
      ssr[key] = -Infinity;
      expect(ssr[key]).toBe(expLo);
      ssr[key] = hi;
      expect(ssr[key]).toBe(expHi);
      ssr[key] = Infinity;
      expect(ssr[key]).toBe(expHi);
      ssr[key] = mid;
      ssr[key] = Number.NaN;
      expect(ssr[key]).toBe(mid);
    }

    ssr.resolution = FULL;
    camera.enableScreenSpaceReflection = true;
    expect(ssr.resolution).toBe(FULL);
    expect(camera.depthTextureMode).toBe(DepthTextureMode.None);
    expect(camera.shaderData._macroCollection.isEnable(macro)).toBe(true);
    expect(scene.shaderData._macroCollection.isEnable(macro)).toBe(false);
    expect(engine._macroCollection.isEnable(macro)).toBe(false);

    ssr.intensity = 0;
    expect(ssr._isValid()).toBe(false);
    expect(camera.shaderData._macroCollection.isEnable(macro)).toBe(true);
    ssr.intensity = 0.5;
    ssr.maxRoughness = 0;
    expect(ssr._isValid()).toBe(false);
    ssr.maxRoughness = 0.6;
    expect(ssr._isValid()).toBe(true);

    camera.enableScreenSpaceReflection = false;
    expect(camera.shaderData._macroCollection.isEnable(macro)).toBe(false);
  });

  it("eliminates PBR double compilation across state/resolution switches and keeps 3-pass SSR variants minimal", () => {
    camera.renderTarget = readbackRT;
    setupFloorWall();
    const pbrPass = Shader.find("PBR")!.subShaders[0].passes.find((p) => p.getTagValue("pipelineStage") === "Forward")!;
    const pbrSpy = vi.spyOn(pbrPass as any, "_compileShaderProgram");
    const ssrPasses = ssrShader.subShaders[0].passes as any[];
    expect(ssrPasses.map((p) => p.name)).toEqual(["BuildLinearDepth", "Trace", "CaptureColor"]);
    const spies = ssrPasses.map((p) => vi.spyOn(p, "_compileShaderProgram"));
    const ssr = scene.screenSpaceReflection;

    camera.enableScreenSpaceReflection = true;
    engine.update();
    expect(getPass(camera)._state).toBe("warmup-color");
    expect(readRegion(readbackTex).maxR).toBeLessThan(10);
    expect(pbrSpy.mock.calls.length).toBeLessThanOrEqual(1);
    pbrSpy.mockClear();

    for (const mutate of [
      () => (ssr.resolution = HALF),
      () => (ssr.resolution = FULL),
      () => (camera.depthTextureMode = DepthTextureMode.DepthNormals),
      () => (camera.depthTextureMode = DNR),
      () => (ssr.intensity = 0),
      () => {
        ssr.intensity = 1;
        ssr.maxRoughness = 0;
      },
      () => (ssr.maxRoughness = 0.5)
    ]) {
      mutate();
      step();
      assertUnbound(camera);
    }

    expect(pbrSpy).not.toHaveBeenCalled();
    expect(spies[0].mock.calls.length).toBeLessThanOrEqual(2);
    expect(spies[1].mock.calls.length).toBeLessThanOrEqual(1);
    expect(spies[2].mock.calls.length).toBeLessThanOrEqual(2);

    spies.forEach((s) => s.mockClear());
    ssr.resolution = HALF;
    step();
    ssr.resolution = FULL;
    step();
    expect(spies[0]).not.toHaveBeenCalled();
    expect(spies[1]).not.toHaveBeenCalled();
    expect(spies[2]).not.toHaveBeenCalled();
    expect(readRegion(readbackTex).maxR).toBeGreaterThan(60);
  });

  it("runs lifecycle state machine, skip paths, and discontinuity invalidation", () => {
    addPlane([0, 0, 0], 8, 8, pbr({ roughness: 0.05 }));
    engine.update();
    engine._renderTargetPool.gc();
    const baselineMem = engine.renderingStatistics.textureMemory;
    const ssr = scene.screenSpaceReflection;
    const pass = getPass(camera);
    const warnSpy = vi.spyOn(Logger, "warn");
    const expectRewarmup = () => {
      engine.update();
      expect(pass._state).toBe("warmup-color");
      assertUnbound(camera);
      engine.update();
      expect(pass._state).toBe("active");
    };

    camera.enableScreenSpaceReflection = true;
    camera.depthTextureMode = DNR;
    expectRewarmup();
    const depthTex0 = pass._linearDepthRT[0]!.getColorTexture(0)!;
    expect(depthTex0.format).toBe(R16F);
    expect(depthTex0.mipmapCount).toBe(1);
    expect(pass._prevColorPyramidRT!.getColorTexture(0)!.mipmapCount).toBeGreaterThan(1);

    for (const [off, on] of [
      [() => (camera.depthTextureMode = DepthTextureMode.None), () => (camera.depthTextureMode = DNR)],
      [() => (camera.depthTextureMode = DepthTextureMode.DepthNormals), () => (camera.depthTextureMode = DNR)],
      [() => (ssr.intensity = 0), () => (ssr.intensity = 1)],
      [() => (ssr.maxRoughness = 0), () => (ssr.maxRoughness = 0.5)]
    ]) {
      off();
      engine.update();
      expect(pass._state).toBe("skipped");
      expect(retainedBytes(pass)).toBe(0);
      expect(pass._lastFrameCount).toBe(-1);
      on();
      expectRewarmup();
    }
    expect(warnSpy).not.toHaveBeenCalled();

    const hdr = engine._hardwareRenderer.supportsRenderTargetColorFormat(RGBA16F);
    const cuts = [
      () => camera.invalidateRenderHistory(),
      () => (camera.isOrthographic = true),
      () => (camera.isOrthographic = false),
      () => (camera.nearClipPlane = 0.5),
      () => (camera.farClipPlane = 200),
      ...(hdr ? [() => (camera.enableHDR = true), () => (camera.enableHDR = false)] : []),
      () => camera.viewport.set(0, 0, 0.5, 1),
      () => camera.viewport.set(0, 0, 1, 1),
      () => (ssr.resolution = FULL),
      () => (ssr.resolution = HALF)
    ];
    for (const cut of cuts) {
      cut();
      expectRewarmup();
    }

    const skipMat = own(new UnlitMaterial(engine));
    const cubeTex = own(new TextureCube(engine, 32, RGBA8, false, false));
    const cubeRT = own(new RenderTarget(engine, 32, 32, cubeTex, TextureFormat.Depth24Stencil8, 1));
    camera.setReplacementShader(skipMat.shader);
    engine.update();
    expect(pass._state).toBe("skipped");
    expect(retainedBytes(pass)).toBeGreaterThan(0);
    expect(pass._lastFrameCount).toBeGreaterThanOrEqual(0);

    camera.resetReplacementShader();
    camera.renderTarget = cubeRT;
    engine._renderContext.camera = camera;
    (camera._renderPipeline as any).render(engine._renderContext, TextureCubeFace.PositiveX);
    engine._renderContext.camera = null!;
    camera.renderTarget = null;
    engine.update();
    expect(pass._state).toBe("active");

    const savedPyr = pass._prevColorPyramidRT;
    const savedFrame = pass._lastFrameCount;
    expect(savedPyr).not.toBeNull();
    expect(savedFrame).toBeGreaterThanOrEqual(0);
    const uintTex = own(new Texture2D(engine, 16, 16, TextureFormat.R32G32B32A32_UInt, false, false));
    uintTex.filterMode = TextureFilterMode.Point;
    const uintRT = own(new RenderTarget(engine, 16, 16, uintTex, TextureFormat.Depth24Stencil8, 1));
    Object.assign(camera, {
      renderTarget: uintRT,
      clearFlags: CameraClearFlags.Depth,
      cullingMask: 0,
      enableHDR: false,
      enablePostProcess: false
    });
    while (gl.getError() !== gl.NO_ERROR);
    engine.update();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(pass._state).toBe("skipped");
    expect(pass._prevColorPyramidRT).toBe(savedPyr);
    expect(pass._lastFrameCount).toBe(savedFrame);
    assertUnbound(camera);
    Object.assign(camera, { renderTarget: null, clearFlags: CameraClearFlags.All, cullingMask: ~0 });
    engine.update();
    expect(pass._state).toBe("active");

    camera.setReplacementShader(skipMat.shader);
    step(31);
    camera.resetReplacementShader();
    expectRewarmup();

    for (const item of [skipMat, cubeRT, cubeTex, uintRT, uintTex]) item.destroy(true);
    Object.assign(camera, { enableScreenSpaceReflection: false, depthTextureMode: DepthTextureMode.None });
    engine.update();
    expect(pass._state).toBe("disabled");
    expect(retainedBytes(pass)).toBe(0);
    engine._renderTargetPool.gc();
    expect(engine.renderingStatistics.textureMemory).toBe(baselineMem);
  });

  it("isolates multi-camera state and reclaims GPU buffers & DeviceLost listeners on disable, GC, destroy, and DeviceLost", async () => {
    addPlane([0, 0, 0], 8, 8, pbr({ roughness: 0.05 }));
    const spawn = (x: number) => {
      const entity = root.createChild("cam");
      entity.transform.setPosition(x, 1.5, 4);
      entity.transform.lookAt(new Vector3(0, 0, 0));
      return Object.assign(entity.addComponent(Camera), { depthTextureMode: DNR, enableScreenSpaceReflection: true });
    };

    const baseDeviceLostListeners = engine.listenerCount(EngineEventType.DeviceLost);
    Object.assign(camera, { depthTextureMode: DNR, enableScreenSpaceReflection: true });
    const camB = spawn(2);
    const camC = spawn(-2);
    expect(engine.listenerCount(EngineEventType.DeviceLost)).toBe(baseDeviceLostListeners + 2);

    step();
    const passA = getPass(camera);
    const passB = getPass(camB);
    const passC = getPass(camC);
    expect(passA).not.toBe(passB);
    expect(passA._state).toBe("active");
    expect(passB._state).toBe("active");
    expect(passC._state).toBe("active");

    const activePyr = passA._prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    engine.resourceManager.gc();
    expect(activePyr.destroyed).toBe(false);

    camB.entity.isActive = false;
    expect(passB._state).toBe("disabled");
    expect(retainedBytes(passB)).toBe(0);
    engine.update();
    expect(passA._state).toBe("active");

    const cTexs = [passC._prevColorPyramidRT, passC._linearDepthRT[0], passC._linearDepthRT[1]].map(
      (rt) => rt!.getColorTexture(0) as Texture2D
    );
    camC.shaderData.setTexture("camera_SSRTexture", cTexs[0]);
    camC.destroy();
    expect(engine.listenerCount(EngineEventType.DeviceLost)).toBe(baseDeviceLostListeners + 1);
    for (const tex of cTexs) {
      expect(tex.destroyed).toBe(true);
      expect(tex._getReferCount()).toBe(0);
    }

    // @ts-ignore simulate engine device loss & restore
    expect(() => engine._onDeviceLost()).not.toThrow();
    expect(passA._state).toBe("context-lost");
    expect(retainedBytes(passA)).toBe(0);
    expect(passB._state).toBe("disabled");
    engine.update();
    expect(passA._state).toBe("context-lost");

    const restored = new Promise<void>((resolve) => engine.once(EngineEventType.DeviceRestored, () => resolve()));
    // @ts-ignore
    engine._onDeviceRestored();
    await restored;
    step();
    expect(passA._state).toBe("active");
  });

  it("executes 3-pass uncapped Half/Full flow with pooled traceOutRT and zero steady-state allocations", () => {
    addPlane([0, 0, 0], 6, 6, pbr({ roughness: 0.05 }));
    const ssr = scene.screenSpaceReflection;
    const pass = getPass(camera);
    Object.assign(camera, { depthTextureMode: DNR, enableScreenSpaceReflection: true });

    for (const [fw, fh] of [
      [2048, 1024],
      [1080, 1920]
    ]) {
      const { rt, tex } = trackRT(fw, fh);
      camera.renderTarget = rt;
      for (const [res, w, h] of [
        [HALF, fw / 2, fh / 2],
        [FULL, fw, fh]
      ] as const) {
        ssr.resolution = res;
        engine.update();
        captureTraceRT(pass, engine, (traceRT) => {
          expect(traceRT.width).toBe(w);
          expect(traceRT.height).toBe(h);
        });
        const depthRT = pass._linearDepthRT[0]!;
        expect(depthRT.width).toBe(w);
        expect(depthRT.height).toBe(h);
        expect(depthRT.getColorTexture(0)!.mipmapCount).toBe(1);
        expect(pass._prevColorPyramidRT!.width).toBe(w);
        expect(pass._prevColorPyramidRT!.height).toBe(h);
      }
      camera.renderTarget = null;
      rt.destroy(true);
      tex.destroy(true);
    }

    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    const pool = engine._renderTargetPool;
    const allocSpy = vi.spyOn(pool, "allocateRenderTarget");
    const freeSpy = vi.spyOn(pool, "freeRenderTarget");
    const bytes: number[] = [];
    for (const [res, expectedSteps] of [
      [HALF, 16],
      [FULL, 24]
    ] as const) {
      ssr.resolution = res;
      step();
      bytes.push(retainedBytes(pass));
      const genMipSpy = vi.spyOn(pass._prevColorPyramidRT!.getColorTexture(0) as Texture2D, "generateMipmaps");
      blitSpy.mockClear();
      engine.update();
      const calls = blitSpy.mock.calls.filter((c) => c[5]?.shader === ssrShader);
      expect(calls.map((c) => c[6])).toEqual([0, 1, 2]);
      expect((calls[1][5] as Material).shaderData.getVector3("material_SSRTraceParams").y).toBe(expectedSteps);
      expect(allocSpy).toHaveBeenCalled();
      expect(freeSpy).toHaveBeenCalledWith(calls[1][2]);
      expect(genMipSpy).toHaveBeenCalledTimes(1);
      genMipSpy.mockRestore();
      assertUnbound(camera);
    }
    expect(bytes[0]).toBeGreaterThan(0);
    expect(bytes[0]).toBeLessThan(bytes[1]);

    vi.restoreAllMocks();
    const rhi = engine._hardwareRenderer;
    const texSpy = vi.spyOn(rhi, "createPlatformTexture2D");
    const rtSpy = vi.spyOn(rhi, "createPlatformRenderTarget");
    step(5);
    expect(texSpy).not.toHaveBeenCalled();
    expect(rtSpy).not.toHaveBeenCalled();
  });

  it("adds strictly zero MSAA resolves relative to SSR Off across PBR, opaqueTexture refraction, and HDR+PostProcess", () => {
    Object.assign(camera, { msaaSamples: MSAASamples.FourX, depthTextureMode: DNR });
    addPlane([0, 0, 0], 8, 8, pbr({ roughness: 0.08 }));
    addPlane([0, 0.3, 0], 4, 4, pbr({ transmission: 0.8, baseColor: new Color(0.4, 0.7, 0.9, 1), roughness: 0.08 }));
    const pp = root.createChild("pp").addComponent(PostProcess);
    pp.addEffect(BloomEffect)!.enabled = true;
    pp.addEffect(TonemappingEffect)!.enabled = true;

    const blitSpy = vi.spyOn(gl, "blitFramebuffer");
    const measure = (enabled: boolean) => {
      camera.enableScreenSpaceReflection = enabled;
      step();
      if (enabled) expect(getPass(camera)._state).toBe("active");
      blitSpy.mockClear();
      engine.update();
      return blitSpy.mock.calls.length;
    };
    for (const [opaqueTextureEnabled, enableHDR, enablePostProcess] of [
      [false, false, false],
      [true, false, false],
      [false, true, true]
    ] as const) {
      Object.assign(camera, { opaqueTextureEnabled, enableHDR, enablePostProcess });
      expect(measure(true) - measure(false)).toBe(0);
    }
  });

  it("renders aligned reflections across Half/Full, LDR SRGB8_ALPHA8 & HDR RGBA16F, all parameters, Orthographic, and sky-only", () => {
    camera.renderTarget = readbackRT;
    const { floorMat, floorEnt, wallMat, wallEnt } = setupFloorWall();
    const ssr = scene.screenSpaceReflection;
    const pass = getPass(camera);
    const supportsHDR = engine._hardwareRenderer.supportsRenderTargetColorFormat(RGBA16F);
    const sampleFloor = (x0?: number, y0?: number, x1?: number, y1?: number) => {
      step();
      return readRegion(readbackTex, x0, y0, x1, y1);
    };
    const offFloor = sampleFloor();
    const expectOff = () => expect(Math.abs(sampleFloor().avgR - offFloor.avgR)).toBeLessThan(3);

    camera.enableScreenSpaceReflection = true;
    for (const [res, hdr] of [
      [HALF, false],
      [HALF, true],
      [FULL, false],
      [FULL, true]
    ] as const) {
      ssr.resolution = res;
      camera.enableHDR = hdr;
      engine.update();
      captureTraceRT(pass, engine, (rt) => {
        const tex = rt.getColorTexture(0)!;
        const expectHDR = hdr && supportsHDR;
        expect(rt.colorTextureCount).toBe(1);
        expect(tex.format).toBe(expectHDR ? RGBA16F : RGBA8);
        expect(tex.isSRGBColorSpace).toBe(!expectHDR);
      });
      expect(readRegion(readbackTex).maxR).toBeGreaterThan(offFloor.maxR + 60);
    }

    // LDR SRGB8_ALPHA8 dark-tone fidelity (linear 0.0016 -> >= 4/255) & tiny positive HDR intensity (0.0005)
    Object.assign(floorMat, { baseColor: new Color(1, 1, 1, 1), metallic: 1, roughness: 0.02 });
    wallMat.emissiveColor = new Color(0.0016, 0, 0, 1);
    camera.enableHDR = false;
    expect(sampleFloor(0.3, 0.65, 0.7, 0.92).maxR).toBeGreaterThanOrEqual(4);
    if (supportsHDR) {
      camera.enableHDR = true;
      wallMat.emissiveColor = new Color(2000, 0, 0, 1);
      ssr.intensity = 0.0005;
      engine.update();
      captureTraceRT(pass, engine, (rt) => {
        expect(readMaxFloatR(rt.getColorTexture(0) as Texture2D)).toBeGreaterThan(0.05);
      });
      ssr.intensity = 1;
      camera.enableHDR = false;
    }
    Object.assign(floorMat, { baseColor: new Color(0.02, 0.02, 0.02, 1), metallic: 0, roughness: 0.03 });
    wallMat.emissiveColor = new Color(4, 0, 0, 1);

    // intensity, maxRoughness, maxDistance, edgeFade
    const fullInt = sampleFloor();
    ssr.intensity = 0.25;
    const quarterInt = sampleFloor();
    expect(quarterInt.avgR).toBeLessThan(fullInt.avgR * 0.75);
    expect(quarterInt.maxR).toBeGreaterThan(offFloor.maxR + 10);
    ssr.intensity = 0;
    expectOff();
    ssr.intensity = 1;

    floorMat.roughness = 0.44;
    expect(sampleFloor().maxR).toBeGreaterThan(offFloor.maxR + 20);
    floorMat.roughness = 0.55;
    expectOff();
    floorMat.roughness = 0.03;

    // Half-res roughness-cap bleed boundary: rough side (0.7) adjacent to glossy (0.02) has zero bleed at the seam.
    expect(scene.shaderData.getFloat("scene_SSRMaxRoughness")).toBe(0.5);
    ssr.maxRoughness = 0.75;
    expect(scene.shaderData.getFloat("scene_SSRMaxRoughness")).toBe(0.75);
    ssr.maxRoughness = 0.5;
    expect(scene.shaderData.getFloat("scene_SSRMaxRoughness")).toBe(0.5);

    ssr.resolution = HALF;
    floorEnt.isActive = false;
    const glossyHalf = addPlane(
      [-2.5, 0, -0.8],
      5,
      10,
      pbr({ baseColor: new Color(0.02, 0.02, 0.02, 1), metallic: 0, roughness: 0.02 })
    );
    const roughHalf = addPlane(
      [2.5, 0, -0.8],
      5,
      10,
      pbr({ baseColor: new Color(0.02, 0.02, 0.02, 1), metallic: 0, roughness: 0.7 })
    );
    camera.enableScreenSpaceReflection = false;
    const offRoughMaxR = sampleFloor(0.5, 0.68, 0.8, 0.95).maxR;
    camera.enableScreenSpaceReflection = true;
    step();
    expect(readRegion(readbackTex, 0.2, 0.68, 0.5, 0.95).maxR).toBeGreaterThan(60);
    expect(readRegion(readbackTex, 0.5, 0.68, 0.8, 0.95).maxR).toBe(offRoughMaxR);
    glossyHalf.destroy();
    roughHalf.destroy();
    floorEnt.isActive = true;
    ssr.resolution = FULL;

    ssr.maxDistance = 0.5;
    expectOff();
    ssr.maxDistance = 25;

    wallEnt.transform.setScale(3.5, 1, 1);
    ssr.edgeFade = 0;
    const noFade = sampleFloor(0.02, 0.7, 0.14, 0.92);
    ssr.edgeFade = 0.5;
    expect(noFade.maxR).toBeGreaterThan(60);
    expect(sampleFloor(0.02, 0.7, 0.14, 0.92).avgR).toBeLessThan(noFade.avgR * 0.5);
    ssr.edgeFade = 0.1;
    wallEnt.transform.setScale(1, 1, 1);

    // Orthographic, camera-facing reflection (reflDirVS.z > 0) + thickness, and sky-only zeroing
    Object.assign(camera, { isOrthographic: true, orthographicSize: 2.5, enableScreenSpaceReflection: false });
    const orthoOff = sampleFloor();
    camera.enableScreenSpaceReflection = true;
    expect(sampleFloor().maxR).toBeGreaterThan(orthoOff.maxR + 30);
    camera.isOrthographic = false;

    wallEnt.isActive = false;
    floorEnt.transform.setPosition(0, 0, 0);
    floorEnt.transform.setRotation(90, 0, 0);
    Object.assign(floorMat, { baseColor: new Color(1, 1, 1, 1), metallic: 1, roughness: 0.02 });
    const fgBox = addBox([-0.38, 0, 3.85], [0.3, 1.0, 0.1], wallMat);
    camera.entity.transform.setPosition(0, 0, 5);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.nearClipPlane = 1;
    expect(sampleFloor(0.42, 0.35, 0.5, 0.65).maxR).toBeGreaterThan(100);

    // Depth-behind-foreground thickness tolerance: small thickness rejects false hit, large thickness accepts it
    floorEnt.transform.setPosition(0, 0, -2.0);
    fgBox.transform.setPosition(-0.55, 0, 3.6);
    ssr.thickness = 0.05;
    expect(sampleFloor(0.36, 0.4, 0.44, 0.6).maxR).toBeLessThan(15);
    ssr.thickness = 4.0;
    expect(sampleFloor(0.36, 0.4, 0.44, 0.6).maxR).toBeGreaterThan(60);
    ssr.thickness = 0.15;
    fgBox.destroy();

    camera.entity.transform.setPosition(0, 4, 20);
    camera.entity.transform.lookAt(new Vector3(0, 4, 30));
    engine.update();
    captureTraceRT(pass, engine, (rt) => {
      const tex = rt.getColorTexture(0) as Texture2D;
      const buf =
        tex.format === RGBA8
          ? new Uint8Array(tex.width * tex.height * 4)
          : new Float32Array(tex.width * tex.height * 4);
      tex.getPixelBuffer(0, 0, tex.width, tex.height, 0, buf);
      expect(buf.every((v) => v === 0)).toBe(true);
    });
  });

  it("maintains hole-free static-jitter-free diagonal reflections under Full and short-ray contact under Half", () => {
    const W = 512;
    const H = 384;
    const { rt, tex } = trackRT(W, H);
    camera.entity.transform.setPosition(1.6, 2.0, 4.4);
    camera.entity.transform.lookAt(new Vector3(0, 0.7, -1.5));
    Object.assign(camera, {
      nearClipPlane: 0.2,
      farClipPlane: 50,
      enableHDR: true,
      depthTextureMode: DNR,
      renderTarget: rt
    });
    const floor = addPlane([0, 0, -1], 14, 14, pbr({ baseColor: new Color(0, 0, 0, 1), metallic: 0, roughness: 0.02 }));
    const pillarMat = pbr({ roughness: 1, emissiveColor: new Color(4, 0, 0, 1) });
    const pillar = addBox([-0.6, 1.8, -2.2], [1.0, 3.6, 1.0], pillarMat);
    const grab = () => {
      const buf = new Uint8Array(W * H * 4);
      tex.getPixelBuffer(0, 0, W, H, 0, buf);
      return buf;
    };

    step();
    const offPx = grab();
    camera.enableScreenSpaceReflection = true;
    scene.screenSpaceReflection.resolution = FULL;
    step(3);
    const frameA = grab();
    step();
    const frameB = grab();

    let zeroGapRows = 0;
    let totalRows = 0;
    let diffSum = 0;
    for (let y = 0; y < H; y++) {
      let firstX = -1;
      let lastX = -1;
      let redCount = 0;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (offPx[i] > 10) continue;
        diffSum += Math.abs(frameA[i] - frameB[i]);
        if (frameA[i] > 80) {
          if (firstX === -1) firstX = x;
          lastX = x;
          redCount++;
        }
      }
      if (redCount >= 16) {
        totalRows++;
        let gaps = 0;
        for (let x = firstX + 2; x <= lastX - 2; x++) {
          if (offPx[(y * W + x) * 4] <= 10 && frameA[(y * W + x) * 4] < 40) gaps++;
        }
        if (gaps === 0) zeroGapRows++;
      }
    }
    expect(totalRows).toBeGreaterThan(80);
    expect(zeroGapRows).toBe(totalRows);
    expect(diffSum).toBe(0);

    floor.destroy();
    pillar.destroy();
    camera.entity.transform.setPosition(0, 0.9, 1.8);
    camera.entity.transform.lookAt(new Vector3(0, 0.1, -0.5));
    addPlane([0, 0, -0.4], 4, 4, pbr({ baseColor: new Color(0.5, 0.5, 0.5, 1), metallic: 0.85, roughness: 0.02 }));
    addBox([0, 0.45, -0.65], [1.4, 0.9, 0.25], pillarMat);
    scene.screenSpaceReflection.resolution = HALF;
    step();
    expect(readRegion(tex, 0.35, 0.62, 0.65, 0.88).maxR).toBeGreaterThan(80);
  });

  it("supports direct camera_SSRTexture sampling under CAMERA_ENABLE_SSR and preserves opted-out Sheen specular", () => {
    camera.renderTarget = readbackRT;
    camera.entity.transform.setPosition(0, 1.35, 3.6);
    camera.entity.transform.lookAt(new Vector3(0, 0.35, -1.2));
    Object.assign(camera, { nearClipPlane: 0.2, farClipPlane: 50, depthTextureMode: DNR });
    const wall = addBox([0, 1.85, -1.8], [3.2, 2.0, 0.4], pbr({ roughness: 1, emissiveColor: new Color(4, 0, 0, 1) }));
    const floorMat = own(new Material(engine, customSSRShader));
    floorMat.shaderData.setVector3("material_BaseColor", new Vector3(0, 0, 0.25));
    floorMat.shaderData.setFloat("material_Roughness", 0.03);
    const floor = addPlane([0, 0, -0.8], 10, 10, floorMat);

    camera.enableScreenSpaceReflection = true;
    for (const res of [HALF, FULL]) {
      scene.screenSpaceReflection.resolution = res;
      step();
      expect(readRegion(readbackTex).maxR).toBeGreaterThan(80);
      assertUnbound(camera);
    }
    floorMat.shaderData.setFloat("material_Roughness", 0.9);
    step();
    const rough = readRegion(readbackTex);
    expect(rough.maxR).toBeLessThan(5);
    expect(rough.avgB).toBeGreaterThan(40);
    floor.destroy();
    wall.destroy();

    camera.entity.transform.setPosition(0, 0, 3);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.enableScreenSpaceReflection = false;
    const blackAO = own(new Texture2D(engine, 1, 1, RGBA8, false, false));
    blackAO.setPixelBuffer(new Uint8Array([0, 0, 0, 255]));
    const sheenMat = pbr({ baseColor: new Color(0, 0, 0, 1), roughness: 1, occlusionTexture: blackAO });
    Object.assign(sheenMat, { sheenColor: new Color(1, 1, 1, 1), sheenRoughness: 0.8 });
    addMesh(PrimitiveMesh.createSphere(engine, 1), [0, 0, 0], sheenMat);
    const sheenR = () => readRegion(readbackTex, 0, 0, 1, 1).maxR;

    engine.update();
    const sheenOff = sheenR();
    expect(sheenOff).toBeGreaterThan(20);
    camera.enableScreenSpaceReflection = true;
    step();
    expect(sheenR()).toBe(sheenOff);
    camera.enableScreenSpaceReflection = false;
    engine.update();
    expect(sheenR()).toBe(sheenOff);
  });

  it("reflects opaque, Unlit, instanced, and custom DepthNormals contributors while excluding transparent, matte, and transmissive receivers", () => {
    camera.renderTarget = readbackRT;
    camera.entity.transform.setPosition(0, 1.4, 3.6);
    camera.entity.transform.lookAt(new Vector3(0, 0.2, -1.2));
    camera.depthTextureMode = DepthTextureMode.PrePass | DNR;
    scene.ambientOcclusion.enabled = true;
    const floorMat = pbr({ baseColor: new Color(0.02, 0.02, 0.02, 1), metallic: 1, roughness: 0.02 });
    addPlane([0, 0, -0.4], 8, 8, floorMat);

    const unlit = Object.assign(new UnlitMaterial(engine), { baseColor: new Color(0, 4, 0, 1) });
    const beacon = addBox([-1.3, 1.2, -1.8], [1.4, 2.0, 0.3], unlit);
    const sharedBox = own(PrimitiveMesh.createCuboid(engine, 1.0, 2.0, 0.3));
    const instMat = pbr({ roughness: 1, emissiveColor: new Color(4, 0, 0, 1) });
    const instEnts = [0, 2.2].map((x) => addMesh(sharedBox, [x, 1.2, -1.8], instMat));
    const customMat = own(new Material(engine, customSSRShader));
    customMat.shaderData.setVector3("material_BaseColor", new Vector3(0, 0, 4));
    customMat.shaderData.setFloat("material_Roughness", 1.0);
    const customEnt = addBox([1.3, 1.2, -1.8], [1.2, 2.0, 0.3], customMat);

    const instSpy = vi.spyOn(engine._batcherManager.instanceBuffer, "upload");
    camera.enableScreenSpaceReflection = true;
    step();
    expect(instSpy).toHaveBeenCalled();
    expect(readRegion(readbackTex, 0.15, 0.66, 0.36, 0.88).maxG).toBeGreaterThan(60);
    expect(readRegion(readbackTex, 0.42, 0.66, 0.58, 0.88).maxR).toBeGreaterThan(60);
    expect(readRegion(readbackTex, 0.65, 0.66, 0.85, 0.88).maxB).toBeGreaterThan(60);

    instEnts.forEach((e) => e.destroy());
    customEnt.destroy();
    beacon.transform.setPosition(0, 1.2, -1.8);
    beacon.transform.setScale(2.5, 1, 1);
    const sampleGreen = (x0 = 0.62, y0 = 0.72, x1 = 0.8, y1 = 0.92) => {
      step();
      return readRegion(readbackTex, x0, y0, x1, y1);
    };

    const coverMat = pbr({ isTransparent: true, baseColor: new Color(0, 0, 0, 0.96), roughness: 0.02 });
    const cover = addBox([1.1, 0.05, -0.3], [1.8, 0.08, 3.0], coverMat);
    expect(sampleGreen(0.25, 0.65, 0.42, 0.85).maxG).toBeGreaterThan(60);
    expect(readRegion(readbackTex, 0.66, 0.65, 0.82, 0.8).maxG).toBeLessThan(20);
    cover.destroy();

    const waterMat = pbr({ isTransparent: true, baseColor: new Color(0.02, 0.05, 0.08, 0.25), roughness: 0.58 });
    const water = addPlane([1.8, 0.3, 0], 3.2, 6.0, waterMat);
    expect(sampleGreen().maxG).toBeGreaterThan(40);
    water.destroy();

    addPlane([1.8, 0.05, 0], 3.2, 6.0, pbr({ baseColor: new Color(0.02, 0.05, 0.08, 1), roughness: 0.95 }));
    expect(sampleGreen().maxG).toBeLessThan(20);

    Object.assign(floorMat, { metallic: 0, ior: 1.8, transmission: 0.8 });
    camera.opaqueTextureEnabled = true;
    camera.enableScreenSpaceReflection = false;
    const transOff = sampleGreen(0.25, 0.65, 0.42, 0.85).avgG;
    camera.enableScreenSpaceReflection = true;
    expect(Math.abs(sampleGreen(0.25, 0.65, 0.42, 0.85).avgG - transOff)).toBeLessThanOrEqual(1);
  });

  it("degrades silently when R16_SFloat or RGBA16F is unsupported, rejects oblique projections, sanitizes HDR NaN/Inf/negatives, and clamps farClip > 65000", () => {
    camera.renderTarget = readbackRT;
    const { floorMat, wallEnt } = setupFloorWall(new Color(12, 0, 0, 1));
    Object.assign(floorMat, { baseColor: new Color(1, 1, 1, 1), metallic: 1, roughness: 0.02 });
    Object.assign(camera, { farClipPlane: 100000, enableHDR: true, enableScreenSpaceReflection: true });
    const pass = getPass(camera);
    const rhi = engine._hardwareRenderer;
    const origSupports = rhi.supportsRenderTargetColorFormat.bind(rhi);

    for (const blocked of [R16F, RGBA16F]) {
      const mock = vi
        .spyOn(rhi, "supportsRenderTargetColorFormat")
        .mockImplementation((f) => f !== blocked && origSupports(f));
      const warnSpy = vi.spyOn(Logger, "warn");
      try {
        expect(() => step()).not.toThrow();
        expect(pass._state).toBe("skipped");
        expect(retainedBytes(pass)).toBe(0);
        expect(pass._lastFrameCount).toBe(-1);
        expect(pass._prevColorPyramidRT).toBeNull();
        expect(pass._linearDepthRT[0]).toBeNull();
        expect(pass._linearDepthRT[1]).toBeNull();
        expect(warnSpy).not.toHaveBeenCalled();
        assertUnbound(camera);
      } finally {
        mock.mockRestore();
        warnSpy.mockRestore();
      }
      engine.update();
      expect(pass._state).toBe("warmup-color");
      engine.update();
      expect(pass._state).toBe("active");
      expect(pass._linearDepthRT[0]!.getColorTexture(0)!.format).toBe(R16F);
      expect(readRegion(readbackTex).maxR).toBeGreaterThan(60);
    }

    // Custom projection: asymmetric frustum (e[8]) stays active; oblique (e[2]) skips & releases, then recovers.
    const baseProj = camera.projectionMatrix.clone();
    const asymMat = baseProj.clone();
    asymMat.elements[8] = 0.05;
    camera.projectionMatrix = asymMat;
    engine.update();
    expect(pass._state).toBe("active");

    const obliqueMat = baseProj.clone();
    obliqueMat.elements[2] = 0.04;
    camera.projectionMatrix = obliqueMat;
    engine.update();
    expect(pass._state).toBe("skipped");
    expect(retainedBytes(pass)).toBe(0);
    assertUnbound(camera);

    camera.resetProjectionMatrix();
    step();
    expect(pass._state).toBe("active");
    expect(readRegion(readbackTex).maxR).toBeGreaterThan(60);

    // Signed-float RGBA16F direct RT + RGBA16F color pyramid: verify -5.0 exists in source and sanitizes to 0.
    const nanShader = own(Shader.create(HDR_NAN_SHADER_SRC));
    const nanMat = own(new Material(engine, nanShader));
    nanMat.shaderData.setFloat("material_Zero", 0);
    wallEnt.isActive = false;
    const nanWall = addBox([0, 1.85, -1.8], [3.2, 2.0, 0.4], nanMat);
    const { rt: hdrRT, tex: hdrTex } = trackRT(SIZE, SIZE, RGBA16F, false);
    const noR11Mock = vi
      .spyOn(rhi, "supportsRenderTargetColorFormat")
      .mockImplementation((f) => f !== TextureFormat.R11G11B10_UFloat && origSupports(f));
    try {
      camera.renderTarget = hdrRT;
      camera.enableHDR = false;
      for (const res of [HALF, FULL]) {
        scene.screenSpaceReflection.resolution = res;
        step();
        const srcBuf = new Float32Array(SIZE * SIZE * 4);
        hdrTex.getPixelBuffer(0, 0, SIZE, SIZE, 0, srcBuf);
        let minSrcB = Infinity;
        for (let i = 2; i < srcBuf.length; i += 4) {
          if (srcBuf[i] < minSrcB) minSrcB = srcBuf[i];
        }
        expect(minSrcB).toBe(-5);

        const pyrTex = pass._prevColorPyramidRT!.getColorTexture(0) as Texture2D;
        expect(pyrTex.format).toBe(RGBA16F);
        const buf = new Float32Array(pyrTex.width * pyrTex.height * 4);
        pyrTex.getPixelBuffer(0, 0, pyrTex.width, pyrTex.height, 0, buf);
        let nonFinite = 0;
        let minCh = Infinity;
        let maxCh = -Infinity;
        let maxAbsBlue = 0;
        for (let i = 0; i < buf.length; i += 4) {
          for (let c = 0; c < 3; c++) {
            const v = buf[i + c];
            if (!Number.isFinite(v)) nonFinite++;
            if (v < minCh) minCh = v;
            if (v > maxCh) maxCh = v;
          }
          const absB = Math.abs(buf[i + 2]);
          if (absB > maxAbsBlue) maxAbsBlue = absB;
        }
        expect(nonFinite).toBe(0);
        expect(minCh).toBeGreaterThanOrEqual(0);
        expect(maxCh).toBeLessThanOrEqual(64512);
        expect(maxAbsBlue).toBe(0);
      }
    } finally {
      noR11Mock.mockRestore();
      camera.renderTarget = readbackRT;
      nanWall.destroy();
    }

    camera.enableHDR = false;
    scene.background.solidColor.set(0, 0, 1, 1);
    camera.invalidateRenderHistory();
    step(3);
    for (const depth of readR16FDepth(getDepthTex(pass))) {
      expect(Number.isFinite(depth)).toBe(true);
      expect(depth).toBeLessThanOrEqual(65000);
    }
    expect(readRegion(readbackTex).maxB).toBeLessThan(15);
  });

  it("handles odd/rectangular/fractional linearDepthRT, Half/Full mipmaps, split-screen isolation, direct HDR RT, and zero-viewport guard", () => {
    const ssr = scene.screenSpaceReflection;
    const pass = getPass(camera);
    camera.entity.transform.setPosition(0, 0, 0);
    camera.entity.transform.setRotation(0, 0, 0);
    Object.assign(camera, { farClipPlane: 100, isOrthographic: true, orthographicSize: 1 });
    Object.assign(camera, { depthTextureMode: DNR, enableScreenSpaceReflection: true });

    const box = addBox([0, 0, -3], [4, 4, 1], pbr({ roughness: 0.05 }));
    for (const [w, h] of [
      [3, 5],
      [1, 1],
      [16, 64]
    ]) {
      camera.renderTarget = trackRT(w, h).rt;
      for (const res of [HALF, FULL]) {
        ssr.resolution = res;
        step();
        const scale = res === FULL ? 1 : 0.5;
        const expW = Math.max(1, Math.floor(w * scale));
        const expH = Math.max(1, Math.floor(h * scale));
        const depth = getDepthTex(pass);
        const mips = pass._prevColorPyramidRT!.getColorTexture(0)!.mipmapCount;
        expect(depth.width).toBe(expW);
        expect(depth.height).toBe(expH);
        expect(depth.mipmapCount).toBe(1);
        expect(Math.max(expW, expH) === 1 ? mips === 1 : mips > 1).toBe(true);
        for (const v of readR16FDepth(depth)) expect(v).toBeCloseTo(2.5, 1);
      }
      camera.renderTarget = null;
    }
    box.destroy();

    camera.entity.transform.setPosition(0, 0, 5);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    Object.assign(camera, { isOrthographic: false, nearClipPlane: 0.5, fieldOfView: 75 });
    camera.renderTarget = trackRT(32, 8).rt;
    camera.viewport.w = 7.75 / 8;
    ssr.resolution = HALF;
    const bar = addBox([0, 1.95, 2], [20, 0.35, 0.2], pbr({ emissiveColor: new Color(1, 0, 0, 1) }));
    step();
    expect((camera._renderPipeline as any)._depthPrepass.renderTarget.getColorTexture(0).height).toBe(7);
    expect(Math.min(...Array.from(readR16FDepth(getDepthTex(pass))))).toBeLessThan(10);

    camera.viewport.w = 0.5 / 8;
    while (gl.getError() !== gl.NO_ERROR);
    engine.update();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(pass._state).toBe("skipped");
    expect(pass._lastFrameCount).toBe(-1);

    bar.destroy();
    camera.renderTarget = null;
    camera.viewport.set(0, 0, 1, 1);

    // Hardware color mipmaps (mips 0..3) & odd-width 101x64 split-screen isolation across Half & Full
    const { rt: oddRT } = trackRT(101, 64, RGBA8, false, true);
    Object.assign(camera, { renderTarget: oddRT, priority: 1, cullingMask: ~(1 << 5) });
    camera.viewport.set(0, 0, 0.5, 1);
    scene.background.solidColor.set(0, 0, 1, 1);
    const camR = Object.assign(root.createChild("rightCam").addComponent(Camera), { renderTarget: oddRT, priority: 0 });
    camR.cullingMask = 1 << 5;
    camR.viewport.set(0.5, 0, 0.5, 1);
    camR.entity.transform.setPosition(0, 0, 3);
    camR.entity.transform.lookAt(new Vector3(0, 0, 0));
    const red = addPlane(
      [0, 0, 0],
      20,
      20,
      Object.assign(new UnlitMaterial(engine), { baseColor: new Color(1, 0, 0, 1) })
    );
    red.transform.setRotation(90, 0, 0);
    red.layer = 1 << 5;

    for (const res of [HALF, FULL]) {
      ssr.resolution = res;
      engine.update();
      const pyrOdd = pass._prevColorPyramidRT!.getColorTexture(0) as Texture2D;
      const genSpy = vi.spyOn(pyrOdd, "generateMipmaps");
      step();
      expect(genSpy).toHaveBeenCalledTimes(2);
      genSpy.mockRestore();
      const isByte = pyrOdd.format === RGBA8;
      for (let mip = 0; mip <= 3; mip++) {
        const px = isByte ? new Uint8Array(4) : new Float32Array(4);
        const mx = Math.floor(Math.max(1, pyrOdd.width >> mip) / 2);
        const my = Math.floor(Math.max(1, pyrOdd.height >> mip) / 2);
        pyrOdd.getPixelBuffer(mx, my, 1, 1, mip, px);
        expect(px[2] * (isByte ? 1 / 255 : 1)).toBeGreaterThan(0.2);
      }
      const { rt: readRT, tex: readTex } = trackRT(pyrOdd.width, pyrOdd.height);
      engine._renderContext.camera = camera;
      Blitter.blitTexture(engine, pyrOdd, readRT);
      engine._renderContext.camera = null!;
      const sampled = readRegion(readTex, 0, 0, 1, 1);
      expect(sampled.maxB).toBeGreaterThan(200);
      expect(sampled.maxR).toBe(0);
    }
    camR.entity.destroy();
    red.destroy();

    const pyrRT = pass._prevColorPyramidRT as RenderTarget;
    camera.viewport.set(0, 0, 0, 1);
    expect(pass.onPrepare(engine._renderContext, false, false, true)).toBe(false);
    expect(pass._state).toBe("skipped");
    expect(pass._lastFrameCount).toBe(-1);
    expect(pyrRT.destroyed).toBe(false);
    assertUnbound(camera);
    camera.enableScreenSpaceReflection = false;
    expect(pyrRT.destroyed).toBe(true);
    expect(pass._state).toBe("disabled");

    if (engine._hardwareRenderer.supportsRenderTargetColorFormat(RGBA16F)) {
      scene.background.solidColor.set(0, 0, 0, 1);
      camera.viewport.set(0, 0, 1, 1);
      Object.assign(camera, { cullingMask: ~0, fieldOfView: 45 });
      const { floorMat } = setupFloorWall(new Color(8, 0, 0, 1));
      Object.assign(floorMat, { baseColor: new Color(1, 1, 1, 1), metallic: 1, roughness: 0.02 });
      const { rt: hdrRT, tex: hdrTex } = trackRT(SIZE, SIZE, RGBA16F, false);
      Object.assign(camera, { renderTarget: hdrRT, enableHDR: false, enableScreenSpaceReflection: true });
      ssr.resolution = HALF;
      engine.update();
      captureTraceRT(pass, engine, (rt) => expect(rt.getColorTexture(0)!.format).toBe(RGBA16F));
      expect(readMaxFloatR(hdrTex, 0.25, 0.65, 0.75, 0.95)).toBeGreaterThan(2.0);
    }
  });
});
