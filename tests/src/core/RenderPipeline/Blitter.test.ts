import {
  AntiAliasing,
  Blitter,
  Camera,
  CameraClearFlags,
  Color,
  ColorWriteMask,
  Engine,
  IHardwareRenderer,
  Material,
  MeshRenderer,
  MSAASamples,
  Platform,
  PostProcess,
  PostProcessPass,
  PrimitiveMesh,
  RenderBufferLoadAction,
  RenderBufferStoreAction,
  RenderTarget,
  Shader,
  SystemInfo,
  Texture2D,
  Texture2DArray,
  TextureFilterMode,
  TextureFormat,
  TonemappingEffect,
  UnlitMaterial,
  Vector4,
  WebGLEngine,
  WebGLGraphicDevice
} from "@galacean/engine";
import { NullGraphicDevice } from "@galacean/engine-rhi-null";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

const fullViewport = new Vector4(0, 0, 1, 1);
const halfViewport = new Vector4(0, 0, 0.5, 1);
const red = [255, 0, 0, 255];
const green = [0, 255, 0, 255];

function createEngine(): Promise<WebGLEngine> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  return WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
}

function createColorTexture(engine: Engine, width = 16, height = width): Texture2D {
  return new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
}

function fillRed(texture: Texture2D): void {
  const pixels = new Uint8Array(texture.width * texture.height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = pixels[i + 3] = 255;
  }
  texture.setPixelBuffer(pixels);
}

function readPixel(texture: Texture2D, x: number, y: number): number[] {
  const pixel = new Uint8Array(4);
  texture.getPixelBuffer(x, y, 1, 1, pixel);
  return [...pixel];
}

function createCamera(engine: Engine): Camera {
  const entity = engine.sceneManager.scenes[0].createRootEntity("camera");
  entity.transform.setPosition(0, 0, 2);
  const camera = entity.addComponent(Camera);
  camera.isOrthographic = true;
  camera.orthographicSize = 1;
  camera.nearClipPlane = 0.1;
  camera.farClipPlane = 4;
  return camera;
}

function addPlane(camera: Camera, name: string, material: Material, z: number): void {
  const entity = camera.scene!.createRootEntity(name);
  entity.transform.setRotation(90, 0, 0);
  entity.transform.setPosition(0, 0, z);
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = PrimitiveMesh.createPlane(camera.engine, 4, 4);
  renderer.setMaterial(material);
}

function renderWithBlit(engine: WebGLEngine, blit: () => void): void {
  class TestBlitPass extends PostProcessPass {
    override onRender(): void {
      blit();
    }
  }

  const pass = new TestBlitPass(engine);
  engine.addPostProcessPass(pass);
  const camera = createCamera(engine);
  camera.enablePostProcess = true;
  camera.render();
  pass.destroy();
}

function framebuffers(target: RenderTarget) {
  return target._platformRenderTarget as typeof target._platformRenderTarget & {
    _frameBuffer: WebGLFramebuffer;
    _MSAAFrameBuffer: WebGLFramebuffer | null;
    _oriDrawBuffers: GLenum[];
  };
}

describe("Blitter and WebGL render target load/store", () => {
  let engine: WebGLEngine;
  let rhi: WebGLGraphicDevice;
  let gl: WebGL2RenderingContext;

  beforeEach(async () => {
    engine = await createEngine();
    rhi = engine._hardwareRenderer as WebGLGraphicDevice;
    gl = rhi.gl;
    rhi._supportsInvalidateFramebuffer = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it("compares scissor against the bound framebuffer dimensions", () => {
    const small = new RenderTarget(engine, 32, 32, createColorTexture(engine, 32), null);
    const large = new RenderTarget(engine, 128, 128, createColorTexture(engine, 128), null);
    const scissor = vi.spyOn(gl, "scissor");
    const quarter = new Vector4(0, 0, 0.5, 0.5);

    rhi.activeRenderTarget(small, fullViewport, true);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(scissor).not.toHaveBeenCalled();

    rhi.activeRenderTarget(large, quarter, true);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
    expect(scissor).toHaveBeenLastCalledWith(0, 0, 64, 64);

    rhi.activeRenderTarget(null, fullViewport, false);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    rhi.activeRenderTarget(large, quarter, true);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
    rhi.activeRenderTarget(large, fullViewport, true);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);

    rhi.activeRenderTarget(null, fullViewport, false);
    engine.canvas.setResolution(96, 48);
    rhi.scissor(0, 0, 96, 48);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);

    rhi._mainFrameWidth = 120;
    rhi._mainFrameHeight = 72;
    rhi.activeRenderTarget(null, fullViewport, false);
    rhi._mainFrameWidth = 128;
    rhi._mainFrameHeight = 80;
    rhi.scissor(0, 0, 128, 80);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("uses typed clears for integer and mixed MRT on Metal, invalidates on non-Metal and preserves partial viewports", () => {
    const color = createColorTexture(engine);
    const target = new RenderTarget(engine, 16, 16, color, null);
    const integerColor = new Texture2D(engine, 16, 16, TextureFormat.R32G32B32A32_UInt, false, false);
    const integerTarget = new RenderTarget(engine, 16, 16, integerColor, null);
    const mixedTarget = new RenderTarget(engine, 16, 16, [color, integerColor], null);
    const { targetBlendState } = engine._lastRenderState.blendState;
    const clear = vi.spyOn(gl, "clear");
    const clearBufferfv = vi.spyOn(gl, "clearBufferfv");
    const clearBufferuiv = vi.spyOn(gl, "clearBufferuiv");
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
    const loadAction = RenderBufferLoadAction.DontCare;

    rhi._preferClearForLoadDontCare = true;
    fillRed(color);
    targetBlendState.colorWriteMask = ColorWriteMask.Green;
    gl.colorMask(false, true, false, false);
    rhi.activeRenderTarget(target, fullViewport, true, 0, undefined, loadAction);
    expect(clear).toHaveBeenCalledExactlyOnceWith(gl.COLOR_BUFFER_BIT);
    expect(invalidate).not.toHaveBeenCalled();
    expect(targetBlendState.colorWriteMask).toBe(ColorWriteMask.All);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([true, true, true, true]);
    expect(readPixel(color, 8, 8)).toEqual([0, 0, 0, 0]);

    clear.mockClear();
    integerColor.setPixelBuffer(new Uint32Array(integerColor.width * integerColor.height * 4).fill(1));
    targetBlendState.colorWriteMask = ColorWriteMask.Green;
    gl.colorMask(false, true, false, false);
    rhi.activeRenderTarget(integerTarget, fullViewport, true, 0, undefined, loadAction);
    expect(clear).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(clearBufferuiv).toHaveBeenCalledExactlyOnceWith(gl.COLOR, 0, expect.any(Uint32Array));
    expect(clearBufferfv).not.toHaveBeenCalled();
    expect(targetBlendState.colorWriteMask).toBe(ColorWriteMask.All);
    const integerPixel = new Uint32Array(4);
    gl.readPixels(8, 8, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, integerPixel);
    expect([...integerPixel]).toEqual([0, 0, 0, 0]);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    clearBufferuiv.mockClear();
    rhi.activeRenderTarget(mixedTarget, fullViewport, true, 0, undefined, loadAction);
    expect(clearBufferfv).toHaveBeenCalledExactlyOnceWith(gl.COLOR, 0, expect.any(Float32Array));
    expect(clearBufferuiv).toHaveBeenCalledExactlyOnceWith(gl.COLOR, 1, expect.any(Uint32Array));
    expect(clear).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);

    clearBufferfv.mockClear();
    clearBufferuiv.mockClear();
    rhi._preferClearForLoadDontCare = false;
    for (const renderTarget of [target, integerTarget]) {
      rhi.activeRenderTarget(renderTarget, fullViewport, true, 0, undefined, loadAction);
      expect(invalidate).toHaveBeenCalledExactlyOnceWith(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
      invalidate.mockClear();
    }

    for (const preferClear of [false, true]) {
      rhi._preferClearForLoadDontCare = preferClear;
      rhi.activeRenderTarget(target, halfViewport, true, 0, undefined, loadAction);
      rhi.activeRenderTarget(mixedTarget, halfViewport, true, 0, undefined, loadAction);
    }
    expect(invalidate).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(clearBufferfv).not.toHaveBeenCalled();
    expect(clearBufferuiv).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([
    { renderer: "ANGLE Metal Renderer: Apple M2", preferClear: true, supportsInvalidate: true },
    { renderer: "Mesa Intel UHD Graphics", preferClear: false, supportsInvalidate: false }
  ])("handles full-viewport DontCare loads for $renderer", ({ renderer, preferClear, supportsInvalidate }) => {
    const color = createColorTexture(engine);
    const target = new RenderTarget(engine, color.width, color.height, color, null);
    const rendererParameter = gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER;
    const getParameter = gl.getParameter.bind(gl);
    vi.spyOn(gl, "getParameter").mockImplementation((parameter) =>
      parameter === rendererParameter ? renderer : getParameter(parameter)
    );

    const platform = SystemInfo.platform;
    SystemInfo.platform = Platform.Unknown;
    try {
      rhi.resetState();
      expect(rhi._preferClearForLoadDontCare).toBe(preferClear);
      expect(rhi._supportsInvalidateFramebuffer).toBe(supportsInvalidate);

      const clear = vi.spyOn(gl, "clear");
      const clearBufferfv = vi.spyOn(gl, "clearBufferfv");
      const clearBufferuiv = vi.spyOn(gl, "clearBufferuiv");
      const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
      rhi.activeRenderTarget(target, fullViewport, true, 0, undefined, RenderBufferLoadAction.DontCare);
      expect(clear.mock.calls).toEqual(preferClear ? [[gl.COLOR_BUFFER_BIT]] : []);
      expect(clearBufferfv).not.toHaveBeenCalled();
      expect(clearBufferuiv).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    } finally {
      SystemInfo.platform = platform;
      target.destroy();
      color.destroy();
    }
  });

  it("discards transient depth and stencil before resolve and multisample color after resolve", () => {
    const color = createColorTexture(engine);
    const target = new RenderTarget(engine, 16, 16, color, TextureFormat.Depth24Stencil8, 4);
    const { _MSAAFrameBuffer, _frameBuffer } = framebuffers(target);
    expect(_MSAAFrameBuffer).not.toBeNull();

    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.clearRenderTarget(engine, CameraClearFlags.All, new Color(0, 1, 0, 1));
    const calls: unknown[][] = [];
    const bind = gl.bindFramebuffer.bind(gl);
    const invalidate = gl.invalidateFramebuffer.bind(gl);
    const blit = gl.blitFramebuffer.bind(gl);
    vi.spyOn(gl, "bindFramebuffer").mockImplementation((binding, framebuffer) => {
      calls.push(["bind", binding, framebuffer]);
      bind(binding, framebuffer);
    });
    vi.spyOn(gl, "invalidateFramebuffer").mockImplementation((binding, attachments) => {
      calls.push(["invalidate", binding, ...attachments]);
      invalidate(binding, attachments);
    });
    vi.spyOn(gl, "blitFramebuffer").mockImplementation((...args) => {
      calls.push(["blit", args[8]]);
      blit(...args);
    });

    rhi.finishRenderTarget(target, RenderBufferStoreAction.Resolve, RenderBufferStoreAction.Discard);
    expect(calls).toEqual([
      ["invalidate", gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT],
      ["invalidate", gl.FRAMEBUFFER, gl.STENCIL_ATTACHMENT],
      ["bind", gl.READ_FRAMEBUFFER, _MSAAFrameBuffer],
      ["bind", gl.DRAW_FRAMEBUFFER, _frameBuffer],
      ["blit", gl.COLOR_BUFFER_BIT],
      ["invalidate", gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0],
      ["bind", gl.FRAMEBUFFER, null]
    ]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(readPixel(color, 8, 8)).toEqual(green);
  });

  it("discards single-sample depth and stencil when MSAA is unavailable", () => {
    vi.spyOn(rhi.capability, "maxAntiAliasing", "get").mockReturnValue(1);
    const target = new RenderTarget(engine, 16, 16, createColorTexture(engine), TextureFormat.Depth24Stencil8, 4);
    expect(framebuffers(target)._MSAAFrameBuffer).toBeUndefined();
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
    const blit = vi.spyOn(gl, "blitFramebuffer");

    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.finishRenderTarget(target, RenderBufferStoreAction.Resolve, RenderBufferStoreAction.Discard);
    expect(invalidate.mock.calls).toEqual([
      [gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]],
      [gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]]
    ]);
    expect(blit).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("skips invalidation for the backbuffer, Intel Mesa and a target whose FBO is no longer bound", () => {
    const target = new RenderTarget(engine, 16, 16, createColorTexture(engine), null);
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");

    rhi.activeRenderTarget(null, fullViewport, false);
    rhi.finishRenderTarget(null, RenderBufferStoreAction.Discard, RenderBufferStoreAction.Discard);

    rhi._supportsInvalidateFramebuffer = false;
    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.finishRenderTarget(target, RenderBufferStoreAction.Discard);

    rhi._supportsInvalidateFramebuffer = true;
    new RenderTarget(engine, 16, 16, createColorTexture(engine), null);
    rhi.finishRenderTarget(target, RenderBufferStoreAction.Discard);

    rhi.activeRenderTarget(target, halfViewport, true);
    rhi.finishRenderTarget(target, RenderBufferStoreAction.Discard);
    expect(invalidate).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("skips invalidation of a render target after texture readback unbinds it", () => {
    const color = createColorTexture(engine);
    const target = new RenderTarget(engine, 16, 16, color, null);
    const array = new Texture2DArray(engine, 1, 1, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    const pixel = new Uint8Array(4);
    const readers = [() => color.getPixelBuffer(0, 0, 1, 1, pixel), () => array.getPixelBuffer(0, pixel)];
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");

    for (const read of readers) {
      rhi.activeRenderTarget(target, fullViewport, true);
      read();
      rhi.finishRenderTarget(target, RenderBufferStoreAction.Discard);
      expect(invalidate).not.toHaveBeenCalled();
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  });

  it("does not treat a NONE draw buffer as a color attachment", () => {
    const target = new RenderTarget(engine, 16, 16, null, TextureFormat.Depth24Stencil8);
    framebuffers(target)._oriDrawBuffers = [gl.NONE];
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");

    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.finishRenderTarget(target, RenderBufferStoreAction.Discard, RenderBufferStoreAction.Discard);
    expect(invalidate.mock.calls).toEqual([
      [gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]],
      [gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]]
    ]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([
    { viewport: halfViewport, renderedX: 7, preservedX: 8 },
    { viewport: new Vector4(0.5, 0, 0.5, 1), renderedX: 8, preservedX: 16 }
  ])("preserves pixel $preservedX outside a 17-pixel MSAA camera viewport", ({ viewport, renderedX, preservedX }) => {
    const color = createColorTexture(engine, 17, 16);
    fillRed(color);
    const target = new RenderTarget(engine, 17, 16, color, null, 4);
    expect(framebuffers(target)._MSAAFrameBuffer).not.toBeNull();
    const camera = createCamera(engine);
    camera.viewport = viewport;
    camera.opaqueTextureEnabled = true;
    camera.clearFlags = CameraClearFlags.Color;
    camera.renderTarget = target;
    expect(camera.pixelViewport.width).toBe(8.5);
    camera.scene!.background.solidColor.set(0, 1, 0, 1);

    camera.render();
    expect(readPixel(color, renderedX, 8)).toEqual(green);
    expect(readPixel(color, preservedX, 8)).toEqual(red);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("resolves the full framebuffer after a full-target pass with a temporary inner scissor", () => {
    const color = createColorTexture(engine);
    const target = new RenderTarget(engine, 16, 16, color, null, 4);
    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.clearRenderTarget(engine, CameraClearFlags.Color, new Color(0, 1, 0, 1));
    rhi.scissor(0, 0, 8, 16);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);

    rhi.finishRenderTarget(target, RenderBufferStoreAction.StoreAndResolve);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(readPixel(color, 12, 8)).toEqual(green);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("retains scissor when resolving a different MSAA target", () => {
    const color = createColorTexture(engine);
    fillRed(color);
    const subTarget = new RenderTarget(engine, 16, 16, color, null, 4);
    const activeTarget = new RenderTarget(engine, 16, 16, createColorTexture(engine), null);

    rhi.activeRenderTarget(subTarget, halfViewport, true);
    rhi.clearRenderTarget(engine, CameraClearFlags.Color, new Color(0, 1, 0, 1));
    rhi.activeRenderTarget(activeTarget, fullViewport, true);
    rhi.scissor(0, 0, 8, 16);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);

    rhi.finishRenderTarget(subTarget, RenderBufferStoreAction.StoreAndResolve);

    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
    expect(readPixel(color, 7, 8)).toEqual(green);
    expect(readPixel(color, 8, 8)).toEqual(red);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("resolves only the requested color or depth attachment", () => {
    const depth = new Texture2D(engine, 16, 16, TextureFormat.Depth24, false, false);
    const target = new RenderTarget(engine, 16, 16, createColorTexture(engine), depth, 4);
    const blit = vi.spyOn(gl, "blitFramebuffer");
    const { Resolve, Store, StoreAndResolve } = RenderBufferStoreAction;

    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.finishRenderTarget(target, StoreAndResolve, Store);
    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.finishRenderTarget(target, Store, StoreAndResolve);

    const renderbufferDepthTarget = new RenderTarget(
      engine,
      16,
      16,
      createColorTexture(engine),
      TextureFormat.Depth24Stencil8,
      4
    );
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
    rhi.activeRenderTarget(renderbufferDepthTarget, fullViewport, true);
    rhi.finishRenderTarget(renderbufferDepthTarget, StoreAndResolve, Resolve);

    expect(blit.mock.calls.map((args) => args[8])).toEqual([
      gl.COLOR_BUFFER_BIT,
      gl.DEPTH_BUFFER_BIT,
      gl.COLOR_BUFFER_BIT
    ]);
    expect(invalidate).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("lets a transparent material sample the current opaque MSAA depth", () => {
    const color = createColorTexture(engine);
    const depth = new Texture2D(engine, 16, 16, TextureFormat.Depth24, false, false);
    depth.filterMode = TextureFilterMode.Point;
    const camera = createCamera(engine);
    camera.renderTarget = new RenderTarget(engine, 16, 16, color, depth, 4);
    camera.opaqueTextureEnabled = true;
    camera.clearFlags = CameraClearFlags.All;
    camera.render();

    const opaqueMaterial = new UnlitMaterial(engine);
    opaqueMaterial.baseColor.set(0, 0, 1, 1);
    addPlane(camera, "opaque", opaqueMaterial, 0);

    const shader = Shader.create(`Shader "Test/OpaqueDepth" {
      SubShader "Default" {
        Pass "0" {
          RenderQueueType = Transparent;
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          struct Attributes { vec3 POSITION; };
          mat4 renderer_MVPMat;
          sampler2D material_DepthProbe;
          void vert(Attributes attr) { gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); }
          void frag() {
            float depth = texture2D(material_DepthProbe, vec2(0.5, 0.5)).r;
            gl_FragColor = vec4(depth, depth, 0.0, 1.0);
          }
        }
      }
    }`);
    const transparentMaterial = new Material(engine, shader);
    transparentMaterial.shaderData.setTexture("material_DepthProbe", depth);
    addPlane(camera, "transparent", transparentMaterial, 1);

    camera.render();
    const [r, g, b, a] = readPixel(color, 8, 8);
    expect(r).toBeGreaterThanOrEqual(123);
    expect(r).toBeLessThanOrEqual(125);
    expect([g, b, a]).toEqual([r, 0, 255]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("copies the second camera's background without the first camera's scissor", () => {
    const first = createCamera(engine);
    first.renderTarget = new RenderTarget(engine, 32, 32, createColorTexture(engine, 32), null);
    first.viewport = halfViewport;
    first.render();
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);

    const color = createColorTexture(engine, 32);
    fillRed(color);
    const second = createCamera(engine);
    second.renderTarget = new RenderTarget(engine, 32, 32, color, TextureFormat.Depth24Stencil8);
    second.antiAliasing = AntiAliasing.FXAA;
    second.clearFlags = CameraClearFlags.DepthStencil;
    const calls: string[] = [];
    const blit = gl.blitFramebuffer.bind(gl);
    const clear = gl.clear.bind(gl);
    vi.spyOn(gl, "blitFramebuffer").mockImplementation((...args) => {
      calls.push(gl.isEnabled(gl.SCISSOR_TEST) ? "scissored copy" : "full copy");
      blit(...args);
    });
    vi.spyOn(gl, "clear").mockImplementation((mask) => {
      if (mask === (gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)) calls.push("depth/stencil clear");
      clear(mask);
    });

    second.render();
    expect(calls).toEqual(["full copy", "depth/stencil clear"]);
    expect(readPixel(color, 3, 8)).toEqual(red);
    expect(readPixel(color, 27, 8)).toEqual(red);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each(["screen", "linear render target"] as const)(
    "preserves individual background pixels in a partial %s viewport",
    (output) => {
      const size = 100;
      engine.canvas.setResolution(size, size);
      const color = output === "screen" ? null : createColorTexture(engine, size);
      const target = color ? new RenderTarget(engine, size, size, color, TextureFormat.Depth24Stencil8) : null;
      const camera = createCamera(engine);
      camera.renderTarget = target;
      camera.enableHDR = !!target;
      camera.msaaSamples = MSAASamples.None;
      camera.clearFlags = CameraClearFlags.DepthStencil;
      // 29 / 100 * 100 is just below 29. The copy and final viewport must agree in both axes.
      camera.viewport.set(29 / size, 29 / size, 29 / size, 29 / size);

      rhi.activeRenderTarget(target, fullViewport, !!target);
      rhi.clearRenderTarget(engine, CameraClearFlags.Color, new Color(0, 0, 0, 1));
      const marker = new Color(1, 0, 0, 1);
      for (const x of [28, 43, 57]) {
        rhi.scissor(x, 50, 1, 1);
        rhi.clearRenderTarget(engine, CameraClearFlags.Color, marker);
      }
      rhi.scissor(0, 0, size, size);

      const copyBackground = vi.spyOn(gl, target ? "blitFramebuffer" : "copyTexSubImage2D");
      camera.render();

      const pixel = new Uint8Array(4);
      const readRed = (x: number): number => {
        if (color) {
          color.getPixelBuffer(x, 50, 1, 1, pixel);
        } else {
          gl.readPixels(x, 50, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        }
        return pixel[0];
      };
      expect(copyBackground).toHaveBeenCalledOnce();
      expect([28, 29, 43, 44, 57, 58].map(readRed)).toEqual([255, 0, 255, 0, 255, 0]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it("keeps the resolved MSAA background when a camera clears only depth and stencil", () => {
    const color = createColorTexture(engine);
    fillRed(color);
    const camera = createCamera(engine);
    camera.renderTarget = new RenderTarget(engine, 16, 16, color, TextureFormat.Depth24Stencil8, 4);
    camera.antiAliasing = AntiAliasing.FXAA;
    camera.clearFlags = CameraClearFlags.DepthStencil;
    camera.orthographicSize = 3;
    const material = new UnlitMaterial(engine);
    material.baseColor.set(0, 1, 0, 1);
    addPlane(camera, "foreground", material, 0);
    const copy = vi.spyOn(gl, "copyTexSubImage2D");

    camera.render();

    expect(copy).toHaveBeenCalledTimes(1);
    expect(readPixel(color, 1, 1)).toEqual(red);
    expect(readPixel(color, 8, 8)).toEqual(green);
    expect(readPixel(color, 14, 14)).toEqual(red);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("binds a new MSAA target once before its first clear", () => {
    const target = new RenderTarget(engine, 48, 48, createColorTexture(engine, 48), TextureFormat.Depth24Stencil8, 4);
    const msaaFramebuffer = framebuffers(target)._MSAAFrameBuffer;
    expect(msaaFramebuffer).not.toBeNull();
    const calls: unknown[][] = [];
    const bind = gl.bindFramebuffer.bind(gl);
    const clear = gl.clear.bind(gl);
    vi.spyOn(gl, "bindFramebuffer").mockImplementation((binding, framebuffer) => {
      calls.push(["bind", binding, framebuffer]);
      bind(binding, framebuffer);
    });
    vi.spyOn(gl, "clear").mockImplementation((mask) => {
      calls.push(["clear", mask]);
      clear(mask);
    });

    rhi.activeRenderTarget(target, fullViewport, true);
    rhi.clearRenderTarget(engine, CameraClearFlags.Color, new Color(0, 1, 0, 1));
    expect(calls).toEqual([
      ["bind", gl.FRAMEBUFFER, msaaFramebuffer],
      ["clear", gl.COLOR_BUFFER_BIT]
    ]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("captures opaque red and composites transparent green with internal 4× MSAA", () => {
    const camera = createCamera(engine);
    camera.msaaSamples = MSAASamples.FourX;
    camera.opaqueTextureEnabled = true;
    const opaqueMaterial = new UnlitMaterial(engine);
    opaqueMaterial.baseColor.set(1, 0, 0, 1);
    addPlane(camera, "opaque", opaqueMaterial, 0);
    const transparentMaterial = new UnlitMaterial(engine);
    transparentMaterial.isTransparent = true;
    transparentMaterial.baseColor.set(0, 1, 0, 0.5);
    addPlane(camera, "transparent", transparentMaterial, 1);
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");

    camera.render();
    const opaque = camera.shaderData.getTexture(Camera._cameraOpaqueTextureProperty) as Texture2D;
    expect(readPixel(opaque, opaque.width >> 1, opaque.height >> 1)).toEqual(red);
    const canvasPixel = new Uint8Array(4);
    gl.readPixels(
      gl.drawingBufferWidth >> 1,
      gl.drawingBufferHeight >> 1,
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      canvasPixel
    );
    expect(canvasPixel[0]).toBeGreaterThan(100);
    expect(canvasPixel[1]).toBeGreaterThan(100);
    expect(canvasPixel[2]).toBeLessThan(15);
    expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
    expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]);
    expect(invalidate).toHaveBeenCalledWith(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps the eight-argument public Blit API and loads pixels skipped by its shader", () => {
    expectTypeOf(Blitter.blitTexture).parameters.toEqualTypeOf<
      [Engine, Texture2D, RenderTarget | null, number?, Vector4?, (Material | null)?, number?, Vector4?]
    >();
    const color = createColorTexture(engine);
    fillRed(color);
    const target = new RenderTarget(engine, 16, 16, color, null);
    const source = createColorTexture(engine);
    const shader = Shader.create(`Shader "Test/BlitDiscard" {
      SubShader "Default" {
        Pass "0" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          struct Attributes { vec4 POSITION_UV; };
          void vert(Attributes attr) { gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0); }
          void frag() {
            if (gl_FragCoord.x < 8.0) discard;
            gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0);
          }
        }
      }
    }`);
    const material = new Material(engine, shader);
    const activate = vi.spyOn(rhi, "activeRenderTarget");

    renderWithBlit(engine, () => Blitter.blitTexture(engine, source, target, 0, fullViewport, material));
    expect(activate).toHaveBeenCalledWith(target, fullViewport, true, 0, undefined, RenderBufferLoadAction.Load);
    expect(readPixel(color, 3, 8)).toEqual(red);
    expect(readPixel(color, 12, 8)).toEqual(green);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("forwards explicit colorLoadAction in Blitter._blitTexture and enforces WebGL guards in RHI", () => {
    expectTypeOf(Blitter._blitTexture).parameters.toEqualTypeOf<
      [
        Engine,
        Texture2D,
        RenderTarget | null,
        number,
        Vector4,
        Material | null,
        number,
        Vector4 | undefined,
        RenderBufferLoadAction
      ]
    >();
    const source = createColorTexture(engine);
    const target = new RenderTarget(engine, 16, 16, createColorTexture(engine), null);
    const mrt = new RenderTarget(engine, 16, 16, [createColorTexture(engine), createColorTexture(engine)], null);
    const shader = Shader.create(`Shader "Test/BlitMRTLoadAction" {
      SubShader "Default" {
        Pass "0" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          struct Attributes { vec4 POSITION_UV; };
          void vert(Attributes attr) { gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0); }
          void frag() {
            gl_FragData[0] = vec4(1.0, 0.0, 0.0, 1.0);
            gl_FragData[1] = vec4(0.0, 1.0, 0.0, 1.0);
          }
        }
      }
    }`);
    const mrtMaterial = new Material(engine, shader);
    const { DontCare } = RenderBufferLoadAction;
    const activate = vi.spyOn(rhi, "activeRenderTarget");
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
    rhi._preferClearForLoadDontCare = false;

    const blit = vi.fn(() => {
      activate.mockClear();
      invalidate.mockClear();

      Blitter._blitTexture(engine, source, target, 0, fullViewport, null, 0, undefined, DontCare);
      Blitter._blitTexture(engine, source, null, 0, fullViewport, null, 0, undefined, DontCare);
      Blitter._blitTexture(engine, source, mrt, 0, fullViewport, mrtMaterial, 0, undefined, DontCare);
      Blitter._blitTexture(engine, source, target, 0, halfViewport, null, 0, undefined, DontCare);

      expect(activate.mock.calls).toEqual([
        [target, fullViewport, true, 0, undefined, DontCare],
        [null, fullViewport, false, 0, undefined, DontCare],
        [mrt, fullViewport, true, 0, undefined, DontCare],
        [target, halfViewport, true, 0, undefined, DontCare]
      ]);
      expect(invalidate.mock.calls).toEqual([
        [gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]],
        [gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]]
      ]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    });

    renderWithBlit(engine, blit);
    expect(blit).toHaveBeenCalledOnce();
  });

  it.each(["pipeline", "fxaa", "uber", "screen"] as const)(
    "chooses Load for partial camera viewports and DontCare for full %s output blits",
    (mode) => {
      const { DontCare, Load } = RenderBufferLoadAction;
      rhi._preferClearForLoadDontCare = true;

      const camera = createCamera(engine);
      camera.clearFlags = CameraClearFlags.Color;
      camera.scene!.background.solidColor.set(0, 1, 0, 1);

      const singleColor = createColorTexture(engine);
      const target = mode === "screen" ? null : new RenderTarget(engine, 16, 16, singleColor, null);
      camera.renderTarget = target;

      if (mode === "pipeline" || mode === "screen") {
        camera.enableHDR = true;
      } else if (mode === "fxaa") {
        camera.antiAliasing = AntiAliasing.FXAA;
      } else {
        camera.enablePostProcess = true;
        const postProcess = camera.scene!.createRootEntity("post-process").addComponent(PostProcess);
        postProcess.addEffect(TonemappingEffect);
      }

      const blitSpy = vi.spyOn(Blitter, "_blitTexture");
      const lastLoadActionFor = (destination: RenderTarget | null) =>
        blitSpy.mock.calls.filter((args) => args[2] === destination).at(-1)?.[8];

      // Partial camera viewport: output blit must Load to preserve out-of-viewport pixels
      if (target) {
        fillRed(singleColor);
      }
      camera.viewport = halfViewport;
      blitSpy.mockClear();
      camera.render();
      expect(lastLoadActionFor(target)).toBe(Load);
      if (target) {
        expect(readPixel(singleColor, 12, 8)).toEqual(red);
      }

      // Full camera viewport: output blit overwrites the entire color target so DontCare applies
      camera.viewport = fullViewport;
      blitSpy.mockClear();
      camera.render();
      expect(lastLoadActionFor(target)).toBe(DontCare);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );
});

it("accepts internal render target actions without a graphics context", () => {
  const rhi: IHardwareRenderer = new NullGraphicDevice();
  expect(() =>
    rhi.activeRenderTarget(null, fullViewport, false, 0, undefined, RenderBufferLoadAction.DontCare)
  ).not.toThrow();
  expect(() => rhi.finishRenderTarget(null, RenderBufferStoreAction.Discard)).not.toThrow();
});

const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;

it.runIf(!!gc)("collects the destroyed target and engine after successful and failing Blits", async () => {
  async function destroyAfterBlit(inCamera: boolean) {
    const engine = await createEngine();
    const source = createColorTexture(engine);
    const color = createColorTexture(engine);
    const target = new RenderTarget(engine, 16, 16, color, null);
    const blit = () => Blitter.blitTexture(engine, source, target);

    if (inCamera) {
      renderWithBlit(engine, blit);
    } else {
      expect(blit).toThrow(TypeError);
    }
    target.destroy();
    color.destroy();
    source.destroy();
    engine.destroy();
    return { engine: new WeakRef(engine), target: new WeakRef(target) };
  }

  for (const inCamera of [true, false]) {
    const references = await destroyAfterBlit(inCamera);
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      gc!();
    }
    expect(references.target.deref()).toBeUndefined();
    expect(references.engine.deref()).toBeUndefined();
  }
});
