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
  Material,
  MeshRenderer,
  MSAASamples,
  PBRMaterial,
  PostProcess,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  ScreenSpaceReflection,
  ScreenSpaceReflectionQuality,
  Shader,
  ShaderMacro,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFilterMode,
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
  FirstTrace: "first-trace",
  ActiveSteady: "active-steady",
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

function mockPackedFormats(engine: WebGLEngine) {
  const rhi = engine._hardwareRenderer;
  const supportsFormat = rhi.supportsRenderTargetColorFormat.bind(rhi);
  return vi.spyOn(rhi, "supportsRenderTargetColorFormat").mockImplementation((format) => {
    return (
      format !== TextureFormat.R16_SFloat && format !== TextureFormat.R16G16B16A16_SFloat && supportsFormat(format)
    );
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
  return Boolean(ssrPass && (ssrPass._state === SSRState.FirstTrace || ssrPass._state === SSRState.ActiveSteady));
}

function assertUnboundAtFrameEnd(cam: Camera): void {
  expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(cam.engine._basicResources.transparentBlackTexture2D);
  const ssrPass = getSSRPass(cam);
  if (ssrPass) {
    expect(ssrPass._traceExecutor._upsampleRT).toBeNull();
  }
  const engineMacros = cam.engine._macroCollection;
  for (const macroName of ["CAMERA_ENABLE_SSR", "SSR_PACKED_DEPTH_RG8", "CAMERA_DEPTH_NORMALS_PACKED_OCT8"]) {
    expect(engineMacros.isEnable(ShaderMacro.getByName(macroName))).toBe(false);
  }
}

function getActiveSSROutputTexture(ssrPass: any): Texture2D {
  if (ssrPass._frame.preset.useTemporal) {
    const writtenIdx = ssrPass._history.temporalPingPongIndex === 0 ? 1 : 0;
    return ssrPass._resources.ssrPingPongRT[writtenIdx]!.getColorTexture(0) as Texture2D;
  }
  return ssrPass._resources.traceOutRT!.getColorTexture(0) as Texture2D;
}

function getSSRRetainedBytes(ssrPass: any): number {
  if (!ssrPass) return 0;
  const res = ssrPass._resources;
  const rts: Array<RenderTarget | null | undefined> = [
    res.traceOutRT,
    res.prevNormalRoughnessRT,
    res.prevColorPyramidRT,
    res.hiZRT[0],
    res.hiZRT[1],
    res.ssrPingPongRT[0],
    res.ssrPingPongRT[1]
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

function encodeHalfFloat(val: number): number {
  if (val === 0) return 0;
  const sign = val < 0 ? 1 : 0;
  const abs = Math.abs(val);
  const exp = Math.floor(Math.log2(abs));
  const frac = abs / Math.pow(2, exp) - 1;
  const biasedExp = Math.max(0, Math.min(31, exp + 15));
  const mant = Math.round(frac * 1024) & 0x3ff;
  return (sign << 15) | (biasedExp << 10) | mant;
}

function readSSRDepthBuffer(tex: Texture2D, packedRG8: boolean, farClip: number, mipLevel = 0): Float32Array {
  const w = Math.max(1, tex.width >> mipLevel);
  const h = Math.max(1, tex.height >> mipLevel);
  const result = new Float32Array(w * h);
  if (packedRG8) {
    const channels = tex.format === TextureFormat.R8G8_UNorm ? 2 : 4;
    const raw = new Uint8Array(w * h * channels);
    tex.getPixelBuffer(0, 0, w, h, mipLevel, raw);
    for (let i = 0; i < w * h; i++) {
      const hi = raw[i * channels];
      const lo = raw[i * channels + 1];
      const u = (hi * 256 + lo) / 65535;
      result[i] = u * u * farClip;
    }
  } else {
    const raw = new Float32Array(w * h * 4);
    tex.getPixelBuffer(0, 0, w, h, mipLevel, raw);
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

  it("enforces Scene screenSpaceReflection defaults, clamping, and Camera.enableScreenSpaceReflection / CAMERA_ENABLE_SSR lifecycle", async () => {
    const { engine, scene } = await createTestEngine();
    createdEngines.push(engine);

    const cam = scene.createRootEntity("cam").addComponent(Camera);
    const ssr = scene.screenSpaceReflection;
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");
    expect(ssr).toBeInstanceOf(ScreenSpaceReflection);
    expect("enabled" in ssr).toBe(false);
    expect(ssr.quality).toBe(ScreenSpaceReflectionQuality.Medium);
    expect(ssr.intensity).toBe(1.0);
    expect(ssr.maxRoughness).toBe(0.5);
    expect(ssr.maxDistance).toBe(25);
    expect(ssr.thickness).toBe(0.15);
    expect(ssr.edgeFade).toBe(0.1);
    expect(cam.enableScreenSpaceReflection).toBe(false);
    expect(cam.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(scene.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);

    ssr.intensity = -2;
    expect(ssr.intensity).toBe(0);
    ssr.intensity = 1.25;
    expect(ssr.intensity).toBe(1);
    ssr.maxRoughness = 3;
    expect(ssr.maxRoughness).toBe(1);
    ssr.maxDistance = 0.001;
    expect(ssr.maxDistance).toBe(0.1);
    ssr.maxDistance = Number.POSITIVE_INFINITY;
    expect(ssr.maxDistance).toBe(1000);
    ssr.thickness = 0;
    expect(ssr.thickness).toBe(0.005);
    ssr.edgeFade = 2;
    expect(ssr.edgeFade).toBe(0.5);
    ssr.quality = ScreenSpaceReflectionQuality.High;
    expect(ssr.quality).toBe(ScreenSpaceReflectionQuality.High);

    cam.enableScreenSpaceReflection = true;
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

  it("progresses state machine across Warmup/FirstTrace/ActiveSteady, Cut, Quality switches, Skipped paths, and DeviceLost", async () => {
    const { engine, scene, gl } = await createTestEngine(200, 100);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.5, 4);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    addPlane(engine, root, "floor", [0, 0, 0], 8, 8, floorMat);

    engine.update();
    engine._renderTargetPool.gc();
    const baselineTexMem = engine.renderingStatistics.textureMemory;
    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.Medium;

    // WarmupColor -> FirstTrace -> ActiveSteady
    engine.update();
    const ssrPass = getSSRPass(cam);
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    expect(isSSRActiveForCamera(cam)).toBe(false);
    assertUnboundAtFrameEnd(cam);

    engine.update();
    expect(ssrPass._state).toBe(SSRState.FirstTrace);
    expect(isSSRActiveForCamera(cam)).toBe(true);
    expect(ssrPass._resources.hiZRT[0]!.width).toBe(100);
    expect(ssrPass._resources.hiZRT[0]!.height).toBe(50);

    engine.update();
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);
    const mediumBytes = getSSRRetainedBytes(ssrPass);
    expect(mediumBytes).toBeGreaterThan(0);

    // Camera cut resets history back to WarmupColor
    cam.invalidateRenderHistory();
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    assertUnboundAtFrameEnd(cam);
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);

    // Medium -> High (Hi-Z + pooled BilateralUpsample) -> Low (0.25x, non-temporal)
    ssr.quality = ScreenSpaceReflectionQuality.High;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.WarmupColor);
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);
    expect(ssrPass._resources.hiZRT[0]!.getColorTexture(0)!.mipmapCount).toBeGreaterThan(1);
    assertUnboundAtFrameEnd(cam);

    // Changing intensity or maxRoughness invalidates temporal history only (no WarmupColor re-entry)
    ssr.intensity = 0.5;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.FirstTrace);
    expect(ssrPass._history.hasColorHistory).toBe(true);
    expect(ssrPass._history.hasHiZHistory).toBe(true);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);

    ssr.maxRoughness = 0.4;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.FirstTrace);
    expect(ssrPass._history.hasColorHistory).toBe(true);
    expect(ssrPass._history.hasHiZHistory).toBe(true);
    ssr.intensity = 1.0;
    ssr.maxRoughness = 0.6;

    ssr.quality = ScreenSpaceReflectionQuality.Low;
    stepFrames(engine, 2);
    expect(ssrPass._state).toBe(SSRState.FirstTrace);
    expect(ssrPass._resources.hiZRT[0]!.width).toBe(50);
    expect(ssrPass._resources.hiZRT[0]!.height).toBe(25);
    expect(ssrPass._resources.hiZRT[0]!.getColorTexture(0)!.mipmapCount).toBe(1);
    expect(getSSRRetainedBytes(ssrPass)).toBeLessThan(mediumBytes);

    // Non-2D render targets & replacementShader skip SSR safely while keeping history
    const skipUnlitMat = new UnlitMaterial(engine);
    cam.setReplacementShader(skipUnlitMat.shader);
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    expect(getSSRRetainedBytes(ssrPass)).toBeGreaterThan(0);
    cam.resetReplacementShader();
    skipUnlitMat.destroy();

    const depthOnlyRT = new RenderTarget(engine, 200, 100, null, TextureFormat.Depth24, 1);
    cam.renderTarget = depthOnlyRT;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    const cubeTex = new TextureCube(engine, 64, TextureFormat.R8G8B8A8_UNorm, false, false);
    const cubeRT = new RenderTarget(engine, 64, 64, cubeTex, TextureFormat.Depth24Stencil8, 1);
    cam.renderTarget = cubeRT;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Skipped);
    engine._renderContext.camera = cam;
    (cam._renderPipeline as any).render(engine._renderContext, TextureCubeFace.PositiveX);
    engine._renderContext.camera = null!;
    expect(ssrPass._state).toBe(SSRState.Skipped);
    cam.renderTarget = null;
    cubeRT.destroy(true);
    cubeTex.destroy(true);
    depthOnlyRT.destroy(true);

    // Disabled reclaims GPU memory cleanly
    cam.enableScreenSpaceReflection = false;
    engine.update();
    expect(ssrPass._state).toBe(SSRState.Disabled);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    engine._renderTargetPool.gc();
    expect(engine.renderingStatistics.textureMemory).toBe(baselineTexMem);

    // DeviceLost -> ContextLost -> DeviceRestored
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    cam.enableScreenSpaceReflection = true;
    stepFrames(engine, 3);
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);

    // @ts-ignore simulate engine device loss & restore
    engine._onDeviceLost();
    expect(ssrPass._state).toBe(SSRState.ContextLost);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);
    expect(ssrPass._resources.hiZRT[0]).toBeNull();
    engine.update();
    expect(ssrPass._state).toBe(SSRState.ContextLost);

    const restored = new Promise<void>((resolve) => engine.once(EngineEventType.DeviceRestored, () => resolve()));
    // @ts-ignore
    engine._onDeviceRestored();
    await restored;
    stepFrames(engine, 3);
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);
    expect(drainGlErrors(gl)).toEqual([]);
  });

  it("isolates multi-camera state and reclaims GPU textures, bindings, and macros on disable, GC, and Camera.destroy()", async () => {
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

    const ssr = scene.screenSpaceReflection;
    camA.enableScreenSpaceReflection = true;
    camB.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 3);

    const ssrPassA = getSSRPass(camA);
    const ssrPassB = getSSRPass(camB);
    expect(ssrPassA).not.toBe(ssrPassB);
    expect(ssrPassA._state).toBe(SSRState.ActiveSteady);
    expect(ssrPassB._state).toBe(SSRState.ActiveSteady);
    assertUnboundAtFrameEnd(camA);
    assertUnboundAtFrameEnd(camB);

    // ResourceManager.gc() preserves active isGCIgnored SSR buffers
    const activePyrTex = ssrPassA._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    engine.resourceManager.gc();
    expect(activePyrTex.destroyed).toBe(false);

    // Disabling camB immediately reclaims its persistent textures without touching camA
    camEntB.isActive = false;
    expect(ssrPassB._state).toBe(SSRState.Disabled);
    expect(getSSRRetainedBytes(ssrPassB)).toBe(0);
    expect(camB.shaderData.getTexture("camera_SSRTexture")).toBe(engine._basicResources.transparentBlackTexture2D);
    engine.update();
    expect(ssrPassA._state).toBe(SSRState.ActiveSteady);

    // Destroying camA mid-frame or post-frame cleans up textures without negative refCount
    const writtenIdx = ssrPassA._history.temporalPingPongIndex === 0 ? 1 : 0;
    const ssrTex = ssrPassA._resources.ssrPingPongRT[writtenIdx]!.getColorTexture(0) as Texture2D;
    const hiZTex = ssrPassA._resources.hiZRT[0]!.getColorTexture(0) as Texture2D;
    const prevNRTex = ssrPassA._resources.prevNormalRoughnessRT!.getColorTexture(0) as Texture2D;
    camA.shaderData.setTexture("camera_SSRTexture", ssrTex);

    camA.destroy();
    expect(ssrTex.destroyed).toBe(true);
    expect(hiZTex.destroyed).toBe(true);
    expect(prevNRTex.destroyed).toBe(true);
    expect(ssrTex._getReferCount()).toBe(0);
    expect(hiZTex._getReferCount()).toBe(0);
    expect(prevNRTex._getReferCount()).toBe(0);
    expect(drainGlErrors(gl)).toEqual([]);
  });

  it("scales VRAM monotonically across presets and performs zero Texture2D/RenderTarget allocations at steady state", async () => {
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
    cam.enableScreenSpaceReflection = true;
    const ssrPass = getSSRPass(cam);

    ssr.quality = ScreenSpaceReflectionQuality.Low;
    stepFrames(engine, 2);
    const lowBytes = getSSRRetainedBytes(ssrPass);

    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    stepFrames(engine, 3);
    const medBytes = getSSRRetainedBytes(ssrPass);

    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 3);
    const highBytes = getSSRRetainedBytes(ssrPass);

    expect(lowBytes).toBeGreaterThan(0);
    expect(lowBytes).toBeLessThan(medBytes);
    expect(medBytes).toBeLessThan(highBytes);
    expect(highBytes).toBeLessThan(48 * 1024 * 1024);

    // Steady-state frames must reuse persistent allocations cleanly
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
      stepFrames(engine, 3);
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

  it("renders physically aligned floor reflections across presets, LDR/HDR, intensity, Orthographic, and near-plane geometry", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.35, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.nearClipPlane = 0.2;
    cam.farClipPlane = 50;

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
    cam.enableScreenSpaceReflection = false;
    stepFrames(engine, 3);
    const offFloor = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);

    // Quality sweep: Medium (LDR), High (HDR), VeryHigh (HDR)
    cam.enableScreenSpaceReflection = true;
    for (const quality of [
      ScreenSpaceReflectionQuality.Medium,
      ScreenSpaceReflectionQuality.High,
      ScreenSpaceReflectionQuality.VeryHigh
    ]) {
      ssr.quality = quality;
      cam.enableHDR = quality !== ScreenSpaceReflectionQuality.Medium;
      stepFrames(engine, 3);
      const refl = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
      expect(refl.maxR).toBeGreaterThan(offFloor.maxR + 60);
    }

    // Global intensity scales reflection in [0, 1] and 0 disables reflections cleanly
    cam.enableHDR = false;
    ssr.quality = ScreenSpaceReflectionQuality.High;
    ssr.intensity = 1.0;
    stepFrames(engine, 3);
    const fullIntensity = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    ssr.intensity = 0.25;
    stepFrames(engine, 3);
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
      stepFrames(engine, 3);
      const ssrOutTex = getActiveSSROutputTexture(getSSRPass(cam));
      const { rt: tinyRT, tex: tinyTex } = createReadbackRT(engine, ssrOutTex.width, ssrOutTex.height);
      engine._renderContext.camera = cam;
      Blitter.blitTexture(engine, ssrOutTex, tinyRT);
      engine._renderContext.camera = null!;
      expect(sampleRegionRGB(tinyTex, 0.25, 0.5, 0.75, 0.9).maxR).toBeGreaterThan(20);
      tinyRT.destroy(true);
      tinyTex.destroy(true);
      wallMat.emissiveColor = new Color(4.0, 0, 0, 1);
      cam.enableHDR = false;
    }
    ssr.intensity = 1.0;

    // ClearCoat & Anisotropy no longer override DepthNormals (base surface normal/roughness drives SSR)
    floorMat.roughness = 0.85;
    floorMat.clearCoat = 1.0;
    floorMat.clearCoatRoughness = 0.03;
    stepFrames(engine, 3);
    expect(Math.abs(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).avgR - offFloor.avgR)).toBeLessThan(3);

    floorMat.roughness = 0.03;
    floorMat.clearCoatRoughness = 0.85;
    floorMat.anisotropy = 1.0;
    stepFrames(engine, 3);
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
    stepFrames(engine, 3);
    const orthoFloor = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    expect(orthoFloor.maxR).toBeGreaterThan(orthoOff.maxR + 30);

    // Near-plane straddling + sky-only buffer zeroing
    cam.isOrthographic = false;
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    camEnt.transform.setPosition(0, 0.5, 2.5);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    cam.nearClipPlane = 0.5;
    floorEnt.transform.setPosition(0, 0, 1.5);
    stepFrames(engine, 3);
    expect(sampleRegionRGB(tex, 0.35, 0.72, 0.65, 0.96).maxR).toBeGreaterThan(60);

    camEnt.transform.setPosition(0, 4.0, 20.0);
    camEnt.transform.lookAt(new Vector3(0, 4.0, 30.0));
    stepFrames(engine, 2);
    const outTex = getActiveSSROutputTexture(getSSRPass(cam));
    const emptyBuf =
      outTex.format === TextureFormat.R8G8B8A8_UNorm
        ? new Uint8Array(outTex.width * outTex.height * 4)
        : new Float32Array(outTex.width * outTex.height * 4);
    outTex.getPixelBuffer(0, 0, outTex.width, outTex.height, 0, emptyBuf);
    expect(emptyBuf.every((v) => v === 0)).toBe(true);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("maintains hole-free diagonal reflections under VeryHigh, recovers background behind thin occluders, and handles short-ray linear contact", async () => {
    // 1. High-res diagonal pillar continuity under VeryHigh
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

    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.VeryHigh;
    stepFrames(engine, 5);
    const frameAPixels = new Uint8Array(W * H * 4);
    tex.getPixelBuffer(0, 0, W, H, 0, frameAPixels);
    stepFrames(engine, 4);
    const frameBPixels = new Uint8Array(W * H * 4);
    tex.getPixelBuffer(0, 0, W, H, 0, frameBPixels);

    let reflectedRowsWithZeroGaps = 0;
    let totalReflectedRows = 0;
    let diffSum = 0;
    let diffCount = 0;
    for (let y = 0; y < H; y++) {
      let firstRedX = -1;
      let lastRedX = -1;
      let redCount = 0;
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (offPixels[idx] > 10) continue;
        diffSum += Math.abs(frameAPixels[idx] - frameBPixels[idx]);
        diffCount++;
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
    expect(diffSum / Math.max(diffCount, 1)).toBeLessThan(1.5);

    // 2. Thin foreground branch lattice escape (High Hi-Z) + mid-ground preservation
    root.clearChildren();
    const escapeCam = root.createChild("cam2").addComponent(Camera);
    escapeCam.entity.transform.setPosition(0, 2.2, 2);
    escapeCam.entity.transform.lookAt(new Vector3(0, 0.4, -18));
    escapeCam.fieldOfView = 50;
    escapeCam.renderTarget = rt;
    escapeCam.enableScreenSpaceReflection = true;

    const lakeMat = new PBRMaterial(engine);
    lakeMat.baseColor = new Color(0.5, 0.5, 0.5, 1);
    lakeMat.metallic = 0.85;
    lakeMat.roughness = 0.02;
    addPlane(engine, root, "lake", [0, 0, -13], 30, 24, lakeMat);

    const cliffMat = new UnlitMaterial(engine);
    cliffMat.baseColor = new Color(0, 1, 0, 1);
    addBox(engine, root, "cliff", [0, 7, -17], [30, 16, 0.5], cliffMat);

    const twigMat = new UnlitMaterial(engine);
    twigMat.baseColor = new Color(0.06, 0.04, 0.02, 1);
    for (let i = 0; i < 6; i++) {
      addBox(engine, root, `twig_${i}`, [0, 1.4 + i * 0.5, -1.5], [16, 0.03, 0.03], twigMat);
    }
    const midBoxMat = new UnlitMaterial(engine);
    midBoxMat.baseColor = new Color(1, 0, 0, 1);
    addBox(engine, root, "midBox", [-2.2, 0.8, -8], [1.6, 1.8, 0.8], midBoxMat);

    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 4);
    const px = new Uint8Array(W * H * 4);
    tex.getPixelBuffer(0, 0, W, H, 0, px);
    let behindHits = 0;
    let behindTotal = 0;
    let redHits = 0;
    for (let y = Math.floor(H * 0.58); y < Math.floor(H * 0.72); y++) {
      for (let x = Math.floor(W * 0.4); x < Math.floor(W * 0.75); x++) {
        const idx = (y * W + x) * 4;
        behindTotal++;
        if (px[idx + 1] > 140) behindHits++;
      }
    }
    for (let y = Math.floor(H * 0.5); y < Math.floor(H * 0.9); y++) {
      for (let x = 0; x < Math.floor(W * 0.45); x++) {
        const idx = (y * W + x) * 4;
        if (px[idx] > 140 && px[idx + 1] < 60) redHits++;
      }
    }
    expect(behindHits / behindTotal).toBeGreaterThan(0.55);
    expect(redHits).toBeGreaterThan(200);

    // 3. Linear short-ray first-step contact reflection
    root.clearChildren();
    const shortCam = root.createChild("shortCam").addComponent(Camera);
    shortCam.entity.transform.setPosition(0, 0.9, 1.8);
    shortCam.entity.transform.lookAt(new Vector3(0, 0.1, -0.5));
    shortCam.renderTarget = rt;
    shortCam.enableScreenSpaceReflection = true;
    addPlane(engine, root, "shortFloor", [0, 0, -0.4], 4, 4, lakeMat);
    const shortWallMat = new PBRMaterial(engine);
    shortWallMat.roughness = 1.0;
    shortWallMat.emissiveColor = new Color(4, 0, 0, 1);
    addBox(engine, root, "shortRed", [0, 0.45, -0.65], [1.4, 0.9, 0.25], shortWallMat);
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    stepFrames(engine, 3);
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
    cam.depthTextureMode = DepthTextureMode.PrePass;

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

    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    scene.ambientOcclusion.enabled = true;
    const ssrPass = getSSRPass(cam);
    const instanceUploadSpy = vi.spyOn(engine._batcherManager.instanceBuffer, "upload");

    const readDepth = (): Float32Array => {
      stepFrames(engine, 3);
      const depthTex = ssrPass._resources.hiZRT[1 - ssrPass._history.hiZPingPongIndex]!.getColorTexture(0) as Texture2D;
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
    const hiZW = ssrPass._resources.hiZRT[0]!.width;
    const cx = Math.floor(hiZW * 0.5);
    const cy = Math.floor(ssrPass._resources.hiZRT[0]!.height * 0.5);
    const centerIdx = cy * hiZW + cx;

    nearMR.entity.isActive = false;
    expect(readDepth()[centerIdx]).toBeCloseTo(4.9, 1);
    alphaEnt.isActive = false;
    expect(readDepth()[centerIdx]).toBeCloseTo(5.9, 1);
    unlitEnt.isActive = false;
    const dFar = readDepth();
    expect(dFar[centerIdx]).toBeCloseTo(6.9, 1);
    expect(dFar[cy * hiZW + Math.floor(hiZW * 0.25)]).toBeCloseTo(7.95, 1);

    // Large-scene far depth (farClip=10000, z=-6000) is not treated as sky
    root.clearChildren();
    cam.farClipPlane = 10000;
    camEnt.transform.setPosition(0, 80, 0);
    camEnt.transform.lookAt(new Vector3(0, 0, -6000));
    const farFloorMat = new PBRMaterial(engine);
    farFloorMat.roughness = 0.02;
    addPlane(engine, root, "farFloor", [0, 0, -3000], 4000, 8000, farFloorMat);
    stepFrames(engine, 3);
    const farDepths = readSSRDepthBuffer(
      ssrPass._resources.hiZRT[1 - ssrPass._history.hiZPingPongIndex]!.getColorTexture(0) as Texture2D,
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

    // Semi-transparent water over glossy floor preserves underlying reflection while opaque matte overlay cuts it off
    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    stepFrames(engine, 3);

    expect(sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85).maxG).toBeGreaterThan(60);
    expect(sampleRegionRGB(tex, 0.6, 0.65, 0.8, 0.85).maxG).toBeLessThan(20);

    opaqueCoverGlass.destroy();
    const waterMat = new PBRMaterial(engine);
    waterMat.isTransparent = true;
    waterMat.baseColor = new Color(0.02, 0.05, 0.08, 0.25);
    waterMat.roughness = 0.58;
    const water = addPlane(engine, root, "water", [1.8, 0.3, 0.0], 3.2, 6.0, waterMat);
    stepFrames(engine, 3);
    expect(sampleRegionRGB(tex, 0.62, 0.72, 0.8, 0.92).maxG).toBeGreaterThan(40);

    water.destroy();
    const matteMat = new PBRMaterial(engine);
    matteMat.baseColor = new Color(0.02, 0.05, 0.08, 1.0);
    matteMat.roughness = 0.95;
    addPlane(engine, root, "matteCover", [1.8, 0.05, 0.0], 3.2, 6.0, matteMat);
    stepFrames(engine, 3);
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
    stepFrames(engine, 3);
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
    stepFrames(engine, 3);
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
    dCam.enableScreenSpaceReflection = true;
    addPlane(engine, root, "rear", [0, 0, 0], 8, 8, floorMat).transform.setRotation(90, 0, 0);
    const zeroAlphaMat = new PBRMaterial(engine);
    zeroAlphaMat.alphaCutoff = 0.5;
    zeroAlphaMat.baseTexture = createSolidRGBA8Tex(engine, 255, 0, 0, 0);
    const zEnt = addPlane(engine, root, "zeroAlpha", [0, 0, 2], 4, 4, zeroAlphaMat);
    zEnt.transform.setRotation(90, 0, 0);
    stepFrames(engine, 3);
    const dPass = getSSRPass(dCam);
    const readCenterDepth = (): number => {
      const t = dPass._resources.hiZRT[1 - dPass._history.hiZPingPongIndex]!.getColorTexture(0) as Texture2D;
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
    stepFrames(engine, 3);
    expect(readCenterDepth()).toBeCloseTo(6.0, 1);

    zeroAlphaMat.transmission = 0;
    stepFrames(engine, 3);
    expect(readCenterDepth()).toBeCloseTo(4.0, 1);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("runs full-res pooled BilateralUpsample on High and supports direct camera_SSRTexture sampling under CAMERA_ENABLE_SSR", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120, true);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 1.35, 3.6);
    camEnt.transform.lookAt(new Vector3(0, 0.35, -1.2));
    const cam = camEnt.addComponent(Camera);
    cam.nearClipPlane = 0.2;
    cam.farClipPlane = 50;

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
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    stepFrames(engine, 3);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(80);

    // High tier executes full-res BilateralUpsample into pooled RT and frees it in onFrameEnd
    const ssrPass = getSSRPass(cam);
    const bilateralPassIndex = getSSRPassIndex(ssrPass, "BilateralUpsample");
    const pool = engine._renderTargetPool;
    const allocSpy = vi.spyOn(pool, "allocateRenderTarget");
    const freeSpy = vi.spyOn(pool, "freeRenderTarget");
    const blitSpy = vi.spyOn(Blitter, "blitTexture");

    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 3);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(80);

    const upsampleBlits = blitSpy.mock.calls.filter(
      (call) => call[5] === ssrPass._material && call[6] === bilateralPassIndex
    );
    expect(upsampleBlits.length).toBeGreaterThanOrEqual(2);
    const upsampleTarget = upsampleBlits[upsampleBlits.length - 1][2] as RenderTarget;
    expect(upsampleTarget.width).toBe(160);
    expect(upsampleTarget.height).toBe(120);
    expect(upsampleTarget.getColorTexture(0)!.isSRGBColorSpace).toBe(true);
    expect(allocSpy).toHaveBeenCalled();
    expect(freeSpy).toHaveBeenCalledWith(upsampleTarget);
    expect(ssrPass._traceExecutor._upsampleRT).toBeNull();
    assertUnboundAtFrameEnd(cam);

    // Roughness >= maxRoughness produces zero reflection and preserves fallback env blue
    floorMat.shaderData.setFloat("material_Roughness", 0.9);
    stepFrames(engine, 3);
    const roughFloor = sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95);
    expect(roughFloor.maxR).toBeLessThan(5);
    expect(roughFloor.avgB).toBeGreaterThan(40);
    expect(drainGlErrors(gl)).toEqual([]);

    floorMat.destroy(true);
    rt.destroy(true);
    tex.destroy(true);
  });

  it("handles Depth24-only and RG8/OCT8 packed fallbacks, HDR NaN sanitization, and farClip>65K sentinel", async () => {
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
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    cam.enableHDR = true;
    ssr.edgeFade = 0.45;

    // 1. Packed RG8/OCT8 + Depth24 fallback without RGBA16F
    const depthMock = mockDepthOnly(engine);
    const packedMock = mockPackedFormats(engine);
    const ssrPass = getSSRPass(cam);
    const packedDepthMacro = ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8");
    const packedNormalMacro = ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8");
    const hiZTracePassIndex = getSSRPassIndex(ssrPass, "HiZTrace");
    const copyPassIndex = getSSRPassIndex(ssrPass, "CopyTexture");
    let packedMacroDuringTrace: boolean | null = null;
    let packedMacroDuringCopy: boolean | null = null;
    const origBlit = Blitter.blitTexture.bind(Blitter);
    const blitSpy = vi.spyOn(Blitter, "blitTexture").mockImplementation((...args: any[]) => {
      if (args[5] === ssrPass._material) {
        const isPacked = ssrPass._material.shaderData._macroCollection.isEnable(packedDepthMacro);
        if (args[6] === hiZTracePassIndex) packedMacroDuringTrace = isPacked;
        if (args[6] === copyPassIndex) packedMacroDuringCopy = isPacked;
      }
      return origBlit(...args);
    });
    stepFrames(engine, 3);
    blitSpy.mockRestore();
    expect(ssrPass._caps.usesPackedDepthRG8).toBe(true);
    expect(ssrPass._caps.normalRoughnessFormat).toBe(TextureFormat.R8G8B8A8_UNorm);
    expect(cam.shaderData._macroCollection.isEnable(packedNormalMacro)).toBe(true);
    expect(ssrPass._caps.ssrColorFormat).toBe(TextureFormat.R8G8B8A8_UNorm);
    expect(packedMacroDuringTrace).toBe(true);
    expect(packedMacroDuringCopy).toBe(false);
    expect(ssrPass._material.shaderData._macroCollection.isEnable(packedDepthMacro)).toBe(false);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxR).toBeGreaterThan(60);
    packedMock.mockRestore();
    depthMock.mockRestore();

    // 2. HDR NaN / Inf / negative sanitization in ColorPyramidPrefilter under High
    ssr.quality = ScreenSpaceReflectionQuality.High;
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
    stepFrames(engine, 3);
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

    // 3. farClip=100000 sky background does not falsely match scene reflection
    nanWall.destroy();
    nanMat.destroy();
    nanShader.destroy(true);
    cam.enableHDR = false;
    scene.background.solidColor.set(0, 0, 1, 1);
    cam.invalidateRenderHistory();
    stepFrames(engine, 4);
    expect(sampleRegionRGB(tex, 0.35, 0.68, 0.65, 0.95).maxB).toBeLessThan(15);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("eliminates first-two-frame PBR double compilation via CAMERA_ENABLE_SSR + 1x1 transparentBlack fallback and keeps SSR pass variants minimal", async () => {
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
    const compileSpies = new Map<string, ReturnType<typeof vi.spyOn>>();
    for (const p of passes) {
      compileSpies.set(p.name, vi.spyOn(p, "_compileShaderProgram"));
    }

    // Enabling SSR compiles PBR Forward ONCE on WarmupColor (with 1x1 transparentBlack fallback);
    // FirstTrace, ActiveSteady, quality switches, and intensity/maxRoughness=0 trigger 0 additional PBR compilations.
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    engine.update();
    expect(pass._state).toBe(SSRState.WarmupColor);
    expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(engine._basicResources.transparentBlackTexture2D);
    expect(sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85).maxG).toBeLessThan(5);
    const warmupCompiles = pbrCompileSpy.mock.calls.length;
    expect(warmupCompiles).toBeLessThanOrEqual(1);

    pbrCompileSpy.mockClear();
    for (const q of [
      ScreenSpaceReflectionQuality.Medium,
      ScreenSpaceReflectionQuality.Low,
      ScreenSpaceReflectionQuality.High,
      ScreenSpaceReflectionQuality.VeryHigh
    ]) {
      ssr.quality = q;
      stepFrames(engine, 3);
      const matMacros = pass._material.shaderData._macroCollection;
      expect(matMacros.isEnable(ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8"))).toBe(false);
      assertUnboundAtFrameEnd(cam);
    }

    // Zeroing intensity or maxRoughness skips SSR and binds fallback without recompiling PBR
    ssr.intensity = 0;
    engine.update();
    expect(pass._state).toBe(SSRState.Disabled);
    expect(cam.shaderData.getTexture("camera_SSRTexture")).toBe(engine._basicResources.transparentBlackTexture2D);
    ssr.intensity = 1.0;
    ssr.maxRoughness = 0;
    engine.update();
    expect(pass._state).toBe(SSRState.Disabled);
    ssr.maxRoughness = 0.5;
    stepFrames(engine, 3);
    expect(pbrCompileSpy).not.toHaveBeenCalled();

    // Minimal variants per SSR helper pass
    expect(compileSpies.get("CopyTexture")!.mock.calls.length).toBeLessThanOrEqual(1);
    expect(compileSpies.get("BuildHiZMipN")!.mock.calls.length).toBeLessThanOrEqual(2);
    expect(compileSpies.get("ColorPyramidPrefilter")!.mock.calls.length).toBeLessThanOrEqual(2);
    expect(compileSpies.get("ColorPyramidDownsample")!.mock.calls.length).toBeLessThanOrEqual(2);
    expect(compileSpies.get("BilateralUpsample")!.mock.calls.length).toBeLessThanOrEqual(2);

    // Re-visiting an already-compiled preset hits cached programs (0 new compilations)
    for (const spy of compileSpies.values()) spy.mockClear();
    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 3);
    for (const spy of compileSpies.values()) {
      expect(spy.mock.calls.length).toBe(0);
    }
    expect(sampleRegionRGB(tex, 0.25, 0.65, 0.42, 0.85).maxG).toBeGreaterThan(60);
    expect(drainGlErrors(gl)).toEqual([]);

    rt.destroy(true);
    tex.destroy(true);
  });

  it("builds conservative min-depth Hi-Z pyramids across odd, rectangular, and narrow fractional viewports", async () => {
    const { engine, scene, gl } = await createTestEngine(64, 64);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    const camera = camEnt.addComponent(Camera);
    camera.farClipPlane = 100;
    camera.isOrthographic = true;
    camera.orthographicSize = 1;
    camera.depthTextureMode = DepthTextureMode.PrePass;

    const mat = new PBRMaterial(engine);
    mat.roughness = 0.05;
    addBox(engine, root, "receiver", [0, 0, -3], [4, 4, 1], mat);

    const ssr = scene.screenSpaceReflection;
    camera.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.VeryHigh;

    // 1. Rectangular & short-edge mip completeness
    for (const [width, height, lastMip] of [
      [3, 5, 1],
      [1, 4, 0],
      [2, 100, 1],
      [16, 64, 4],
      [17, 9, 3]
    ]) {
      const { rt, tex } = createReadbackRT(engine, width, height);
      camera.renderTarget = rt;
      stepFrames(engine, 3);
      const pass = getSSRPass(camera);
      expect(isSSRActiveForCamera(camera)).toBe(true);
      expect(pass._frame.maxHiZMip).toBe(lastMip);
      const depth = pass._resources.hiZRT[1 - pass._history.hiZPingPongIndex]!.getColorTexture(0) as Texture2D;
      for (let mip = 0; mip <= lastMip; mip++) {
        for (const v of readSSRDepthBuffer(depth, pass._caps.usesPackedDepthRG8, camera.farClipPlane, mip)) {
          expect(v).toBeCloseTo(2.5, 1);
        }
      }
      camera.renderTarget = null;
      rt.destroy(true);
      tex.destroy(true);
    }

    // 1b. Guard pyramid downsample sub-viewport against IEEE-754 truncation to zero (196x256 High -> mip1W=49, dstW=1)
    {
      const { rt, tex } = createReadbackRT(engine, 196, 256);
      camera.renderTarget = rt;
      ssr.quality = ScreenSpaceReflectionQuality.High;
      const viewportSpy = vi.spyOn(engine._hardwareRenderer, "viewport");
      stepFrames(engine, 3);
      expect(viewportSpy).toHaveBeenCalled();
      for (const [, , w, h] of viewportSpy.mock.calls) {
        expect(Math.trunc(w)).toBeGreaterThanOrEqual(1);
        expect(Math.trunc(h)).toBeGreaterThanOrEqual(1);
      }
      viewportSpy.mockRestore();
      camera.renderTarget = null;
      ssr.quality = ScreenSpaceReflectionQuality.VeryHigh;
      rt.destroy(true);
      tex.destroy(true);
    }

    // 2. Conservative odd-sized BuildHiZMipN reduction ([40,40,2,40,40] -> [2,2])
    stepFrames(engine, 2);
    const ssrPass = getSSRPass(camera);
    const material = ssrPass._material;
    const hiZMipNPassIndex = getSSRPassIndex(ssrPass, "BuildHiZMipN");
    const packed = ssrPass._caps.usesPackedDepthRG8;
    const format = ssrPass._caps.depthColorFormat;

    const runMipN = (srcValues: number[], dstW: number): Float32Array => {
      const srcTex = new Texture2D(engine, srcValues.length, 1, format, false, false);
      srcTex.filterMode = TextureFilterMode.Point;
      srcTex.wrapModeU = TextureWrapMode.Clamp;
      srcTex.wrapModeV = TextureWrapMode.Clamp;
      if (packed) {
        const ch = format === TextureFormat.R8G8_UNorm ? 2 : 4;
        const bytes = new Uint8Array(srcValues.length * ch);
        for (let i = 0; i < srcValues.length; i++) {
          const enc = Math.round(Math.sqrt(Math.max(0, Math.min(1, srcValues[i] / 100))) * 65535);
          bytes[i * ch] = (enc >> 8) & 0xff;
          bytes[i * ch + 1] = enc & 0xff;
          if (ch === 4) bytes[i * 4 + 3] = 255;
        }
        srcTex.setPixelBuffer(bytes);
      } else {
        srcTex.setPixelBuffer(new Uint16Array(srcValues.map(encodeHalfFloat)));
      }
      const dstTex = new Texture2D(engine, dstW, 1, format, false, false);
      dstTex.filterMode = TextureFilterMode.Point;
      const dstRT = new RenderTarget(engine, dstW, 1, dstTex, null, 1);
      material.shaderData.setVector4(
        "material_SSRSourceTexelSize",
        new Vector4(1 / srcValues.length, 1, srcValues.length, 1)
      );
      material.shaderData.setVector4("material_SSRDestTexelSize", new Vector4(1 / dstW, 1, dstW, 1));
      if (packed) material.shaderData.enableMacro("SSR_PACKED_DEPTH_RG8");
      engine._renderContext.camera = camera;
      Blitter.blitTexture(engine, srcTex, dstRT, 0, new Vector4(0, 0, 1, 1), material, hiZMipNPassIndex, undefined, 0);
      engine._renderContext.camera = null!;
      if (packed) material.shaderData.disableMacro("SSR_PACKED_DEPTH_RG8");
      const out = readSSRDepthBuffer(dstTex, packed, 100);
      dstRT.destroy(true);
      dstTex.destroy(true);
      srcTex.destroy(true);
      return out;
    };

    const out5to2 = runMipN([40, 40, 2, 40, 40], 2);
    expect(out5to2[0]).toBeCloseTo(2.0, 0);
    expect(out5to2[1]).toBeCloseTo(2.0, 0);
    for (const v of runMipN([40, 40, 2, 40, 2, 40, 40], 3)) {
      expect(v).toBeCloseTo(2.0, 0);
    }

    // 3. Narrow fractional 7.75px Low-quality footprint still captures edge occluder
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
    nCam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.Low;
    const redOcc = new PBRMaterial(engine);
    redOcc.emissiveColor = new Color(1, 0, 0, 1);
    addBox(engine, root, "topBar", [0, 1.95, 2], [20, 0.35, 0.2], redOcc);
    stepFrames(engine, 2);
    const nPass = getSSRPass(nCam);
    const nHiZ = nPass._resources.hiZRT[1 - nPass._history.hiZPingPongIndex]!.getColorTexture(0) as Texture2D;
    const nBuf = readSSRDepthBuffer(nHiZ, nPass._caps.usesPackedDepthRG8, nCam.farClipPlane);
    expect(Math.min(...Array.from(nBuf))).toBeLessThan(10);
    expect(drainGlErrors(gl)).toEqual([]);

    narrowRT.destroy(true);
    narrowTex.destroy(true);
  });

  it("builds hardware or software color pyramids, caps non-VeryHigh presets at 960px, and isolates split-screen viewports", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 120);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 0, 5);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    const cam = camEnt.addComponent(Camera);

    const quadMat = new PBRMaterial(engine);
    quadMat.roughness = 0.05;
    quadMat.baseColor = new Color(0, 0, 1, 1);
    quadMat.emissiveColor = new Color(0.2, 0.5, 0.9, 1);
    const quadEnt = addPlane(engine, root, "quad", [0, 0, 0], 12, 12, quadMat);
    quadEnt.transform.setRotation(90, 0, 0);

    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    engine.update();

    const ssrPass = getSSRPass(cam);
    const pyrTex = ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    const genSpy = vi.spyOn(pyrTex, "generateMipmaps");
    const mipSupport = vi.spyOn(engine._hardwareRenderer, "supportsGenerateMipmaps");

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

    stepFrames(engine, 2);
    expect(genSpy).toHaveBeenCalledTimes(2);
    assertMipBlue(pyrTex);

    // Software fallback on VeryHigh and when hardware lacks generateMipmaps
    ssr.quality = ScreenSpaceReflectionQuality.VeryHigh;
    stepFrames(engine, 2);
    assertMipBlue(ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D);

    ssr.quality = ScreenSpaceReflectionQuality.Medium;
    stepFrames(engine, 1);
    const medPyrTex = ssrPass._resources.prevColorPyramidRT!.getColorTexture(0) as Texture2D;
    const fallbackSpy = vi.spyOn(medPyrTex, "generateMipmaps");
    mipSupport.mockReturnValue(false);
    stepFrames(engine, 2);
    expect(fallbackSpy).not.toHaveBeenCalled();
    assertMipBlue(medPyrTex);
    mipSupport.mockRestore();

    // Non-VeryHigh long edge capped at 960px when half-res exceeds 960px (2048x1024 -> 1024 > 960), while VeryHigh stays uncapped
    const { rt: rtLarge, tex: texLarge } = createReadbackRT(engine, 2048, 1024);
    cam.renderTarget = rtLarge;
    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 2);
    expect(ssrPass._resources.hiZRT[0]!.width).toBe(960);
    expect(ssrPass._resources.prevColorPyramidRT?.width).toBe(960);
    ssr.quality = ScreenSpaceReflectionQuality.VeryHigh;
    engine.update();
    expect(ssrPass._resources.hiZRT[0]!.width).toBe(2048);
    expect(ssrPass._resources.prevColorPyramidRT?.width).toBe(2048);
    rtLarge.destroy(true);
    texLarge.destroy(true);

    // Odd-width 101x64 split-screen isolation + external mipmap=true RT mip0 prefilter check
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
    expect(drainGlErrors(gl)).toEqual([]);

    readRT.destroy(true);
    readTex.destroy(true);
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

    // 1. F04: Enabling SSR must not crush Sheen specular when no specular env map is bound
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

    // 2. F09 + F08: Steady-state High SSR performs 0 `_batchSharedFields.splice` allocations,
    //    and zero-width viewport opt-out releases persistent SSR RTs immediately.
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
    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 4);
    const ssrPass = getSSRPass(cam);
    expect(ssrPass._state).toBe(SSRState.ActiveSteady);

    const blitterFields = (Blitter as any)._rendererShaderData._batchSharedFields as number[];
    const spliceSpy = vi.spyOn(blitterFields, "splice");
    engine.update();
    expect(spliceSpy).not.toHaveBeenCalled();
    spliceSpy.mockRestore();

    const traceOutRT = ssrPass._resources.traceOutRT as RenderTarget;
    expect(traceOutRT.destroyed).toBe(false);
    cam.viewport = new Vector4(0, 0, 0, 1);
    cam.enableScreenSpaceReflection = false;
    expect(traceOutRT.destroyed).toBe(true);
    expect(ssrPass._state).toBe(SSRState.Disabled);
    expect(getSSRRetainedBytes(ssrPass)).toBe(0);

    // 3. F06: Direct external RGBA16F renderTarget with enableHDR=false preserves HDR reflection (> 1)
    if (engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      const hdrTex = new Texture2D(engine, 160, 160, TextureFormat.R16G16B16A16_SFloat, false, false);
      const hdrRT = new RenderTarget(engine, 160, 160, hdrTex, TextureFormat.Depth24, 1);
      cam.viewport = new Vector4(0, 0, 1, 1);
      cam.renderTarget = hdrRT;
      cam.enableHDR = false;
      cam.enableScreenSpaceReflection = true;
      ssr.quality = ScreenSpaceReflectionQuality.Medium;
      stepFrames(engine, 3);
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

  it("prevents roughness-boundary reflection bleed in High bilateral upsample without double-attenuating uniform fade", async () => {
    const { engine, scene, gl } = await createTestEngine(160, 160);
    createdEngines.push(engine);

    const root = scene.createRootEntity("root");
    const camEnt = root.createChild("cam");
    const cam = camEnt.addComponent(Camera);
    cam.entity.transform.setPosition(0, 1.4, 3.0);
    cam.entity.transform.lookAt(new Vector3(0, 0.2, -1.0));
    cam.farClipPlane = 50;
    const { rt, tex } = createReadbackRT(engine, 160, 160);
    cam.renderTarget = rt;

    const smoothMat = new PBRMaterial(engine);
    smoothMat.baseColor = new Color(1, 1, 1, 1);
    smoothMat.metallic = 1.0;
    smoothMat.roughness = 0.03;

    const roughEdgeMat = new PBRMaterial(engine);
    roughEdgeMat.baseColor = new Color(1, 1, 1, 1);
    roughEdgeMat.metallic = 1.0;
    roughEdgeMat.roughness = 0.499;

    // Coplanar same-normal metal floors meeting at x = 0.03
    addPlane(engine, root, "leftSmooth", [-2.47, 0, -0.8], 5.0, 10.0, smoothMat);
    addPlane(engine, root, "rightRoughEdge", [2.53, 0, -0.8], 5.0, 10.0, roughEdgeMat);

    const wallMat = new PBRMaterial(engine);
    wallMat.roughness = 1.0;
    wallMat.emissiveColor = new Color(4.0, 0, 0, 1);
    addBox(engine, root, "redWall", [0, 1.6, -1.8], [8.0, 2.0, 0.4], wallMat);

    const ssr = scene.screenSpaceReflection;
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.High;
    ssr.maxRoughness = 0.5;
    stepFrames(engine, 4);

    // Left smooth side reflects brightly while right near-threshold (0.499) surface stays clean right from pixel 82 across the seam
    expect(sampleRegionRGB(tex, 0.2, 0.65, 0.45, 0.9).maxR).toBeGreaterThan(150);
    expect(sampleRegionRGB(tex, 0.5125, 0.65, 0.85, 0.9).maxR).toBeLessThanOrEqual(3);

    // Uniform surface inside the roughness fade zone [0.425, 0.5] still retains visible reflection
    roughEdgeMat.roughness = 0.44;
    stepFrames(engine, 4);
    expect(sampleRegionRGB(tex, 0.55, 0.65, 0.85, 0.9).maxR).toBeGreaterThan(30);

    expect(drainGlErrors(gl)).toEqual([]);
    rt.destroy(true);
    tex.destroy(true);
  });

  it("uses SRGB8_ALPHA8 for LDR SSR buffers, preserves dark-tone detail, and converges temporal updates without quantization stall", async () => {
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
    cam.enableScreenSpaceReflection = true;
    ssr.quality = ScreenSpaceReflectionQuality.High;
    stepFrames(engine, 5);

    const ssrPass = getSSRPass(cam);
    expect(ssrPass._resources.traceOutRT!.getColorTexture(0)!.isSRGBColorSpace).toBe(true);
    expect(ssrPass._resources.traceOutRT!.getColorTexture(1)!.isSRGBColorSpace).toBe(false);
    expect(ssrPass._resources.ssrPingPongRT[0]!.getColorTexture(0)!.isSRGBColorSpace).toBe(true);

    // 1. Dark-tone black-crush guard: linear 0.0016 stays visible (>= 4/255) through High trace, temporal, and upsample
    expect(sampleRegionRGB(tex, 0.3, 0.65, 0.7, 0.92).maxR).toBeGreaterThanOrEqual(4);

    // 2. Temporal quantization-stall guard: 16x16 checkerboard keeps 3x3 stddev > 0 so prevColor runs `mix(curr, prev, 0.85)`
    const checkerSize = 16;
    const checkerTex = new Texture2D(engine, checkerSize, checkerSize, TextureFormat.R8G8B8A8_UNorm, false, false);
    checkerTex.filterMode = TextureFilterMode.Point;
    const checkerPixels = new Uint8Array(checkerSize * checkerSize * 4);
    for (let y = 0; y < checkerSize; y++) {
      for (let x = 0; x < checkerSize; x++) {
        const idx = (y * checkerSize + x) * 4;
        checkerPixels[idx] = (x + y) % 2 === 0 ? 255 : 0;
        checkerPixels[idx + 3] = 255;
      }
    }
    checkerTex.setPixelBuffer(checkerPixels);
    wallMat.emissiveTexture = checkerTex;
    wallMat.emissiveColor = new Color(0.008, 0, 0, 1);
    stepFrames(engine, 12);
    const darkStartR = sampleRegionRGB(tex, 0.3, 0.68, 0.7, 0.9).maxR;
    expect(darkStartR).toBeGreaterThan(12);

    // Linear delta +0.010 (* 0.15 = 0.0015 < 0.5/255) stalls on linear RGBA8, but blends gradually and converges on SRGB8_ALPHA8.
    wallMat.emissiveColor = new Color(0.018, 0, 0, 1);
    // Frame +1 captures new wall into color pyramid; Frame +2 executes first temporal blend against history.
    stepFrames(engine, 2);
    const afterFirstBlendR = sampleRegionRGB(tex, 0.3, 0.68, 0.7, 0.9).maxR;
    stepFrames(engine, 25);
    const darkEndR = sampleRegionRGB(tex, 0.3, 0.68, 0.7, 0.9).maxR;
    expect(afterFirstBlendR).toBeLessThan(darkEndR - 3);
    expect(darkEndR).toBeGreaterThan(darkStartR + 8);

    // 3. Switching to HDR rebuilds SSR color targets back to linear RGBA16F
    if (engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)) {
      cam.enableHDR = true;
      stepFrames(engine, 2);
      const hdrTraceColor = ssrPass._resources.traceOutRT!.getColorTexture(0)!;
      expect(hdrTraceColor.format).toBe(TextureFormat.R16G16B16A16_SFloat);
      expect(hdrTraceColor.isSRGBColorSpace).toBe(false);
      expect(ssrPass._resources.ssrPingPongRT[0]!.getColorTexture(0)!.isSRGBColorSpace).toBe(false);
    }

    expect(drainGlErrors(gl)).toEqual([]);
    checkerTex.destroy(true);
    rt.destroy(true);
    tex.destroy(true);
  });
});
