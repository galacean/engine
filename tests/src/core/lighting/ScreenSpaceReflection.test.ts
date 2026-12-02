import {
  BackgroundMode,
  Blitter,
  BloomEffect,
  Camera,
  Color,
  DepthTextureMode,
  DiffuseMode,
  Engine,
  Entity,
  Logger,
  Material,
  MeshRenderer,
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
  TextureFormat,
  TextureWrapMode,
  TonemappingEffect,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { EngineEventType } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, describe, expect, it, vi } from "vitest";

function drainGlErrors(gl: WebGL2RenderingContext): number[] {
  const errors: number[] = [];
  let err = gl.getError();
  while (err !== gl.NO_ERROR) {
    errors.push(err);
    err = gl.getError();
  }
  return errors;
}

const SSRState = {
  Disabled: "disabled",
  Skipped: "skipped",
  WarmupColor: "warmup-color",
  Active: "active",
  ContextLost: "context-lost"
} as const;

function getSSRPass(cam: Camera): any {
  return (cam._renderPipeline as any)._ssrPass ?? null;
}

function getSSRPassIndex(ssrPass: any, passName: string): number {
  const index = (ssrPass._material.shader.subShaders[0] as any).passes.findIndex((p: any) => p.name === passName);
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

function mockPackedDepthRG8(engine: WebGLEngine) {
  const rhi = engine._hardwareRenderer;
  const supportsFormat = rhi.supportsRenderTargetColorFormat.bind(rhi);
  return vi.spyOn(rhi, "supportsRenderTargetColorFormat").mockImplementation((format) => {
    return format !== TextureFormat.R16_SFloat && supportsFormat(format);
  });
}

function mockUnsupportedRGBA16F(engine: WebGLEngine) {
  const rhi = engine._hardwareRenderer;
  const supportsFormat = rhi.supportsRenderTargetColorFormat.bind(rhi);
  return vi.spyOn(rhi, "supportsRenderTargetColorFormat").mockImplementation((format) => {
    return format !== TextureFormat.R16G16B16A16_SFloat && supportsFormat(format);
  });
}

function mockDepthOnly(engine: WebGLEngine) {
  const rhi = engine._hardwareRenderer;
  const supportsFormat = rhi.supportsTextureFormat.bind(rhi);
  return vi.spyOn(rhi, "supportsTextureFormat").mockImplementation((format) => {
    return format !== TextureFormat.Depth24Stencil8 && supportsFormat(format);
  });
}

function isSSRActiveForCamera(cam: Camera): boolean {
  const ssrPass = getSSRPass(cam);
  return Boolean(ssrPass && ssrPass._state === SSRState.Active);
}

function assertUnboundAtFrameEnd(cam: Camera): void {
  expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(cam.engine._basicResources.transparentBlackTexture2D);
  const ssrPass = getSSRPass(cam);
  if (ssrPass) {
    expect(ssrPass._traceExecutor._traceOutRT).toBeNull();
  }
  const engineMacros = cam.engine._macroCollection;
  for (const macroName of ["CAMERA_ENABLE_SSR", "SSR_PACKED_DEPTH_RG8"]) {
    expect(engineMacros.isEnable(ShaderMacro.getByName(macroName))).toBe(false);
  }
}

function captureTraceOutRT(ssrPass: any, engine: WebGLEngine, inspect: (traceOutRT: RenderTarget) => void): void {
  const origFrameEnd = ssrPass.onFrameEnd.bind(ssrPass);
  let captured = false;
  const spy = vi.spyOn(ssrPass, "onFrameEnd").mockImplementation(() => {
    const rt = ssrPass._traceExecutor._traceOutRT as RenderTarget | null;
    if (rt) {
      captured = true;
      inspect(rt);
    }
    origFrameEnd();
  });
  try {
    engine.update();
  } finally {
    spy.mockRestore();
  }
  expect(captured).toBe(true);
}

function getSSRRetainedBytes(ssrPass: any): number {
  if (!ssrPass) return 0;
  const res = ssrPass._resources;
  const rts: Array<RenderTarget | null | undefined> = [
    res.prevColorPyramidRT,
    res.linearDepthRT[0],
    res.linearDepthRT[1]
  ];
  let total = 0;
  for (const rt of rts) {
    if (!rt) continue;
    for (let i = 0; i < rt.colorTextureCount; i++) {
      total += rt.getColorTexture(i)!._memorySize;
    }
  }
  return total;
}

function createCanvas(width = 160, height = 120): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function createTestEngine(
  width = 160,
  height = 120,
  withShaderCompiler = false
): Promise<{ engine: WebGLEngine; scene: Scene; gl: WebGL2RenderingContext }> {
  const engine = await WebGLEngine.create({
    canvas: createCanvas(width, height),
    ...(withShaderCompiler ? { shaderCompiler: new ShaderCompiler() } : {}),
    graphicDeviceOptions: {
      alpha: false,
      stencil: true,
      preserveDrawingBuffer: true
    }
  });
  const scene = engine.sceneManager.activeScene!;
  scene.background.mode = BackgroundMode.SolidColor;
  scene.background.solidColor.set(0, 0, 0, 1);
  scene.ambientLight.diffuseMode = DiffuseMode.SolidColor;
  scene.ambientLight.diffuseSolidColor.set(0, 0, 0, 1);
  scene.ambientLight.diffuseIntensity = 0;
  scene.ambientLight.specularIntensity = 0;
  const gl = engine._hardwareRenderer.gl;
  drainGlErrors(gl);
  return { engine, scene, gl };
}

function stepFrames(engine: WebGLEngine, count: number): void {
  for (let i = 0; i < count; i++) {
    engine.update();
  }
}

function addBox(
  engine: WebGLEngine,
  parent: Entity,
  name: string,
  pos: [number, number, number],
  size: [number, number, number],
  material: Material
): Entity {
  const entity = parent.createChild(name);
  entity.transform.setPosition(pos[0], pos[1], pos[2]);
  const r = entity.addComponent(MeshRenderer);
  r.mesh = PrimitiveMesh.createCuboid(engine, size[0], size[1], size[2]);
  r.setMaterial(material);
  return entity;
}

function addPlane(
  engine: WebGLEngine,
  parent: Entity,
  name: string,
  pos: [number, number, number],
  width: number,
  height: number,
  material: Material
): Entity {
  const entity = parent.createChild(name);
  entity.transform.setPosition(pos[0], pos[1], pos[2]);
  const r = entity.addComponent(MeshRenderer);
  r.mesh = PrimitiveMesh.createPlane(engine, width, height);
  r.setMaterial(material);
  return entity;
}

function sampleRegionRGB(tex: Texture2D, x0Ratio: number, y0Ratio: number, x1Ratio: number, y1Ratio: number) {
  const w = tex.width;
  const h = tex.height;
  const pixels = new Uint8Array(w * h * 4);
  tex.getPixelBuffer(0, 0, w, h, 0, pixels);

  const x0 = Math.max(0, Math.floor(w * x0Ratio));
  const x1 = Math.min(w, Math.ceil(w * x1Ratio));
  const y0 = Math.max(0, Math.floor(h * y0Ratio));
  const y1 = Math.min(h, Math.ceil(h * y1Ratio));

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let maxR = 0;
  let maxG = 0;
  let maxB = 0;
  let count = 0;
  let zeroBlackPixels = 0;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * w + x) * 4;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];
      sumR += r;
      sumG += g;
      sumB += b;
      if (r > maxR) maxR = r;
      if (g > maxG) maxG = g;
      if (b > maxB) maxB = b;
      if (r === 0 && g === 0 && b === 0) zeroBlackPixels++;
      count++;
    }
  }

  return {
    count,
    avgR: count > 0 ? sumR / count : 0,
    avgG: count > 0 ? sumG / count : 0,
    avgB: count > 0 ? sumB / count : 0,
    maxR,
    maxG,
    maxB,
    zeroBlackPixels
  };
}

function createReadbackRT(engine: WebGLEngine, width = 160, height = 120): { rt: RenderTarget; tex: Texture2D } {
  const tex = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, true);
  const rt = new RenderTarget(engine, width, height, tex, TextureFormat.Depth24Stencil8, 1);
  return { rt, tex };
}

function createSolidRGBA8Tex(engine: WebGLEngine, r: number, g: number, b: number, a: number): Texture2D {
  const tex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
  const data = new Uint8Array([r, g, b, a, r, g, b, a, r, g, b, a, r, g, b, a]);
  tex.setPixelBuffer(data);
  tex.wrapModeU = TextureWrapMode.Clamp;
  tex.wrapModeV = TextureWrapMode.Clamp;
  return tex;
}

function readSSRDepthBuffer(tex: Texture2D, packedRG8: boolean, farClip: number): Float32Array {
  const w = tex.width;
  const h = tex.height;
  const result = new Float32Array(w * h);
  if (packedRG8) {
    const channels = tex.format === TextureFormat.R8G8_UNorm ? 2 : 4;
    const raw = new Uint8Array(w * h * channels);
    tex.getPixelBuffer(0, 0, w, h, 0, raw);
    for (let i = 0; i < w * h; i++) {
      const hi = raw[i * channels];
      const lo = raw[i * channels + 1];
      const u = (hi * 256 + lo) / 65535;
      result[i] = u * u * farClip;
    }
  } else {
    const raw = new Float32Array(w * h * 4);
    tex.getPixelBuffer(0, 0, w, h, 0, raw);
    for (let i = 0; i < w * h; i++) {
      result[i] = raw[i * 4];
    }
  }
  return result;
}

describe("ScreenSpaceReflection", () => {
  const createdEngines: Engine[] = [];
  const createdShaders: Shader[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (createdShaders.length > 0) {
      const shader = createdShaders.pop()!;
      if (!shader.destroyed) {
        shader.destroy(true);
      }
    }
    while (createdEngines.length > 0) {
      const eng = createdEngines.pop()!;
      if (!eng.destroyed) {
        eng.destroy();
      }
    }
  });

  it("enforces Scene screenSpaceReflection defaults, clamping, and independent Camera.enableScreenSpaceReflection / CAMERA_ENABLE_SSR lifecycle", async () => {
    const { engine, scene } = await createTestEngine();
    createdEngines.push(engine);

    const cam = scene.createRootEntity("cam").addComponent(Camera);
    const ssr = scene.screenSpaceReflection;
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");
    expect(ssr).toBeInstanceOf(ScreenSpaceReflection);
    expect("enabled" in ssr).toBe(false);
    expect("quality" in ssr).toBe(false);
    expect(ScreenSpaceReflectionResolution.Half).toBe(0);
    expect(ScreenSpaceReflectionResolution.Full).toBe(1);
    expect(ssr.resolution).toBe(ScreenSpaceReflectionResolution.Half);
    expect(ssr.intensity).toBe(1.0);
    expect(ssr.maxRoughness).toBe(0.5);
    expect(ssr.maxDistance).toBe(25);
    expect(ssr.thickness).toBe(0.15);
    expect(ssr.edgeFade).toBe(0.1);
    expect(cam.enableScreenSpaceReflection).toBe(false);
    expect(cam.depthTextureMode).toBe(DepthTextureMode.None);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(scene.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);

    ssr.intensity = -2;
    expect(ssr.intensity).toBe(0);
    ssr.intensity = 1.25;
    expect(ssr.intensity).toBe(1);
    ssr.maxRoughness = -0.5;
    expect(ssr.maxRoughness).toBe(0);
    ssr.maxRoughness = 3;
    expect(ssr.maxRoughness).toBe(1);
    ssr.maxDistance = 0.001;
    expect(ssr.maxDistance).toBe(0.1);
    ssr.maxDistance = Number.POSITIVE_INFINITY;
    expect(ssr.maxDistance).toBe(1000);
    ssr.thickness = 0;
    expect(ssr.thickness).toBe(0.005);
    ssr.edgeFade = -0.5;
    expect(ssr.edgeFade).toBe(0);
    ssr.edgeFade = 2;
    expect(ssr.edgeFade).toBe(0.5);
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    expect(ssr.resolution).toBe(ScreenSpaceReflectionResolution.Full);

    // Enabling SSR keeps camera.depthTextureMode untouched
    cam.enableScreenSpaceReflection = true;
    expect(cam.depthTextureMode).toBe(DepthTextureMode.None);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(scene.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(engine._macroCollection.isEnable(enableMacro)).toBe(false);

    // Zeroing intensity or maxRoughness invalidates SSR execution without toggling CAMERA_ENABLE_SSR
    ssr.intensity = 0;
    expect(ssr._isValid()).toBe(false);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    ssr.intensity = 0.5;
    expect(ssr._isValid()).toBe(true);

    ssr.maxRoughness = 0;
    expect(ssr._isValid()).toBe(false);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    ssr.maxRoughness = 0.6;
    expect(ssr._isValid()).toBe(true);

    cam.enableScreenSpaceReflection = false;
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
  });

  it("decouples enableScreenSpaceReflection from depthTextureMode, progresses WarmupColor -> Active, handles Skipped paths, resolution switches, and DeviceLost", async () => {
    const { engine, scene, gl } = await createTestEngine(200, 100);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.5, 4);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    addPlane(engine, root, "floor", [0, 0, 0], 8, 8, floorMat);

    engine.update();
    engine._renderTargetPool.gc();
    const baselineTexMem = engine.renderingStatistics.textureMemory;
    const ssr = scene.screenSpaceReflection;
    const ssrPass = getSSRPass(cam);
    const warnSpy = vi.spyOn(Logger, "warn");

    // 1. Enabling SSR without DepthNormalsRoughness (None, PrePass, DepthNormals) silently enters Skipped:
    //    does NOT mutate depthTextureMode, keeps CAMERA_ENABLE_SSR macro stable, logs NO warning,
    //    binds 1x1 transparent black, and allocates NO persistent SSR textures.
    cam.enableScreenSpaceReflection = true;
    for (const mode of [DepthTextureMode.None, DepthTextureMode.PrePass, DepthTextureMode.DepthNormals]) {
      cam.depthTextureMode = mode;
      engine.update();
      expect(cam.depthTextureMode).toBe(mode);
      expect(ssrPass._state).toBe(SSRState.Skipped);
      expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
      expect(getSSRRetainedBytes(ssrPass)).toBe(0);
      expect(ssrPass._resources.prevColorPyramidRT).toBeNull();
      expect(ssrPass._resources.linearDepthRT[0]).toBeNull();
      assertUnboundAtFrameEnd(cam);
    }
    expect(warnSpy).not.toHaveBeenCalled();

    // 2. Enabling DepthNormalsRoughness progresses Skipped -> WarmupColor -> Active (Half = 0.5x)
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    expect(isSSRActiveForCamera(cam)).toBe(false);
    assertUnboundAtFrameEnd(cam);

    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);
    expect(isSSRActiveForCamera(cam)).toBe(true);
    expect(ssrPass._frame.maxSteps).toBe(16);
    expect(ssrPass._resources.linearDepthRT[0]!.width).toBe(100);
    expect(ssrPass._resources.linearDepthRT[0]!.height).toBe(50);
    expect(ssrPass._resources.linearDepthRT[0]!.getColorTexture(0)!.mipmapCount).toBe(1);
    expect(ssrPass._resources.prevColorPyramidRT!.width).toBe(100);
    expect(ssrPass._resources.prevColorPyramidRT!.height).toBe(50);
    expect(ssrPass._resources.prevColorPyramidRT!.getColorTexture(0)!.mipmapCount).toBeGreaterThan(1);
    const halfBytes = getSSRRetainedBytes(ssrPass);
    expect(halfBytes).toBeGreaterThan(0);
    assertUnboundAtFrameEnd(cam);

    // 3. Turning off DepthNormalsRoughness from Active immediately releases persistent textures and invalidates history
    warnSpy.mockClear();
    cam.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    expect(ssrPass._resources.prevColorPyramidRT).toBeNull();
    expect(ssrPass._resources.linearDepthRT[0]).toBeNull();
    expect(ssrPass._history.hasHistory).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
    assertUnboundAtFrameEnd(cam);

    // Re-enabling DepthNormalsRoughness cleanly re-enters WarmupColor -> Active
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);

    // 4. Camera cut resets history back to WarmupColor
    cam.invalidateRenderHistory();
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    assertUnboundAtFrameEnd(cam);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);

    // 5. Resolution switch Half -> Full (1.0x, 24 steps) -> Half resets to WarmupColor -> Active
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);
    expect(ssrPass._frame.maxSteps).toBe(24);
    expect(ssrPass._resources.linearDepthRT[0]!.width).toBe(200);
    expect(ssrPass._resources.linearDepthRT[0]!.height).toBe(100);
    expect(ssrPass._resources.linearDepthRT[0]!.getColorTexture(0)!.mipmapCount).toBe(1);
    expect(ssrPass._resources.prevColorPyramidRT!.width).toBe(200);
    expect(ssrPass._resources.prevColorPyramidRT!.height).toBe(100);
    expect(getSSRRetainedBytes(ssrPass)).toBeGreaterThan(halfBytes);
    assertUnboundAtFrameEnd(cam);

    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.Active);
    expect(ssrPass._resources.linearDepthRT[0]!.width).toBe(100);
    expect(ssrPass._resources.linearDepthRT[0]!.height).toBe(50);

    // 6. Zeroing intensity or maxRoughness enters Skipped silently, releases persistent RTs, and invalidates history
    warnSpy.mockClear();
    ssr.intensity = 0;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    expect(ssrPass._history.hasHistory).toBe(false);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    ssr.intensity = 1.0;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);

    ssr.maxRoughness = 0;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    expect(ssrPass._history.hasHistory).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
    ssr.maxRoughness = 0.5;
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.Active);

    // 7. Non-2D render targets, sub-views, and replacementShader skip a single frame while preserving history & persistent RTs
    const skipUnlitMat = new UnlitMaterial(engine);
    cam.setReplacementShader(skipUnlitMat.shader);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(getSSRRetainedBytes(ssrPass)).toBeGreaterThan(0);
    expect(ssrPass._history.hasHistory).toBe(true);
    assertUnboundAtFrameEnd(cam);
    cam.resetReplacementShader();
    skipUnlitMat.destroy();

    const depthOnlyRT = new RenderTarget(engine, 200, 100, null, TextureFormat.Depth24, 1);
    cam.renderTarget = depthOnlyRT;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(getSSRRetainedBytes(ssrPass)).toBeGreaterThan(0);

    const cubeTex = new TextureCube(engine, 64, TextureFormat.R8G8B8A8_UNorm, false, false);
    const cubeRT = new RenderTarget(engine, 64, 64, cubeTex, TextureFormat.Depth24Stencil8, 1);
    cam.renderTarget = cubeRT;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    engine._renderContext.camera = cam;
    (cam._renderPipeline as any).render(engine._renderContext, TextureCubeFace.PositiveX);
    engine._renderContext.camera = null!;
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(ssrPass._history.hasHistory).toBe(true);
    cam.renderTarget = null;
    cubeRT.destroy(true);
    cubeTex.destroy(true);
    depthOnlyRT.destroy(true);

    // Resuming normal view returns straight to Active without WarmupColor re-entry
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);

    // 8. Disabling SSR + DepthPrepass reclaims GPU memory cleanly
    cam.enableScreenSpaceReflection = false;
    cam.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Disabled);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    engine._renderTargetPool.gc();
    expect(engine.renderingStatistics.textureMemory).toBe(baselineTexMem);

    // 9. DeviceLost -> ContextLost -> DeviceRestored
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    cam.enableScreenSpaceReflection = true;
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.Active);

    // @ts-ignore simulate engine device loss & restore
    engine._onDeviceLost();
    expect(ssrPass._state).toBe(SSRState.ContextLost);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    expect(ssrPass._resources.linearDepthRT[0]).toBeNull();
    engine.update();
    expect(ssrPass._state).toBe(SSRState.ContextLost);

    const restored = new Promise<void>((resolve) => engine.once(EngineEventType.DeviceRestored, () => resolve()));
    // @ts-ignore
    engine._onDeviceRestored();
    await restored;
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.Active);
    expect(drainGlErrors(gl)).toEqual([]);
  });

  it("isolates multi-camera state and reclaims GPU textures, bindings, and DeviceLost listeners on disable, GC, and Camera.destroy()", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEntA = root.createChild("camA");
    camEntA.transform.setPosition(0, 1.5, 4);
    camEntA.transform.lookAt(new Vector3(0, 0, 0));
    const camA = camEntA.addComponent(Camera);

    const camEntB = root.createChild("camB");
    camEntB.transform.setPosition(2, 1.5, 4);
    camEntB.transform.lookAt(new Vector3(0, 0, 0));
    const camB = camEntB.addComponent(Camera);

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    addPlane(engine, root, "floor", [0, 0, 0], 8, 8, floorMat);

    camA.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camB.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camA.enableScreenSpaceReflection = true;
    camB.enableScreenSpaceReflection = true;
    scene.screenSpaceReflection.resolution = ScreenSpaceReflectionResolution.Half;
    stepFrames(engine, 2);

    const ssrPassA = getSSRPass(camA);
    const ssrPassB = getSSRPass(camB);
    expect(ssrPassA).not.toBe(ssrPassB);
    expect(ssrPassA._state).toBe(SSRState.Active);
    expect(ssrPassB._state).toBe(SSRState.Active);
    assertUnboundAtFrameEnd(camA);
    assertUnboundAtFrameEnd(camB);

    // ResourceManager.gc() preserves active isGCIgnored SSR buffers
    const activePyrTex = ssrPassA._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    const activeDepthTex0 = ssrPassA._resources.linearDepthRT[0]!.getColorTexture(0) as Texture2D;
    engine.resourceManager.gc();
    expect(activePyrTex.destroyed).toBe(false);
    expect(activeDepthTex0.destroyed).toBe(false);

    // Disabling camB immediately reclaims its persistent textures without touching camA
    camEntB.isActive = false;
    expect(ssrPassB._state).toBe(SSRState.Disabled);
    expect(getSSRRetainedBytes(ssrPassB)).toBe(0);
    expect(camB.shaderData.getTexture("camera_SSRTexture")).toBe(engine._basicResources.transparentBlackTexture2D);
    engine.update();
    expect(ssrPassA._state).toBe(SSRState.Active);

    // Destroying camA cleans up all 3 persistent RTs and their textures with zero refCount
    const pyrTex = ssrPassA._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    const linearDepthTex0 = ssrPassA._resources.linearDepthRT[0]!.getColorTexture(0) as Texture2D;
    const linearDepthTex1 = ssrPassA._resources.linearDepthRT[1]!.getColorTexture(0) as Texture2D;
    camA.shaderData.setTexture("camera_SSRTexture", pyrTex);

    camA.destroy();
    expect(pyrTex.destroyed).toBe(true);
    expect(linearDepthTex0.destroyed).toBe(true);
    expect(linearDepthTex1.destroyed).toBe(true);
    expect(pyrTex._getReferCount()).toBe(0);
    expect(linearDepthTex0._getReferCount()).toBe(0);
    expect(linearDepthTex1._getReferCount()).toBe(0);
    // Destroyed camera must have unregistered its DeviceLost listener and disabled cameras stay Disabled
    // @ts-ignore simulate engine device loss after camera destroy
    expect(() => engine._onDeviceLost()).not.toThrow();
    expect(ssrPassB._state).toBe(SSRState.Disabled);
    expect(drainGlErrors(gl)).toEqual([]);
  });

  it("executes 3-pass flow with uncapped Half/Full resolutions, pooled traceOutRT, and zero steady-state allocations", async () => {
    const { engine, scene, gl } = await createTestEngine(1280, 720);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.5, 4);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    addPlane(engine, root, "floor", [0, 0, 0], 6, 6, floorMat);

    const ssr = scene.screenSpaceReflection;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    cam.enableScreenSpaceReflection = true;
    const ssrPass = getSSRPass(cam);

    // 1. Uncapped exact resolutions on large landscape (2048x1024) and portrait (1080x1920) targets
    for (const [fullW, fullH, halfW, halfH] of [
      [2048, 1024, 1024, 512],
      [1080, 1920, 540, 960]
    ]) {
      const { rt, tex } = createReadbackRT(engine, fullW, fullH);
      cam.renderTarget = rt;

      ssr.resolution = ScreenSpaceReflectionResolution.Half;
      engine.update();
      captureTraceOutRT(ssrPass, engine, (traceOutRT) => {
        expect(traceOutRT.width).toBe(halfW);
        expect(traceOutRT.height).toBe(halfH);
      });
      expect(ssrPass._resources.linearDepthRT[0]!.width).toBe(halfW);
      expect(ssrPass._resources.linearDepthRT[0]!.height).toBe(halfH);
      expect(ssrPass._resources.linearDepthRT[0]!.getColorTexture(0)!.mipmapCount).toBe(1);
      expect(ssrPass._resources.prevColorPyramidRT!.width).toBe(halfW);
      expect(ssrPass._resources.prevColorPyramidRT!.height).toBe(halfH);

      ssr.resolution = ScreenSpaceReflectionResolution.Full;
      engine.update();
      captureTraceOutRT(ssrPass, engine, (traceOutRT) => {
        expect(traceOutRT.width).toBe(fullW);
        expect(traceOutRT.height).toBe(fullH);
      });
      expect(ssrPass._resources.linearDepthRT[0]!.width).toBe(fullW);
      expect(ssrPass._resources.linearDepthRT[0]!.height).toBe(fullH);
      expect(ssrPass._resources.linearDepthRT[0]!.getColorTexture(0)!.mipmapCount).toBe(1);
      expect(ssrPass._resources.prevColorPyramidRT!.width).toBe(fullW);
      expect(ssrPass._resources.prevColorPyramidRT!.height).toBe(fullH);

      cam.renderTarget = null;
      rt.destroy(true);
      tex.destroy(true);
    }

    // 2. Monotonic VRAM scaling on 1280x720 (Half < Full)
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    stepFrames(engine, 2);
    const halfBytes = getSSRRetainedBytes(ssrPass);

    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    stepFrames(engine, 2);
    const fullBytes = getSSRRetainedBytes(ssrPass);

    expect(halfBytes).toBeGreaterThan(0);
    expect(halfBytes).toBeLessThan(fullBytes);

    // 3. Exact 3-pass execution (BuildLinearDepth, Trace, CaptureColor), hardware generateMipmaps(),
    //    and pooled traceOutRT lease/return
    const buildPassIdx = getSSRPassIndex(ssrPass, "BuildLinearDepth");
    const tracePassIdx = getSSRPassIndex(ssrPass, "Trace");
    const capturePassIdx = getSSRPassIndex(ssrPass, "CaptureColor");
    const pool = engine._renderTargetPool;
    const allocSpy = vi.spyOn(pool, "allocateRenderTarget");
    const freeSpy = vi.spyOn(pool, "freeRenderTarget");
    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    const pyrTex = ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    const genMipSpy = vi.spyOn(pyrTex, "generateMipmaps");

    engine.update();
    const ssrBlits = blitSpy.mock.calls.filter((call) => call[5] === ssrPass._material);
    expect(ssrBlits.map((call) => call[6])).toEqual([buildPassIdx, tracePassIdx, capturePassIdx]);
    const traceTarget = ssrBlits[1][2] as RenderTarget;
    expect(traceTarget.width).toBe(1280);
    expect(traceTarget.height).toBe(720);
    expect(allocSpy).toHaveBeenCalled();
    expect(freeSpy).toHaveBeenCalledWith(traceTarget);
    expect(genMipSpy).toHaveBeenCalledTimes(1);
    assertUnboundAtFrameEnd(cam);

    blitSpy.mockRestore();
    allocSpy.mockRestore();
    freeSpy.mockRestore();
    genMipSpy.mockRestore();

    // 4. Steady-state frames perform zero GPU Texture2D/RenderTarget allocations
    const rhi = engine._hardwareRenderer;
    const texCreateSpy = vi.spyOn(rhi, "createPlatformTexture2D");
    const rtCreateSpy = vi.spyOn(rhi, "createPlatformRenderTarget");
    stepFrames(engine, 5);
    expect(texCreateSpy).not.toHaveBeenCalled();
    expect(rtCreateSpy).not.toHaveBeenCalled();
    expect(drainGlErrors(gl)).toEqual([]);
  });

  it("adds strictly zero MSAA resolves relative to SSR Off across PBR, opaqueTexture refraction, and HDR+PostProcess", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.5, 4);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);
    cam.msaaSamples = MSAASamples.FourX;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.08;
    addPlane(engine, root, "floor", [0, 0, 0], 8, 8, floorMat);

    const transMat = new PBRMaterial(engine);
    transMat.transmission = 0.8;
    transMat.baseColor = new Color(0.4, 0.7, 0.9, 1.0);
    transMat.roughness = 0.08;
    addPlane(engine, root, "water", [0, 0.3, 0], 4, 4, transMat);

    const pp = root.createChild("pp").addComponent(PostProcess);
    pp.addEffect(BloomEffect)!.enabled = true;
    pp.addEffect(TonemappingEffect)!.enabled = true;

    const blitSpy = vi.spyOn(gl, "blitFramebuffer");
    const measureSteadyResolves = (ssrOn: boolean): number => {
      cam.enableScreenSpaceReflection = ssrOn;
      stepFrames(engine, 2);
      if (ssrOn) {
        expect(isSSRActiveForCamera(cam)).toBe(true);
      }
      blitSpy.mockClear();
      engine.update();
      return blitSpy.mock.calls.length;
    };

    cam.opaqueTextureEnabled = false;
    cam.enablePostProcess = false;
    cam.enableHDR = false;
    expect(measureSteadyResolves(true) - measureSteadyResolves(false)).toBe(0);

    cam.opaqueTextureEnabled = true;
    expect(measureSteadyResolves(true) - measureSteadyResolves(false)).toBe(0);

    cam.opaqueTextureEnabled = false;
    cam.enableHDR = true;
    cam.enablePostProcess = true;
    expect(measureSteadyResolves(true) - measureSteadyResolves(false)).toBe(0);
    expect(drainGlErrors(gl)).toEqual([]);
  });

  it("renders physically aligned floor reflections across Half/Full, LDR/HDR, intensity, roughness fade, Orthographic, and near-plane geometry", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.35, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.nearClipPlane = 0.2;
    cam.farClipPlane = 50;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const { rt, tex } = createReadbackRT(engine, 160, 120);
    cam.renderTarget = rt;

    const floorMat = new PBRMaterial(engine);
    floorMat.baseColor = new Color(0.02, 0.02, 0.02, 1);
    floorMat.metallic = 0.0;
    floorMat.roughness = 0.03;
    const floorEnt = addPlane(engine, root, "mirrorFloor", [0, 0, -0.8], 10, 10, floorMat);

    const wallMat = new PBRMaterial(engine);
    wallMat.baseColor = new Color(0.1, 0, 0, 1);
    wallMat.roughness = 1.0;
    wallMat.emissiveColor = new Color(4.0, 0, 0, 1);
    addBox(engine, root, "redWall", [0, 1.85, -1.8], [3.2, 2.0, 0.4], wallMat);

    const ssr = scene.screenSpaceReflection;
    const ssrPass = getSSRPass(cam);
    cam.enableScreenSpaceReflection = false;
    stepFrames(engine, 2);
    const offFloor = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);

    // Resolution & LDR/HDR sweep: Half (LDR & HDR) and Full (LDR & HDR)
    cam.enableScreenSpaceReflection = true;
    for (const [resolution, enableHDR] of [
      [ScreenSpaceReflectionResolution.Half, false],
      [ScreenSpaceReflectionResolution.Half, true],
      [ScreenSpaceReflectionResolution.Full, false],
      [ScreenSpaceReflectionResolution.Full, true]
    ] as const) {
      ssr.resolution = resolution;
      cam.enableHDR = enableHDR;
      stepFrames(engine, 2);
      const refl = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
      expect(refl.maxR).toBeGreaterThan(offFloor.maxR + 60);
    }

    // Global intensity scales reflection in [0, 1] and 0 disables reflections cleanly
    cam.enableHDR = false;
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    ssr.intensity = 1.0;
    stepFrames(engine, 2);
    const fullIntensity = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    ssr.intensity = 0.25;
    stepFrames(engine, 2);
    const quarterIntensity = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    expect(quarterIntensity.avgR).toBeLessThan(fullIntensity.avgR * 0.75);
    expect(quarterIntensity.maxR).toBeGreaterThan(offFloor.maxR + 10);

    ssr.intensity = 0;
    stepFrames(engine, 2);
    expect(Math.abs(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).avgR - offFloor.avgR)).toBeLessThan(3);

    // Tiny positive intensity (<= 0.001) must not be zeroed out by baseConfidence cutoff
    if (engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      cam.enableHDR = true;
      wallMat.emissiveColor = new Color(2000, 0, 0, 1);
      ssr.intensity = 0.0005;
      engine.update(); // WarmupColor
      captureTraceOutRT(ssrPass, engine, (traceOutRT) => {
        const ssrOutTex = traceOutRT.getColorTexture(0) as Texture2D;
        const { rt: tinyRT, tex: tinyTex } = createReadbackRT(engine, ssrOutTex.width, ssrOutTex.height);
        const prevCam = engine._renderContext.camera;
        engine._renderContext.camera = cam;
        Blitter.blitTexture(engine, ssrOutTex, tinyRT);
        engine._renderContext.camera = prevCam;
        expect(sampleRegionRGB(tinyTex, 0.25, 0.5, 0.75, 0.9).maxR).toBeGreaterThan(20);
        tinyRT.destroy(true);
        tinyTex.destroy(true);
      });
      wallMat.emissiveColor = new Color(4.0, 0, 0, 1);
      cam.enableHDR = false;
    }
    ssr.intensity = 1.0;

    // Roughness fade zone [0.425, 0.5] retains visible reflection while >= maxRoughness cuts off cleanly
    ssr.maxRoughness = 0.5;
    floorMat.roughness = 0.44;
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(offFloor.maxR + 20);
    floorMat.roughness = 0.55;
    stepFrames(engine, 2);
    expect(Math.abs(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).avgR - offFloor.avgR)).toBeLessThan(3);

    // ClearCoat & Anisotropy do not override DepthNormals (base surface normal/roughness drives SSR)
    floorMat.roughness = 0.85;
    floorMat.clearCoat = 1.0;
    floorMat.clearCoatRoughness = 0.03;
    stepFrames(engine, 2);
    expect(Math.abs(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).avgR - offFloor.avgR)).toBeLessThan(3);

    floorMat.roughness = 0.03;
    floorMat.clearCoatRoughness = 0.85;
    floorMat.anisotropy = 1.0;
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(offFloor.maxR + 30);

    // Orthographic mode
    floorMat.clearCoat = 0;
    floorMat.anisotropy = 0;
    cam.isOrthographic = true;
    cam.orthographicSize = 2.5;
    cam.enableScreenSpaceReflection = false;
    stepFrames(engine, 2);
    const orthoOff = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    cam.enableScreenSpaceReflection = true;
    stepFrames(engine, 2);
    const orthoFloor = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    expect(orthoFloor.maxR).toBeGreaterThan(orthoOff.maxR + 30);

    // Near-plane straddling + sky-only buffer zeroing
    cam.isOrthographic = false;
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    camEnt.transform.setPosition(0, 0.5, 2.5);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    cam.nearClipPlane = 0.5;
    floorEnt.transform.setPosition(0, 0, 1.5);
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.35, 0.72, 0.65, 0.96).maxR).toBeGreaterThan(60);

    // Camera-facing reflection (reflDirVS.z > 0): near-plane traceDistance clamp must not trigger distFade against ssr.maxDistance
    floorEnt.transform.setPosition(0, 0, 0);
    floorEnt.transform.setRotation(90, 0, 0);
    floorMat.baseColor = new Color(1, 1, 1, 1);
    floorMat.metallic = 1.0;
    floorMat.roughness = 0.02;
    const fgBox = addBox(engine, root, "fgNearBox", [-0.38, 0, 3.85], [0.3, 1.0, 0.1], wallMat);
    camEnt.transform.setPosition(0, 0, 5);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    cam.nearClipPlane = 1.0;
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    ssr.maxDistance = 25;
    cam.enableScreenSpaceReflection = false;
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.42, 0.35, 0.5, 0.65).maxR).toBeLessThan(10);
    cam.enableScreenSpaceReflection = true;
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.42, 0.35, 0.5, 0.65).maxR).toBeGreaterThan(100);
    fgBox.destroy();

    camEnt.transform.setPosition(0, 4.0, 20.0);
    camEnt.transform.lookAt(new Vector3(0, 4.0, 30.0));
    engine.update();
    captureTraceOutRT(ssrPass, engine, (traceOutRT) => {
      const outTex = traceOutRT.getColorTexture(0) as Texture2D;
      const emptyBuf =
        outTex.format === TextureFormat.R8G8B8A8_UNorm
          ? new Uint8Array(outTex.width * outTex.height * 4)
          : new Float32Array(outTex.width * outTex.height * 4);
      outTex.getPixelBuffer(0, 0, outTex.width, outTex.height, 0, emptyBuf);
      expect(emptyBuf.every((v) => v === 0)).toBe(true);
    });
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("maintains hole-free static-jitter-free diagonal reflections under Full and handles short-ray contact under Half", async () => {
    const W = 512;
    const H = 384;
    const { engine, scene, gl } = await createTestEngine(W, H);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(1.6, 2.0, 4.4);
    camEnt.transform.lookAt(new Vector3(0.0, 0.7, -1.5));
    const cam = camEnt.addComponent(Camera);
    cam.nearClipPlane = 0.2;
    cam.farClipPlane = 50;
    cam.enableHDR = true;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const { rt, tex } = createReadbackRT(engine, W, H);
    cam.renderTarget = rt;

    const floorMat = new PBRMaterial(engine);
    floorMat.baseColor = new Color(0, 0, 0, 1);
    floorMat.metallic = 0.0;
    floorMat.roughness = 0.02;
    addPlane(engine, root, "mirrorFloor", [0, 0, -1], 14, 14, floorMat);

    const pillarMat = new PBRMaterial(engine);
    pillarMat.roughness = 1.0;
    pillarMat.emissiveColor = new Color(4.0, 0, 0, 1);
    addBox(engine, root, "tallPillar", [-0.6, 1.8, -2.2], [1.0, 3.6, 1.0], pillarMat);

    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = false;
    stepFrames(engine, 2);
    const offPixels = new Uint8Array(W * H * 4);
    tex.getPixelBuffer(0, 0, W, H, 0, offPixels);

    // 1. Diagonal pillar continuity and pixel-identical static stability under Full
    cam.enableScreenSpaceReflection = true;
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    stepFrames(engine, 3);
    const frameAPixels = new Uint8Array(W * H * 4);
    tex.getPixelBuffer(0, 0, W, H, 0, frameAPixels);
    stepFrames(engine, 2);
    const frameBPixels = new Uint8Array(W * H * 4);
    tex.getPixelBuffer(0, 0, W, H, 0, frameBPixels);

    let reflectedRowsWithZeroGaps = 0;
    let totalReflectedRows = 0;
    let diffSum = 0;
    for (let y = 0; y < H; y++) {
      let firstRedX = -1;
      let lastRedX = -1;
      let redCount = 0;
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (offPixels[idx] > 10) continue;
        diffSum += Math.abs(frameAPixels[idx] - frameBPixels[idx]);
        if (frameAPixels[idx] > 80) {
          if (firstRedX === -1) firstRedX = x;
          lastRedX = x;
          redCount++;
        }
      }
      if (redCount >= 16) {
        totalReflectedRows++;
        let gaps = 0;
        for (let x = firstRedX + 2; x <= lastRedX - 2; x++) {
          const idx = (y * W + x) * 4;
          if (offPixels[idx] <= 10 && frameAPixels[idx] < 40) gaps++;
        }
        if (gaps === 0) reflectedRowsWithZeroGaps++;
      }
    }
    expect(totalReflectedRows).toBeGreaterThan(80);
    expect(reflectedRowsWithZeroGaps).toBe(totalReflectedRows);
    expect(diffSum).toBe(0);

    // 2. Linear short-ray contact reflection under Half
    root.clearChildren();
    const shortCam = root.createChild("shortCam").addComponent(Camera);
    shortCam.entity.transform.setPosition(0, 0.9, 1.8);
    shortCam.entity.transform.lookAt(new Vector3(0, 0.1, -0.5));
    shortCam.renderTarget = rt;
    shortCam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    shortCam.enableScreenSpaceReflection = true;

    const lakeMat = new PBRMaterial(engine);
    lakeMat.baseColor = new Color(0.5, 0.5, 0.5, 1);
    lakeMat.metallic = 0.85;
    lakeMat.roughness = 0.02;
    addPlane(engine, root, "shortFloor", [0, 0, -0.4], 4, 4, lakeMat);
    const shortWallMat = new PBRMaterial(engine);
    shortWallMat.roughness = 1.0;
    shortWallMat.emissiveColor = new Color(4, 0, 0, 1);
    addBox(engine, root, "shortRed", [0, 0.45, -0.65], [1.4, 0.9, 0.25], shortWallMat);
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.35, 0.62, 0.65, 0.88).maxR).toBeGreaterThan(80);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("captures opaque, alphaCutoff, Unlit, instanced, and custom DepthNormals contributors deterministically with PrePass and SAO", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120, true);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = scene.createRootEntity("camRoot").createChild("cam");
    camEnt.transform.setPosition(0, 0, 6);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);
    cam.depthTextureMode = DepthTextureMode.PrePass | DepthTextureMode.DepthNormalsRoughness;

    const customRecvShader = Shader.create(`Shader "Test/CustomDepthNormalsOrder" {
      SubShader "Default" {
        UsePass "Pipeline/DepthOnly/Default/DepthOnly"
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          VertexShader = fVert; FragmentShader = fFrag;
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          void fVert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
          void fFrag() { gl_FragColor = vec4(1.0); }
        }
        Pass "DepthNormals" {
          Tags { pipelineStage = "DepthNormals" }
          DepthState = { Enabled = true; WriteEnabled = true; CompareFunction = CompareFunction.LessEqual; }
          BlendState = { Enabled = false; }
          VertexShader = rVert; FragmentShader = rFrag;
          #include "ShaderLibrary/Common/Common.glsl"
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
          void rVert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
          void rFrag() { gl_FragColor = packDepthNormals(vec3(0.0, 0.0, 1.0), 0.05); }
        }
      }
    }`);
    createdShaders.push(customRecvShader);

    const mat = new Material(engine, customRecvShader);
    const farMR = addBox(engine, root, "farRecv", [0, 0, -2], [10, 10, 0.1], mat).getComponent(MeshRenderer)!;
    const nearMR = addBox(engine, root, "nearRecv", [0, 0, 2], [2.2, 2.2, 0.1], mat).getComponent(MeshRenderer)!;

    // Unlit + alphaCutoff + automatically GPU-instanced edge occluder (shared mesh + material)
    const unlitMat = new UnlitMaterial(engine);
    const unlitEnt = addBox(engine, root, "unlitOcc", [0, 0, 0], [1, 1, 0.2], unlitMat);
    const alphaMat = new PBRMaterial(engine);
    alphaMat.alphaCutoff = 0.5;
    alphaMat.roughness = 1.0;
    alphaMat.baseColor = new Color(0, 1, 1, 0.85);
    const alphaEnt = addBox(engine, root, "alphaOcc", [0, 0, 1], [1, 1, 0.2], alphaMat);

    const instMat = new PBRMaterial(engine);
    instMat.roughness = 1.0;
    const sharedBox = PrimitiveMesh.createCuboid(engine, 1.0, 1.0, 0.2);
    for (const [name, x] of [
      ["instCenter", 0],
      ["instEdge", 3.5]
    ] as const) {
      const e = root.createChild(name);
      e.transform.setPosition(x, 0, -1);
      const mr = e.addComponent(MeshRenderer);
      mr.mesh = sharedBox;
      mr.setMaterial(instMat);
    }

    cam.enableScreenSpaceReflection = true;
    scene.screenSpaceReflection.resolution = ScreenSpaceReflectionResolution.Half;
    scene.ambientOcclusion.enabled = true;
    const ssrPass = getSSRPass(cam);
    const instanceUploadSpy = vi.spyOn(engine._batcherManager.instanceBuffer, "upload");

    const readDepth = (): Float32Array => {
      stepFrames(engine, 2);
      const depthTex = ssrPass._resources.linearDepthRT[1 - ssrPass._history.linearDepthPingPongIndex]!.getColorTexture(
        0
      ) as Texture2D;
      return readSSRDepthBuffer(depthTex, ssrPass._caps.usesPackedDepthRG8, cam.farClipPlane);
    };

    farMR.priority = 1;
    nearMR.priority = 0;
    const d1 = readDepth();
    expect(instanceUploadSpy).toHaveBeenCalled();
    farMR.priority = 0;
    nearMR.priority = 1;
    const d2 = readDepth();
    let maxDiff = 0;
    for (let i = 0; i < d1.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(d1[i] - d2[i]));
    }
    expect(maxDiff).toBeLessThan(0.05);

    // Peel nearRecv -> alphaOcc (~4.9m) -> unlitOcc (~5.9m) -> instCenter (~6.9m) and farRecv (~7.95m)
    const depthW = ssrPass._resources.linearDepthRT[0]!.width;
    const cx = Math.floor(depthW * 0.5);
    const cy = Math.floor(ssrPass._resources.linearDepthRT[0]!.height * 0.5);
    const centerIdx = cy * depthW + cx;

    nearMR.entity.isActive = false;
    expect(readDepth()[centerIdx]).toBeCloseTo(4.9, 1);
    alphaEnt.isActive = false;
    expect(readDepth()[centerIdx]).toBeCloseTo(5.9, 1);
    unlitEnt.isActive = false;
    const dFar = readDepth();
    expect(dFar[centerIdx]).toBeCloseTo(6.9, 1);
    expect(dFar[cy * depthW + Math.floor(depthW * 0.25)]).toBeCloseTo(7.95, 1);

    // Large-scene far depth (farClip=10000, z=-6000) is not treated as sky
    root.clearChildren();
    cam.farClipPlane = 10000;
    camEnt.transform.setPosition(0, 80, 0);
    camEnt.transform.lookAt(new Vector3(0, 0, -6000));
    const farFloorMat = new PBRMaterial(engine);
    farFloorMat.roughness = 0.02;
    addPlane(engine, root, "farFloor", [0, 0, -3000], 4000, 8000, farFloorMat);
    stepFrames(engine, 2);
    const farDepths = readSSRDepthBuffer(
      ssrPass._resources.linearDepthRT[1 - ssrPass._history.linearDepthPingPongIndex]!.getColorTexture(0) as Texture2D,
      ssrPass._caps.usesPackedDepthRG8,
      cam.farClipPlane
    );
    let minFar = Infinity;
    for (let i = 0; i < farDepths.length; i++) {
      if (farDepths[i] > 100 && farDepths[i] < minFar) minFar = farDepths[i];
    }
    expect(minFar).toBeLessThan(7500);
    expect(drainGlErrors(gl)).toEqual([]);

    sharedBox.destroy();
    mat.destroy();
    customRecvShader.destroy(true);
  });

  it("excludes transparent and matte surfaces from DepthNormals/SSR while letting background reflections show through semi-transparent layers", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const { rt, tex } = createReadbackRT(engine, 160, 120);
    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.4, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.2, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.renderTarget = rt;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const beaconMat = new UnlitMaterial(engine);
    beaconMat.baseColor = new Color(0, 4, 0, 1);
    addBox(engine, root, "greenBeacon", [0, 1.2, -1.8], [3.2, 2.0, 0.3], beaconMat);

    const floorMat = new PBRMaterial(engine);
    floorMat.baseColor = new Color(0.02, 0.02, 0.02, 1);
    floorMat.metallic = 1.0;
    floorMat.roughness = 0.02;
    addPlane(engine, root, "floor", [0, 0, -0.4], 8, 8, floorMat);

    // Nearly opaque transparent PBR cover over glossy floor must fall back to IBL instead of copying floor SSR
    const opaqueCoverGlassMat = new PBRMaterial(engine);
    opaqueCoverGlassMat.isTransparent = true;
    opaqueCoverGlassMat.baseColor = new Color(0, 0, 0, 0.96);
    opaqueCoverGlassMat.roughness = 0.02;
    const opaqueCoverGlass = addBox(
      engine,
      root,
      "opaqueCoverGlass",
      [1.1, 0.05, -0.3],
      [1.8, 0.08, 3.0],
      opaqueCoverGlassMat
    );

    cam.enableScreenSpaceReflection = true;
    scene.screenSpaceReflection.resolution = ScreenSpaceReflectionResolution.Half;
    stepFrames(engine, 2);

    expect(sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85).maxG).toBeGreaterThan(60);
    expect(sampleRegionRGB(tex, 0.6, 0.65, 0.8, 0.85).maxG).toBeLessThan(20);

    // Semi-transparent water over glossy floor preserves underlying reflection while opaque matte overlay cuts it off
    opaqueCoverGlass.destroy();
    const waterMat = new PBRMaterial(engine);
    waterMat.isTransparent = true;
    waterMat.baseColor = new Color(0.02, 0.05, 0.08, 0.25);
    waterMat.roughness = 0.58;
    const water = addPlane(engine, root, "water", [1.8, 0.3, 0.0], 3.2, 6.0, waterMat);
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.62, 0.72, 0.8, 0.92).maxG).toBeGreaterThan(40);

    water.destroy();
    const matteMat = new PBRMaterial(engine);
    matteMat.baseColor = new Color(0.02, 0.05, 0.08, 1.0);
    matteMat.roughness = 0.95;
    addPlane(engine, root, "matteCover", [1.8, 0.05, 0.0], 3.2, 6.0, matteMat);
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.62, 0.72, 0.8, 0.92).maxG).toBeLessThan(20);

    // Smooth transmissive glass (isTransparent = false) over matte surface must not leak glass SSR onto background
    cam.opaqueTextureEnabled = true;
    const glassOverlayMat = new PBRMaterial(engine);
    glassOverlayMat.baseColor = new Color(1, 1, 1, 1);
    glassOverlayMat.roughness = 0.02;
    glassOverlayMat.ior = 1.5;
    glassOverlayMat.transmission = 0.8;
    expect(glassOverlayMat.isTransparent).toBe(false);
    const glassOverlay = addPlane(engine, root, "glassOverlay", [1.8, 0.2, 0.0], 3.2, 6.0, glassOverlayMat);
    stepFrames(engine, 2);
    expect(sampleRegionRGB(tex, 0.62, 0.72, 0.8, 0.92).maxG).toBeLessThan(20);
    glassOverlay.destroy();

    // PBRMaterial with transmission > 0 (isTransparent = false) skips SSR in Forward shading
    floorMat.metallic = 0.0;
    floorMat.ior = 1.8;
    floorMat.transmission = 0.8;
    expect(floorMat.isTransparent).toBe(false);
    cam.enableScreenSpaceReflection = false;
    stepFrames(engine, 2);
    const transOff = sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85);
    cam.enableScreenSpaceReflection = true;
    stepFrames(engine, 2);
    const transOn = sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85);
    expect(Math.abs(transOn.avgG - transOff.avgG)).toBeLessThanOrEqual(1);
    floorMat.transmission = 0;
    floorMat.metallic = 1.0;
    cam.opaqueTextureEnabled = false;

    // Zero-alpha alphaCutoff & Transmission exclusion from DepthPrepass (restored when transmission resets to 0)
    root.clearChildren();
    const dCam = root.createChild("dCam").addComponent(Camera);
    dCam.entity.transform.setPosition(0, 0, 6);
    dCam.entity.transform.lookAt(new Vector3(0, 0, 0));
    dCam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    dCam.enableScreenSpaceReflection = true;
    addPlane(engine, root, "rear", [0, 0, 0], 8, 8, floorMat).transform.setRotation(90, 0, 0);
    const zeroAlphaMat = new PBRMaterial(engine);
    zeroAlphaMat.alphaCutoff = 0.5;
    zeroAlphaMat.baseTexture = createSolidRGBA8Tex(engine, 255, 0, 0, 0);
    const zEnt = addPlane(engine, root, "zeroAlpha", [0, 0, 2], 4, 4, zeroAlphaMat);
    zEnt.transform.setRotation(90, 0, 0);
    stepFrames(engine, 2);
    const dPass = getSSRPass(dCam);
    const readCenterDepth = (): number => {
      const t = dPass._resources.linearDepthRT[1 - dPass._history.linearDepthPingPongIndex]!.getColorTexture(
        0
      ) as Texture2D;
      const d = readSSRDepthBuffer(t, dPass._caps.usesPackedDepthRG8, dCam.farClipPlane);
      return d[Math.floor(t.height / 2) * t.width + Math.floor(t.width / 2)];
    };
    expect(readCenterDepth()).toBeCloseTo(6.0, 1);

    zeroAlphaMat.alphaCutoff = 0;
    zeroAlphaMat.ior = 1.5;
    zeroAlphaMat.transmission = 0.8;
    // Exercise PBRMaterial isTransparent & alphaCutoff overrides while transmission > 0
    zeroAlphaMat.isTransparent = true;
    zeroAlphaMat.isTransparent = false;
    zeroAlphaMat.alphaCutoff = 0.5;
    zeroAlphaMat.alphaCutoff = 0;
    stepFrames(engine, 2);
    expect(readCenterDepth()).toBeCloseTo(6.0, 1);

    zeroAlphaMat.transmission = 0;
    stepFrames(engine, 2);
    expect(readCenterDepth()).toBeCloseTo(4.0, 1);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("supports direct camera_SSRTexture sampling under CAMERA_ENABLE_SSR across Half, Full, and rough cutoff", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120, true);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.35, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.nearClipPlane = 0.2;
    cam.farClipPlane = 50;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const { rt, tex } = createReadbackRT(engine, 160, 120);
    cam.renderTarget = rt;

    const customSSRShader = Shader.create(`Shader "Test/DirectSceneSSR" {
      SubShader "Default" {
        Pass "DepthNormals" {
          Tags { pipelineStage = "DepthNormals" }
          DepthState = { Enabled = true; WriteEnabled = true; CompareFunction = CompareFunction.LessEqual; }
          BlendState = { Enabled = false; }
          VertexShader = rVert; FragmentShader = rFrag;
          #include "ShaderLibrary/Common/Common.glsl"
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
          float material_Roughness;
          void rVert(Attributes attr) { gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); }
          void rFrag() { gl_FragColor = packDepthNormals(vec3(0.0, 1.0, 0.0), material_Roughness); }
        }
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          VertexShader = fVert; FragmentShader = fFrag;
          #include "ShaderLibrary/Common/Common.glsl"
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          #ifdef CAMERA_ENABLE_SSR
            sampler2D camera_SSRTexture;
          #endif
          struct Varyings { vec4 positionCS; };
          Varyings fVert(Attributes attr) {
            Varyings v;
            v.positionCS = renderer_MVPMat * vec4(attr.POSITION, 1.0);
            gl_Position = v.positionCS;
            return v;
          }
          void fFrag(Varyings v) {
            vec3 env = vec3(0.0, 0.0, 0.25);
            vec3 color = env;
            #ifdef CAMERA_ENABLE_SSR
              vec2 screenUV = clamp(v.positionCS.xy / v.positionCS.w * 0.5 + 0.5, vec2(0.0), vec2(1.0));
              vec4 ssr = texture2D(camera_SSRTexture, screenUV);
              color = env * (1.0 - ssr.a) + ssr.rgb;
            #endif
            gl_FragColor = vec4(color, 1.0);
          }
        }
      }
    }`);
    createdShaders.push(customSSRShader);

    const wallMat = new PBRMaterial(engine);
    wallMat.roughness = 1.0;
    wallMat.emissiveColor = new Color(4.0, 0, 0, 1);
    addBox(engine, root, "redWall", [0, 1.85, -1.8], [3.2, 2.0, 0.4], wallMat);

    const floorMat = new Material(engine, customSSRShader);
    floorMat.shaderData.setFloat("material_Roughness", 0.03);
    addPlane(engine, root, "customFloor", [0, 0, -0.8], 10, 10, floorMat);

    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;

    for (const resolution of [ScreenSpaceReflectionResolution.Half, ScreenSpaceReflectionResolution.Full]) {
      ssr.resolution = resolution;
      stepFrames(engine, 2);
      expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(80);
      assertUnboundAtFrameEnd(cam);
    }

    // Roughness >= maxRoughness produces zero reflection and preserves fallback env blue
    floorMat.shaderData.setFloat("material_Roughness", 0.9);
    stepFrames(engine, 2);
    const roughFloor = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    expect(roughFloor.maxR).toBeLessThan(5);
    expect(roughFloor.avgB).toBeGreaterThan(40);
    expect(drainGlErrors(gl)).toEqual([]);

    floorMat.destroy(true);
    rt.destroy(true);
    tex.destroy(true);
  });

  it("handles Depth24-only and R16F->RG8 depth fallback, RGBA16F-unsupported graceful degradation, HDR NaN sanitization, and farClip>65K sentinel", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120, true);
    createdEngines.push(engine);

    const { rt, tex } = createReadbackRT(engine, 160, 120);
    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.35, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.nearClipPlane = 0.2;
    cam.farClipPlane = 100000;
    cam.renderTarget = rt;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const floorMat = new PBRMaterial(engine);
    floorMat.baseColor = new Color(1, 1, 1, 1);
    floorMat.metallic = 1.0;
    floorMat.roughness = 0.02;
    addPlane(engine, root, "mirrorFloor", [0, 0, -0.8], 10, 10, floorMat);

    const wallMat = new PBRMaterial(engine);
    wallMat.roughness = 1.0;
    wallMat.emissiveColor = new Color(12.0, 0, 0, 1);
    const wall = addBox(engine, root, "hdrWideWall", [0, 1.85, -1.8], [8.0, 2.0, 0.4], wallMat);

    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    cam.enableHDR = true;
    ssr.edgeFade = 0.45;

    // 1. Depth24-only + R16F -> RG8 linear-depth fallback while RGBA16F stays supported
    const depthMock = mockDepthOnly(engine);
    const packedDepthMock = mockPackedDepthRG8(engine);
    const ssrPass = getSSRPass(cam);
    const packedDepthMacro = ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8");
    const buildPassIndex = getSSRPassIndex(ssrPass, "BuildLinearDepth");
    const tracePassIndex = getSSRPassIndex(ssrPass, "Trace");
    const capturePassIndex = getSSRPassIndex(ssrPass, "CaptureColor");
    let packedMacroDuringBuild: boolean | null = null;
    let packedMacroDuringTrace: boolean | null = null;
    let packedMacroDuringCapture: boolean | null = null;
    const origBlit = Blitter.blitTexture.bind(Blitter);
    const blitSpy = vi.spyOn(Blitter, "blitTexture").mockImplementation((...args: any[]) => {
      if (args[5] === ssrPass._material) {
        const isPacked = ssrPass._material.shaderData._macroCollection.isEnable(packedDepthMacro);
        if (args[6] === buildPassIndex) packedMacroDuringBuild = isPacked;
        if (args[6] === tracePassIndex) packedMacroDuringTrace = isPacked;
        if (args[6] === capturePassIndex) packedMacroDuringCapture = isPacked;
      }
      return origBlit(...args);
    });
    stepFrames(engine, 2);
    blitSpy.mockRestore();
    expect(ssrPass._caps.usesPackedDepthRG8).toBe(true);
    expect(ssrPass._caps.depthColorFormat).toBe(TextureFormat.R8G8_UNorm);
    expect(ssrPass._resources.linearDepthRT[0]!.getColorTexture(0)!.format).toBe(TextureFormat.R8G8_UNorm);
    expect(ssrPass._resources.linearDepthRT[0]!.getColorTexture(0)!.mipmapCount).toBe(1);
    expect(packedMacroDuringBuild).toBe(true);
    expect(packedMacroDuringTrace).toBe(true);
    expect(packedMacroDuringCapture).toBe(false);
    expect(ssrPass._material.shaderData._macroCollection.isEnable(packedDepthMacro)).toBe(false);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(60);
    packedDepthMock.mockRestore();
    depthMock.mockRestore();

    // 2. Graceful degradation when RGBA16F is unsupported: DepthPrepass falls back to DepthOnly,
    //    camera_DepthNormalsTexture stays 1x1 transparent black, and SSR silently skips without allocating persistent RTs.
    const noFloatMock = mockUnsupportedRGBA16F(engine);
    const warnSpy = vi.spyOn(Logger, "warn");
    const pipeline = cam._renderPipeline as any;
    const fallbackTex = engine._basicResources.transparentBlackTexture2D;
    try {
      expect(() => stepFrames(engine, 2)).not.toThrow();
      expect(pipeline._depthPrepass.renderTarget).not.toBeNull();
      expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
      expect(cam.shaderData.getTexture("camera_DepthTexture")).toBe(pipeline._depthPrepass.renderTarget.depthTexture);
      expect(cam.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackTex);
      expect(ssrPass._state).toBe(SSRState.Skipped);
      expect(getSSRRetainedBytes(ssrPass)).toBe(0);
      expect(cam.shaderData._macroCollection.isEnable(ShaderMacro.getByName("CAMERA_ENABLE_SSR"))).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
      assertUnboundAtFrameEnd(cam);
    } finally {
      noFloatMock.mockRestore();
      warnSpy.mockRestore();
    }

    // Recover cleanly once RGBA16F is available again
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Active);

    // 3. HDR NaN / Inf / negative sanitization in CaptureColor across Half and Full
    const nanShader = Shader.create(`Shader "Test/HDRNanEmitter" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          VertexShader = vert; FragmentShader = frag;
          #include "ShaderLibrary/Common/Common.glsl"
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          float material_Zero;
          void vert(Attributes attr) { gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); }
          void frag() { gl_FragColor = vec4(0.0 / material_Zero, 1.0 / material_Zero, -5.0, 1.0); }
        }
      }
    }`);
    createdShaders.push(nanShader);
    const nanMat = new Material(engine, nanShader);
    nanMat.shaderData.setFloat("material_Zero", 0.0);
    wall.isActive = false;
    const nanWall = addBox(engine, root, "nanWall", [0, 1.85, -1.8], [3.2, 2.0, 0.4], nanMat);
    for (const resolution of [ScreenSpaceReflectionResolution.Half, ScreenSpaceReflectionResolution.Full]) {
      ssr.resolution = resolution;
      stepFrames(engine, 2);
      const pyrTex = ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
      if (pyrTex.format !== TextureFormat.R8G8B8A8_UNorm) {
        const pyrBuf = new Float32Array(pyrTex.width * pyrTex.height * 4);
        pyrTex.getPixelBuffer(0, 0, pyrTex.width, pyrTex.height, 0, pyrBuf);
        for (let i = 0; i < pyrBuf.length; i += 4) {
          for (let c = 0; c < 3; c++) {
            const v = pyrBuf[i + c];
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(64512);
          }
        }
      }
    }

    // 4. farClip=100000 sky background does not falsely match scene reflection
    nanWall.destroy();
    nanMat.destroy();
    nanShader.destroy(true);
    cam.enableHDR = false;
    scene.background.solidColor.set(0, 0, 1, 1);
    cam.invalidateRenderHistory();
    stepFrames(engine, 3);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxB).toBeLessThan(15);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("eliminates PBR double compilation across Warmup/Active/Skipped/resolution switches and keeps 3-pass SSR variants minimal", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const { rt, tex } = createReadbackRT(engine, 160, 120);
    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.35, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.renderTarget = rt;

    const beaconMat = new UnlitMaterial(engine);
    beaconMat.baseColor = new Color(0, 4, 0, 1);
    addBox(engine, root, "greenBeacon", [0, 1.2, -1.8], [3.2, 2.0, 0.3], beaconMat);

    const floorMat = new PBRMaterial(engine);
    floorMat.baseColor = new Color(0.02, 0.02, 0.02, 1);
    floorMat.metallic = 1.0;
    floorMat.roughness = 0.02;
    addPlane(engine, root, "floor", [0, 0, -0.4], 6, 6, floorMat);

    const pbrForwardPass = Shader.find("PBR")!.subShaders[0].passes.find(
      (p) => p.getTagValue("pipelineStage") === "Forward"
    )!;
    const pbrCompileSpy = vi.spyOn(pbrForwardPass as any, "_compileShaderProgram");

    const ssr = scene.screenSpaceReflection;
    const pass = getSSRPass(cam);
    const passes = (pass._material.shader.subShaders[0] as any).passes as any[];
    expect(passes.map((p) => p.name)).toEqual(["BuildLinearDepth", "Trace", "CaptureColor"]);
    const compileSpies = new Map<string, ReturnType<typeof vi.spyOn>>();
    for (const p of passes) {
      compileSpies.set(p.name, vi.spyOn(p, "_compileShaderProgram"));
    }

    // Enabling SSR compiles PBR Forward ONCE on WarmupColor (with 1x1 transparentBlack fallback);
    // Active, resolution switches, DepthNormalsRoughness toggles, and zeroed params trigger 0 additional PBR compilations.
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    cam.enableScreenSpaceReflection = true;
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    engine.update();
    expect(pass._state).toBe(SSRState.WarmupColor);
    expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(engine._basicResources.transparentBlackTexture2D);
    expect(sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85).maxG).toBeLessThan(5);
    expect(pbrCompileSpy.mock.calls.length).toBeLessThanOrEqual(1);

    pbrCompileSpy.mockClear();
    for (const resolution of [ScreenSpaceReflectionResolution.Half, ScreenSpaceReflectionResolution.Full]) {
      ssr.resolution = resolution;
      stepFrames(engine, 2);
      const matMacros = pass._material.shaderData._macroCollection;
      expect(matMacros.isEnable(ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8"))).toBe(false);
      assertUnboundAtFrameEnd(cam);
    }

    // Missing DepthNormalsRoughness or zeroing intensity/maxRoughness enters Skipped without recompiling PBR
    cam.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    expect(pass._state).toBe(SSRState.Skipped);
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    stepFrames(engine, 2);
    expect(pass._state).toBe(SSRState.Active);

    ssr.intensity = 0;
    engine.update();
    expect(pass._state).toBe(SSRState.Skipped);
    expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(engine._basicResources.transparentBlackTexture2D);
    ssr.intensity = 1.0;
    ssr.maxRoughness = 0;
    engine.update();
    expect(pass._state).toBe(SSRState.Skipped);
    ssr.maxRoughness = 0.5;
    stepFrames(engine, 2);
    expect(pbrCompileSpy).not.toHaveBeenCalled();

    // Minimal variants across the 3 SSR passes (Trace has no resolution macro -> single variant)
    expect(compileSpies.get("BuildLinearDepth")!.mock.calls.length).toBeLessThanOrEqual(2);
    expect(compileSpies.get("Trace")!.mock.calls.length).toBe(1);
    expect(compileSpies.get("CaptureColor")!.mock.calls.length).toBeLessThanOrEqual(2);

    // Re-visiting already-compiled resolutions hits cached programs (0 new compilations)
    for (const spy of compileSpies.values()) spy.mockClear();
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    stepFrames(engine, 2);
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    stepFrames(engine, 2);
    for (const spy of compileSpies.values()) {
      expect(spy.mock.calls.length).toBe(0);
    }
    expect(sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85).maxG).toBeGreaterThan(60);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("builds single-level mip-0 linearDepthRT across odd, rectangular, and narrow fractional viewports", async () => {
    const { engine, scene, gl } = await createTestEngine(64, 64);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    const camera = camEnt.addComponent(Camera);
    camera.farClipPlane = 100;
    camera.isOrthographic = true;
    camera.orthographicSize = 1;
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const mat = new PBRMaterial(engine);
    mat.roughness = 0.05;
    addBox(engine, root, "receiver", [0, 0, -3], [4, 4, 1], mat);

    const ssr = scene.screenSpaceReflection;
    camera.enableScreenSpaceReflection = true;

    // 1. Odd, 1x1, and rectangular targets across Half (2x2/3x3 min-depth) and Full (1-tap)
    for (const [width, height] of [
      [3, 5],
      [1, 4],
      [1, 1],
      [2, 100],
      [16, 64],
      [17, 9]
    ]) {
      const { rt, tex } = createReadbackRT(engine, width, height);
      camera.renderTarget = rt;
      for (const resolution of [ScreenSpaceReflectionResolution.Half, ScreenSpaceReflectionResolution.Full]) {
        ssr.resolution = resolution;
        const scale = resolution === ScreenSpaceReflectionResolution.Full ? 1.0 : 0.5;
        stepFrames(engine, 2);
        const pass = getSSRPass(camera);
        expect(isSSRActiveForCamera(camera)).toBe(true);
        const expectedW = Math.max(1, Math.floor(width * scale));
        const expectedH = Math.max(1, Math.floor(height * scale));
        const depth = pass._resources.linearDepthRT[1 - pass._history.linearDepthPingPongIndex]!.getColorTexture(
          0
        ) as Texture2D;
        const colorTex = pass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
        expect(depth.width).toBe(expectedW);
        expect(depth.height).toBe(expectedH);
        expect(depth.mipmapCount).toBe(1);
        if (Math.max(expectedW, expectedH) === 1) {
          expect(colorTex.mipmapCount).toBe(1);
          expect(pass._frame.maxColorMip).toBe(0);
        } else {
          expect(colorTex.mipmapCount).toBeGreaterThan(1);
        }
        for (const v of readSSRDepthBuffer(depth, pass._caps.usesPackedDepthRG8, camera.farClipPlane)) {
          expect(v).toBeCloseTo(2.5, 1);
        }
      }
      camera.renderTarget = null;
      rt.destroy(true);
      tex.destroy(true);
    }

    // 2. Narrow fractional 7.75px Half-res footprint still captures edge occluder
    const { rt: narrowRT, tex: narrowTex } = createReadbackRT(engine, 32, 8);
    root.clearChildren();
    const nCam = root.createChild("nCam").addComponent(Camera);
    nCam.entity.transform.setPosition(0, 0, 5);
    nCam.entity.transform.lookAt(new Vector3(0, 0, 0));
    nCam.nearClipPlane = 0.5;
    nCam.farClipPlane = 100;
    nCam.fieldOfView = 75;
    nCam.renderTarget = narrowRT;
    nCam.viewport.w = 7.75 / 8;
    nCam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    nCam.enableScreenSpaceReflection = true;
    ssr.resolution = ScreenSpaceReflectionResolution.Half;
    const redOcc = new PBRMaterial(engine);
    redOcc.emissiveColor = new Color(1, 0, 0, 1);
    addBox(engine, root, "topBar", [0, 1.95, 2], [20, 0.35, 0.2], redOcc);
    stepFrames(engine, 2);
    const nPass = getSSRPass(nCam);
    const nDepth = nPass._resources.linearDepthRT[1 - nPass._history.linearDepthPingPongIndex]!.getColorTexture(
      0
    ) as Texture2D;
    const nBuf = readSSRDepthBuffer(nDepth, nPass._caps.usesPackedDepthRG8, nCam.farClipPlane);
    expect(Math.min(...Array.from(nBuf))).toBeLessThan(10);
    expect(drainGlErrors(gl)).toEqual([]);

    narrowRT.destroy(true);
    narrowTex.destroy(true);
  });

  it("generates hardware color mipmaps on both Half and Full and isolates split-screen viewports", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 0, 5);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const quadMat = new PBRMaterial(engine);
    quadMat.roughness = 0.05;
    quadMat.baseColor = new Color(0, 0, 1, 1);
    quadMat.emissiveColor = new Color(0.2, 0.5, 0.9, 1);
    const quadEnt = addPlane(engine, root, "quad", [0, 0, 0], 12, 12, quadMat);
    quadEnt.transform.setRotation(90, 0, 0);

    const ssr = scene.screenSpaceReflection;
    const ssrPass = getSSRPass(cam);
    cam.enableScreenSpaceReflection = true;

    const assertMipBlue = (texture: Texture2D) => {
      const isByte = texture.format === TextureFormat.R8G8B8A8_UNorm;
      const scale = isByte ? 1 / 255 : 1;
      for (let mip = 0; mip <= 3; mip++) {
        const mw = Math.max(1, texture.width >> mip);
        const mh = Math.max(1, texture.height >> mip);
        const buf = isByte ? new Uint8Array(mw * mh * 4) : new Float32Array(mw * mh * 4);
        texture.getPixelBuffer(0, 0, mw, mh, mip, buf);
        expect(buf[(Math.floor(mh / 2) * mw + Math.floor(mw / 2)) * 4 + 2] * scale).toBeGreaterThan(0.2);
      }
    };

    // 1. Both Half and Full call hardware generateMipmaps() on prevColorTex and populate mip 0..3
    for (const resolution of [ScreenSpaceReflectionResolution.Half, ScreenSpaceReflectionResolution.Full]) {
      ssr.resolution = resolution;
      engine.update();
      const pyrTex = ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
      const genSpy = vi.spyOn(pyrTex, "generateMipmaps");
      stepFrames(engine, 2);
      expect(genSpy).toHaveBeenCalledTimes(2);
      assertMipBlue(pyrTex);
      genSpy.mockRestore();
    }

    // 2. Odd-width 101x64 split-screen sourceScaleOffset isolation across both Half and Full
    const oddTex = new Texture2D(engine, 101, 64, TextureFormat.R8G8B8A8_UNorm, true, false);
    const oddRT = new RenderTarget(engine, 101, 64, oddTex, TextureFormat.Depth24Stencil8);
    oddRT.autoGenerateMipmaps = false;
    cam.renderTarget = oddRT;
    cam.viewport = new Vector4(0, 0, 0.5, 1);
    cam.priority = 1;
    scene.background.solidColor.set(0, 0, 1, 1);
    quadEnt.destroy();

    const camRight = root.createChild("camRight").addComponent(Camera);
    camRight.renderTarget = oddRT;
    camRight.viewport = new Vector4(0.5, 0, 0.5, 1);
    camRight.priority = 0;
    const redMat = new UnlitMaterial(engine);
    redMat.baseColor = new Color(1, 0, 0, 1);
    const redEnt = addPlane(engine, root, "redQuad", [0, 0, 0], 20, 20, redMat);
    redEnt.transform.setRotation(90, 0, 0);
    redEnt.layer = 1 << 5;
    cam.cullingMask = ~(1 << 5);
    camRight.cullingMask = 1 << 5;
    camRight.entity.transform.setPosition(0, 0, 3);
    camRight.entity.transform.lookAt(new Vector3(0, 0, 0));

    for (const resolution of [ScreenSpaceReflectionResolution.Half, ScreenSpaceReflectionResolution.Full]) {
      ssr.resolution = resolution;
      stepFrames(engine, 2);
      const pyrOdd = ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
      const { rt: readRT, tex: readTex } = createReadbackRT(engine, pyrOdd.width, pyrOdd.height);
      engine._renderContext.camera = cam;
      Blitter.blitTexture(engine, pyrOdd, readRT);
      engine._renderContext.camera = null!;
      const pyrPixels = new Uint8Array(pyrOdd.width * pyrOdd.height * 4);
      readTex.getPixelBuffer(0, 0, pyrOdd.width, pyrOdd.height, 0, pyrPixels);
      let maxR = 0;
      let maxB = 0;
      for (let i = 0; i < pyrPixels.length; i += 4) {
        if (pyrPixels[i] > maxR) maxR = pyrPixels[i];
        if (pyrPixels[i + 2] > maxB) maxB = pyrPixels[i + 2];
      }
      expect(maxB).toBeGreaterThan(200);
      expect(maxR).toBe(0);
      readRT.destroy(true);
      readTex.destroy(true);
    }
    expect(drainGlErrors(gl)).toEqual([]);

    oddRT.destroy(true);
    oddTex.destroy(true);
  });

  it("preserves opted-out Sheen specular, supports direct HDR RT, releases on zero-viewport opt-out, and avoids Blitter splice GC", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 160);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    const cam = camEnt.addComponent(Camera);
    cam.entity.transform.setPosition(0, 0, 3);
    cam.entity.transform.lookAt(new Vector3(0, 0, 0));
    cam.farClipPlane = 50;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    // 1. Enabling SSR must not crush Sheen specular when no specular env map is bound
    const { rt: sheenRT, tex: sheenTex } = createReadbackRT(engine, 64, 64);
    cam.renderTarget = sheenRT;
    cam.enableScreenSpaceReflection = false;

    const blackAO = new Texture2D(engine, 1, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    blackAO.setPixelBuffer(new Uint8Array([0, 0, 0, 255]));
    const sheenMat = new PBRMaterial(engine);
    sheenMat.baseColor = new Color(0, 0, 0, 1);
    sheenMat.roughness = 1.0;
    sheenMat.occlusionTexture = blackAO;
    sheenMat.sheenColor = new Color(1, 1, 1, 1);
    sheenMat.sheenRoughness = 0.8;
    const sphereEnt = root.createChild("sheenSphere");
    const sphereRenderer = sphereEnt.addComponent(MeshRenderer);
    sphereRenderer.mesh = PrimitiveMesh.createSphere(engine, 1.0);
    sphereRenderer.setMaterial(sheenMat);

    const ssr = scene.screenSpaceReflection;
    engine.update();
    const sheenOff = sampleRegionRGB(sheenTex, 0, 0, 1, 1).maxR;
    expect(sheenOff).toBeGreaterThan(20);

    cam.enableScreenSpaceReflection = true;
    engine.update();
    expect(sampleRegionRGB(sheenTex, 0, 0, 1, 1).maxR).toBe(sheenOff);

    cam.enableScreenSpaceReflection = false;
    engine.update();
    expect(sampleRegionRGB(sheenTex, 0, 0, 1, 1).maxR).toBe(sheenOff);

    sphereEnt.destroy();
    sheenRT.destroy(true);
    sheenTex.destroy(true);
    blackAO.destroy(true);

    // 2. Steady-state Full SSR performs 0 `_batchSharedFields.splice` allocations,
    //    and zero-width viewport skips/invalidates history & opt-out releases persistent RTs immediately.
    const { rt: ssrRT, tex: ssrTex } = createReadbackRT(engine, 128, 128);
    cam.renderTarget = ssrRT;
    cam.entity.transform.setPosition(0, 1.2, 2.8);
    cam.entity.transform.lookAt(new Vector3(0, 0.2, -1.0));
    const mirrorMat = new PBRMaterial(engine);
    mirrorMat.baseColor = new Color(1, 1, 1, 1);
    mirrorMat.metallic = 1.0;
    mirrorMat.roughness = 0.02;
    addPlane(engine, root, "floor", [0, 0, -0.8], 10, 10, mirrorMat);
    const wallMat = new PBRMaterial(engine);
    wallMat.roughness = 1.0;
    wallMat.emissiveColor = new Color(8.0, 0, 0, 1);
    addBox(engine, root, "hdrWall", [0, 1.6, -1.8], [6.0, 2.0, 0.4], wallMat);

    cam.enableScreenSpaceReflection = true;
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    stepFrames(engine, 2);
    const ssrPass = getSSRPass(cam);
    expect(ssrPass._state).toBe(SSRState.Active);

    const blitterFields = (Blitter as any)._rendererShaderData._batchSharedFields as number[];
    const spliceSpy = vi.spyOn(blitterFields, "splice");
    engine.update();
    expect(spliceSpy).not.toHaveBeenCalled();
    spliceSpy.mockRestore();

    const pyrRT = ssrPass._resources.prevColorPyramidRT as RenderTarget;
    expect(pyrRT.destroyed).toBe(false);
    cam.viewport = new Vector4(0, 0, 0, 1);
    // Engine.update() skips camera.render() on 0-width viewports; verify both direct onPrepare guard and immediate opt-out release.
    expect(ssrPass.onPrepare(engine._renderContext, false, false, true)).toBe(false);
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(ssrPass._history.hasHistory).toBe(false);
    expect(pyrRT.destroyed).toBe(false);
    assertUnboundAtFrameEnd(cam);

    cam.enableScreenSpaceReflection = false;
    expect(pyrRT.destroyed).toBe(true);
    expect(ssrPass._state).toBe(SSRState.Disabled);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);

    // 3. Direct external RGBA16F renderTarget with enableHDR=false preserves HDR reflection (> 2.0)
    if (engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      const hdrTex = new Texture2D(engine, 160, 160, TextureFormat.R16G16B16A16_SFloat, false, false);
      const hdrRT = new RenderTarget(engine, 160, 160, hdrTex, TextureFormat.Depth24, 1);
      cam.viewport = new Vector4(0, 0, 1, 1);
      cam.renderTarget = hdrRT;
      cam.enableHDR = false;
      cam.enableScreenSpaceReflection = true;
      ssr.resolution = ScreenSpaceReflectionResolution.Half;
      stepFrames(engine, 2);
      expect(ssrPass._caps.ssrColorFormat).toBe(TextureFormat.R16G16B16A16_SFloat);

      const pixels = new Float32Array(160 * 160 * 4);
      hdrTex.getPixelBuffer(0, 0, 160, 160, 0, pixels);
      let floorMaxR = 0;
      for (let y = Math.floor(160 * 0.65); y < Math.floor(160 * 0.95); y++) {
        for (let x = Math.floor(160 * 0.25); x < Math.floor(160 * 0.75); x++) {
          const r = pixels[(y * 160 + x) * 4];
          if (r > floorMaxR) floorMaxR = r;
        }
      }
      expect(floorMaxR).toBeGreaterThan(2.0);
      cam.renderTarget = null;
      hdrRT.destroy(true);
      hdrTex.destroy(true);
    }

    expect(drainGlErrors(gl)).toEqual([]);
    ssrRT.destroy(true);
    ssrTex.destroy(true);
  });

  it("uses SRGB8_ALPHA8 for LDR trace buffers, preserves dark-tone detail, and switches cleanly to linear RGBA16F in HDR", async () => {
    const { engine, scene, gl } = await createTestEngine(128, 128);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    const cam = camEnt.addComponent(Camera);
    cam.entity.transform.setPosition(0, 1.2, 2.8);
    cam.entity.transform.lookAt(new Vector3(0, 0.2, -1.0));
    cam.farClipPlane = 50;
    const { rt, tex } = createReadbackRT(engine, 128, 128);
    cam.renderTarget = rt;
    cam.enableHDR = false;
    cam.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;

    const floorMat = new PBRMaterial(engine);
    floorMat.baseColor = new Color(1, 1, 1, 1);
    floorMat.metallic = 1.0;
    floorMat.roughness = 0.02;
    addPlane(engine, root, "floor", [0, 0, -0.8], 10, 10, floorMat);

    const wallMat = new PBRMaterial(engine);
    wallMat.roughness = 1.0;
    // Linear 0.0016 rounds to 0/255 on linear RGBA8 (crushed to pure black), but encodes cleanly to ~5/255 on SRGB8_ALPHA8.
    wallMat.emissiveColor = new Color(0.0016, 0, 0, 1);
    addBox(engine, root, "darkWall", [0, 1.6, -1.8], [6.0, 2.0, 0.4], wallMat);

    const ssr = scene.screenSpaceReflection;
    const ssrPass = getSSRPass(cam);
    cam.enableScreenSpaceReflection = true;
    ssr.resolution = ScreenSpaceReflectionResolution.Full;
    engine.update(); // WarmupColor

    // 1. Pooled LDR traceOutRT uses single-attachment SRGB8_ALPHA8 and preserves dark-tone detail (>= 4/255)
    captureTraceOutRT(ssrPass, engine, (traceOutRT) => {
      expect(traceOutRT.colorTextureCount).toBe(1);
      expect(traceOutRT.getColorTexture(0)!.format).toBe(TextureFormat.R8G8B8A8_UNorm);
      expect(traceOutRT.getColorTexture(0)!.isSRGBColorSpace).toBe(true);
    });
    expect(sampleRegionRGB(tex, 0.3, 0.65, 0.7, 0.92).maxR).toBeGreaterThanOrEqual(4);

    // 2. Switching to HDR allocates linear RGBA16F pooled traceOutRT
    if (engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      cam.enableHDR = true;
      engine.update(); // WarmupColor
      captureTraceOutRT(ssrPass, engine, (traceOutRT) => {
        const hdrTraceColor = traceOutRT.getColorTexture(0)!;
        expect(hdrTraceColor.format).toBe(TextureFormat.R16G16B16A16_SFloat);
        expect(hdrTraceColor.isSRGBColorSpace).toBe(false);
      });
    }

    expect(drainGlErrors(gl)).toEqual([]);
    rt.destroy(true);
    tex.destroy(true);
  });
});
