import type { WebGLGraphicDevice } from "@galacean/engine-rhi-webgl";
import { Color, Vector4 } from "@galacean/engine-math";
import {
  BlendFactor,
  Camera,
  CameraClearFlags,
  DepthTextureMode,
  Downsampling,
  Logger,
  Material,
  MSAASamples,
  RenderBufferStoreAction,
  RenderTarget,
  Shader,
  Texture2D,
  TextureFormat,
  UnlitMaterial
} from "@galacean/engine-core";
import { CanvasRenderMode, UICanvas, UIMaskMode, UITransform } from "@galacean/engine-ui";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  pixel,
  render,
  spriteShape,
  type Fixture
} from "./uiMaskFixture";

function clearScreen(f: Fixture): void {
  f.engine._hardwareRenderer.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(0, 0, 1, 1));
}

function readFrame(f: Fixture): Uint8Array {
  const gl = f.engine._hardwareRenderer.gl;
  const bytes = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  return bytes;
}

it("renders and picks the same overlay pixels as the canvas parent moves", async () => {
  const f = await createFixture();
  const canvas = f.ui.getComponent(UICanvas)!;
  const image = addImage(f, addMask(f.ui, 16, 16).entity, 8, 8);
  // The first canvas tested for input must leave the shared screen ray intact on a miss.
  const front = f.root.createChild().addComponent(UICanvas);
  front.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  front.sortOrder = 1;
  front.entity.transform.position.y += 16;
  const checkButton = () => {
    render(f);
    expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
    expect([...pixel(f, 88, 64)]).toEqual([0, 0, 0, 255]);
    expectClick(f, image, 64, 64, true);
    expectClick(f, image, 88, 64, false);
  };
  for (const x of [24, 200, 0]) {
    f.root.transform.position.x = x;
    checkButton();
  }
  canvas.renderMode = CanvasRenderMode.WorldSpace;
  f.root.transform.position.x = 200;
  canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  checkButton();
});

it("keeps the same overlay edge pixels and hits at large canvas translations", async () => {
  const f = await createFixture();
  const first = addMask(f.ui, 100, 100);
  first.shape = spriteShape(f.sprite);
  const second = addMask(first.entity, 100, 100);
  second.shape = spriteShape(f.sprite);
  const image = addImage(f, addMask(second.entity, 16, 16).entity, 100, 100);
  for (const x of [0, 24, 200, 2 ** 20]) {
    f.root.transform.position.x = x;
    for (const stencil of [false, true]) {
      first.enabled = second.enabled = stencil;
      render(f);
      expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(stencil);
      const frame = readFrame(f);
      const row = Array.from({ length: 128 }, (_, col) => frame[4 * (64 * 128 + col)]);
      expect(row).toEqual(Array.from({ length: 128 }, (_, col) => (col >= 56 && col <= 71 ? 255 : 0)));
      for (const col of [55, 56, 71, 72]) {
        expectClick(f, image, col, 64, col >= 56 && col <= 71);
        expectClick(f, image, col + 0.5, 64, col >= 56 && col <= 71);
      }
    }
  }
});

it.each([
  [16.9, 0, 72],
  [12.9, -2, 68]
])("matches fractional overlay edges for a %f-wide mask across render paths", async (width, offset, end) => {
  const f = await createFixture();
  const outer = addMask(f.ui, 64, 64);
  const inner = addMask(outer.entity, 64, 64);
  outer.shape = spriteShape(f.sprite);
  inner.shape = spriteShape(f.sprite);
  const rect = addMask(inner.entity, width, 24);
  rect.entity.transform.position.x = offset;
  const image = addImage(f, rect.entity, 48, 48);
  const standard = image.getMaterial()!;
  const custom = new UnlitMaterial(f.engine);
  custom.isTransparent = true;
  custom.baseColor.set(1, 0, 0, 1);
  custom.shaderData.setFloat("blendEnabled", 0);
  const gl = f.engine._hardwareRenderer.gl;
  for (const parentX of [0, 1_048_576]) {
    f.root.transform.position.x = parentX;
    for (const path of ["shader", "tight stencil", "full stencil"]) {
      outer.enabled = inner.enabled = path === "tight stencil";
      image.setMaterial(path === "full stencil" ? custom : standard);
      render(f);
      expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(path !== "shader");
      const row = new Uint8Array(128 * 4);
      gl.readPixels(0, 64, 128, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
      for (let x = 0; x < 128; x++) {
        const red = x >= 56 && x < end ? 255 : 0;
        expect([...row.subarray(x * 4, x * 4 + 4)], `${path} at parentX=${parentX}, pixel ${x}`).toEqual([
          red,
          0,
          0,
          255
        ]);
      }
      for (const x of [55, 56, end - 1, end]) expectClick(f, image, x + 0.5, 64.5, x >= 56 && x < end);
    }
  }
});

it.each([
  [false, true],
  [false, false],
  [true, true]
])(
  "composites merged badges in a tight layer without a screen copy (alpha=%s, antialias=%s)",
  async (alpha, antialias) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { alpha, antialias });
    f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
    const gl = f.engine._hardwareRenderer.gl;
    expect(gl.getParameter(gl.SAMPLES)).toBe(antialias ? 4 : 0);
    const outer = addMask(f.ui, 96, 96);
    outer.shape = spriteShape(f.sprite);
    const inner = addMask(outer.entity, 64, 64);
    inner.shape = spriteShape(f.sprite);
    for (const x of [-16, 16]) {
      const badge = addImage(f, inner.entity, 8, 12, x);
      badge.color.a = 64 / 255;
      badge.entity.transform.position.y = 14;
    }
    const allocate = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
    const scissor = vi.spyOn(gl, "scissor");
    const copy = vi.spyOn(gl, "copyTexSubImage2D");
    const blit = vi.spyOn(gl, "blitFramebuffer");
    try {
      inner.enabled = false;
      clearScreen(f);
      render(f);
      const reference = readFrame(f);
      expect(pixel(f, 48, 78)[0]).toBeGreaterThan(0);
      expect(allocate).not.toHaveBeenCalled();
      inner.enabled = true;
      clearScreen(f);
      render(f);
      expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(1);
      expect(allocate).not.toHaveBeenCalled();
      expect(
        f.engine.resourceManager.findResourcesByType(RenderTarget).map((rt) => [rt.width, rt.height, rt._depthFormat])
      ).toEqual([[64, 64, TextureFormat.Stencil]]);
      expect(scissor).toHaveBeenCalledWith(0, 0, 42, 14);
      expect(readFrame(f)).toEqual(reference);
      expect(copy).not.toHaveBeenCalled();
      expect(blit).not.toHaveBeenCalled();
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      allocate.mockRestore();
      scissor.mockRestore();
      copy.mockRestore();
      blit.mockRestore();
    }
  }
);

it("resolves an opaque MSAA screen and keeps destination alpha at one across custom draws", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { alpha: false, antialias: true });
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const gl = f.engine._hardwareRenderer.gl;
  expect(gl.getParameter(gl.SAMPLES)).toBe(4);
  const mask = addMask(f.ui, 64, 64);
  // Overwrite alpha with zero, then use destination alpha to draw green on the left half.
  for (const [opaque, x] of [
    [true, 0],
    [false, -16]
  ] as const) {
    const material = new UnlitMaterial(f.engine);
    material.isTransparent = true;
    material.baseColor.set(opaque ? 1 : 0, opaque ? 0 : 1, 0, 0);
    material.shaderData.setFloat("blendEnabled", opaque ? 0 : 1);
    material.shaderData.setFloat("sourceColorBlendFactor", BlendFactor.DestinationAlpha);
    material.shaderData.setFloat("destinationColorBlendFactor", BlendFactor.OneMinusDestinationAlpha);
    addImage(f, mask.entity, opaque ? 64 : 32, 64, x).setMaterial(material);
  }
  mask.enabled = false;
  clearScreen(f);
  render(f);
  const reference = readFrame(f);
  expect([...pixel(f, 48, 64)]).toEqual([0, 255, 0, 255]);
  expect([...pixel(f, 80, 64)]).toEqual([255, 0, 0, 255]);
  const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
  device._supportsInvalidateFramebuffer = true;
  const blit = vi.spyOn(gl, "blitFramebuffer");
  const finish = vi.spyOn(device, "finishRenderTarget");
  const draw = vi.spyOn(device, "drawPrimitive");
  const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
  try {
    mask.enabled = true;
    clearScreen(f);
    render(f);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(blit).toHaveBeenCalledTimes(2);
    const [target] = f.engine.resourceManager.findResourcesByType(RenderTarget);
    expect(finish).toHaveBeenCalledWith(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
    expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]);
    // Only mask initialization and the final color blit draw the fullscreen triangle.
    const fullscreen = f.engine._basicResources.blitMesh._primitive;
    expect(draw.mock.calls.filter(([primitive]) => primitive === fullscreen)).toHaveLength(2);
    expect(readFrame(f)).toEqual(reference);
  } finally {
    blit.mockRestore();
    finish.mockRestore();
    draw.mockRestore();
    invalidate.mockRestore();
  }
});

it("clips Shader and Stencil in logical coordinates on a smaller drawing buffer and recovers from zero width", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const gl = f.engine._hardwareRenderer.gl;
  const outer = addMask(f.ui, 32, 64);
  outer.shape = spriteShape(f.sprite);
  const hole = addMask(outer.entity, 8, 64);
  hole.shape = spriteShape(f.sprite);
  hole.mode = UIMaskMode.VisibleOutside;
  addImage(f, hole.entity, 96, 64);
  // Emulate a clamped backing store independently of the GPU's maximum size.
  f.canvas.width = 64;
  expect(f.engine.canvas.width).toBe(128);
  expect(gl.drawingBufferWidth).toBe(64);
  for (const enabled of [false, true]) {
    hole.enabled = enabled;
    clearScreen(f);
    render(f);
    expect([20, 26, 32, 38, 44].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, enabled ? 0 : 255, 255, 0]);
  }
  const allocate = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
  try {
    f.root.findByName("camera")!.getComponent(Camera)!.enabled = true;
    f.engine.canvas.setResolution(0.4, 128);
    render(f);
    expect(allocate).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    f.engine.canvas.setResolution(128, 128);
    clearScreen(f);
    render(f);
    expect(pixel(f, 52, 64)[0]).toBe(255);
    expect(pixel(f, 64, 64)[0]).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally {
    allocate.mockRestore();
  }
});

it("places a cropped texture on its integer pixel edges on a 100-pixel drawing buffer", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  f.engine.canvas.setResolution(100, 100);
  f.ui.getComponent(UICanvas)!.referenceResolution.set(100, 100);
  const outer = addMask(f.ui, 80, 80);
  outer.shape = spriteShape(f.sprite);
  const inner = addMask(outer.entity, 64, 64);
  inner.shape = spriteShape(f.sprite);
  // The expanded left edge is 29. Normalizing and multiplying by 100 yields 28.999999999999996.
  addImage(f, inner.entity, 20, 20, -10);
  inner.enabled = false;
  clearScreen(f);
  render(f);
  const expected = readFrame(f);
  inner.enabled = true;
  clearScreen(f);
  render(f);
  expect(readFrame(f)).toEqual(expected);
});

it("draws prefix and suffix to screen and consults the blend mode of an unmasked draw between stencil receivers", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const gl = f.engine._hardwareRenderer.gl;
  const opaque = new UnlitMaterial(f.engine);
  opaque.isTransparent = true;
  opaque.shaderData.setFloat("blendEnabled", 0);

  function badge(masked: boolean) {
    let parent = f.ui;
    if (masked) {
      for (let i = 0; i < 2; i++) {
        const mask = addMask(parent, 40, 40);
        mask.shape = spriteShape(f.sprite);
        parent = mask.entity;
      }
    }
    return addImage(f, parent, 32, 32);
  }
  const draws = [badge(false), badge(true), badge(false), badge(true), badge(false)];
  const standard = draws[2].getMaterial()!;
  draws[0].setMaterial(opaque);
  draws[4].setMaterial(opaque);
  const screen: boolean[] = [];
  const spies = draws.map((image) => {
    const update = image._updateTransformShaderData.bind(image);
    return vi.spyOn(image, "_updateTransformShaderData").mockImplementation((context, onlyMVP) => {
      screen.push(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === null);
      update(context, onlyMVP);
    });
  });
  const copy = vi.spyOn(f.engine._hardwareRenderer, "copyRenderTargetToSubTexture");
  try {
    for (const material of [standard, opaque]) {
      draws[2].setMaterial(material);
      screen.length = 0;
      copy.mockClear();
      clearScreen(f);
      render(f);
      expect(screen).toEqual([true, false, false, false, true]);
      expect(copy).toHaveBeenCalledTimes(material === opaque ? 1 : 0);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  } finally {
    for (const spy of spies) spy.mockRestore();
    copy.mockRestore();
  }
});

it("preserves a differently sized external framebuffer when the stencil span depends on background color", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
  const gl = device.gl;
  const framebuffer = gl.createFramebuffer();
  const buffer = gl.createRenderbuffer();
  const copy = vi.spyOn(device, "copyRenderTargetToSubTexture");
  const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
  try {
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 64, 128);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, buffer);
    expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
    device._mainFrameBuffer = framebuffer;
    device._mainFrameWidth = 64;
    device._mainFrameHeight = 128;
    const mask = addMask(f.ui, 40, 40);
    const image = addImage(f, mask.entity, 16, 16);
    const material = new UnlitMaterial(f.engine);
    material.isTransparent = true;
    material.shaderData.setFloat("blendEnabled", 0);
    image.setMaterial(material);
    clearScreen(f);
    render(f);
    expect([...pixel(f, 32, 64)]).toEqual([0, 0, 255, 255]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("XR framebuffer"));

    const between = addImage(f, f.ui, 16, 16, -38);
    between.color.set(0, 1, 0, 1);
    const outerTail = addMask(f.ui, 16, 16);
    outerTail.entity.transform.position.x = 44;
    outerTail.shape = spriteShape(f.sprite);
    const innerTail = addMask(outerTail.entity, 16, 16);
    innerTail.shape = spriteShape(f.sprite);
    const tail = addImage(f, innerTail.entity, 16, 16);
    tail.color.set(1, 1, 0, 1);
    render(f);
    expect([...pixel(f, 13, 64)]).toEqual([0, 255, 0, 255]);
    expect([...pixel(f, 32, 64)]).toEqual([0, 0, 255, 255]);
    expect([...pixel(f, 54, 64)]).toEqual([255, 255, 0, 255]);
    between.enabled = false;
    clearScreen(f);
    render(f);
    expect([...pixel(f, 54, 64)]).toEqual([255, 255, 0, 255]);
    outerTail.entity.isActive = false;

    material.shaderData.setFloat("blendEnabled", 1);
    material.baseColor.set(1, 0, 0, 1);
    render(f);
    expect([...pixel(f, 32, 64)]).toEqual([255, 0, 0, 255]);
    expect([...pixel(f, 8, 64)]).toEqual([0, 0, 255, 255]);
    mask.shape = spriteShape(f.sprite);
    image.enabled = false;
    const inner = addMask(mask.entity, 100, 100);
    inner.shape = spriteShape(f.sprite);
    addImage(f, inner.entity, 128, 128);
    for (const stencil of [false, true]) {
      inner.enabled = stencil;
      clearScreen(f);
      render(f);
      expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(stencil);
      expect([...pixel(f, 32, 64)]).toEqual([255, 0, 0, 255]);
      expect([...pixel(f, 52, 64)]).toEqual([0, 0, 255, 255]);
    }
    expect(copy).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally {
    device._mainFrameBuffer = null;
    device._mainFrameWidth = device._mainFrameHeight = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteRenderbuffer(buffer);
    copy.mockRestore();
    warn.mockRestore();
  }
});

it.each([0, 4])("preserves the background on a same-size external framebuffer with %i samples", async (samples) => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
  const gl = device.gl;
  const framebuffer = gl.createFramebuffer();
  const buffer = gl.createRenderbuffer();
  try {
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, 128, 128);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, buffer);
    expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
    expect(gl.getParameter(gl.SAMPLES)).toBe(samples);
    device._mainFrameBuffer = framebuffer;
    device._mainFrameWidth = device._mainFrameHeight = 128;
    const material = new UnlitMaterial(f.engine);
    material.isTransparent = true;
    material.baseColor.set(1, 0, 0, 1);
    material.shaderData.setFloat("blendEnabled", 0);
    addImage(f, addMask(f.ui, 32, 32).entity, 64, 64).setMaterial(material);
    clearScreen(f);
    render(f);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    // Resolve into a single-sample attachment with the same RGBA8 format for readback.
    const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const resolved = new RenderTarget(f.engine, 128, 128, color, null);
    device.activeRenderTarget(resolved, new Vector4(0, 0, 1, 1), false, 0);
    const readback = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.blitFramebuffer(0, 0, 128, 128, 0, 0, 128, 128, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readback);
    expect([...pixel(f, 40, 64)]).toEqual([0, 0, 255, 255]);
    expect([...pixel(f, 64, 64)]).toEqual(samples ? [0, 0, 255, 255] : [255, 0, 0, 255]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally {
    device._mainFrameBuffer = null;
    device._mainFrameWidth = device._mainFrameHeight = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteRenderbuffer(buffer);
  }
});

it("reuses one overlay target as the tight viewport changes and releases its attachments", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const outer = addMask(f.ui, 128, 128);
  outer.shape = spriteShape(f.sprite);
  const inner = addMask(outer.entity, 120, 120);
  inner.shape = spriteShape(f.sprite);
  const image = addImage(f, inner.entity, 32, 16);
  const size = (image.entity.transform as UITransform).size;
  const targets = () => f.engine.resourceManager.findResourcesByType(RenderTarget);
  let first: RenderTarget | undefined;
  for (let width = 32; width <= 62; width++) {
    size.x = width;
    inner.enabled = false;
    clearScreen(f);
    render(f);
    const reference = readFrame(f);
    inner.enabled = true;
    clearScreen(f);
    render(f);
    const live = targets();
    expect(live).toHaveLength(1);
    first ??= live[0];
    expect(live[0]).toBe(first);
    expect(f.engine._renderTargetPool["_freeRenderTargets"]).toHaveLength(0);
    expect(readFrame(f)).toEqual(reference);
  }

  const oldColor = first!.getColorTexture(0)!;
  size.x = 96;
  render(f);
  expect(first!.destroyed && oldColor.destroyed).toBe(true);
  const [large] = targets();
  expect(large.width).toBe(128);
  const largeColor = large.getColorTexture(0)!;
  f.engine.canvas.setResolution(96, 128);
  expect(large.destroyed && largeColor.destroyed).toBe(true);
  render(f);
  for (const release of ["idle", "gc", "destroy"]) {
    const [target] = targets();
    const color = target.getColorTexture(0)!;
    expect(target.isGCIgnored && color.isGCIgnored).toBe(true);
    if (release === "idle") {
      f.ui.isActive = false;
      for (let i = 0; i < 60; i++) f.engine.update();
    } else if (release === "gc") {
      f.engine.resourceManager.gc();
    } else {
      f.engine.destroy();
    }
    expect(target.destroyed && color.destroyed).toBe(true);
    if (release !== "destroy") {
      expect(targets()).toHaveLength(0);
      f.ui.isActive = true;
      render(f);
    }
  }
});

it("batches ordinary images around a custom fragment shader and keeps screen coordinates in a tight stencil layer", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
  const mask = addMask(f.ui, 30, 56);
  addImage(f, mask.entity, 4, 4).entity.transform.position.y = -21;
  const image = addImage(f, mask.entity, 32, 32);
  const shader = Shader.create(`Shader "Test/OverlayFragCoord" {
    SubShader "Default" { Pass "Default" {
      RenderQueueType = Transparent;
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha; DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One; DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      mat4 renderer_MVPMat;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() { gl_FragColor = gl_FragCoord.x > 32.0 ? vec4(1,0,0,1) : vec4(0,1,0,1); }
    } }
  }`)!;
  image.setMaterial(new Material(f.engine, shader));
  addImage(f, mask.entity, 4, 4).entity.transform.position.y = 21;
  const device = f.engine._hardwareRenderer;
  const copy = vi.spyOn(device, "copyRenderTargetToSubTexture");
  try {
    render(f);
    expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
    expect(pixel(f, 48, 64)[0]).toBe(0);
    const batches = f.ui.getComponent(UICanvas)!._batchedRenderElements;
    expect(batches.map((element) => element.subPrimitive.count)).toEqual([12, 6]);
    const layer = f.engine.resourceManager
      .findResourcesByType(RenderTarget)
      .find((target) => target._depthFormat === TextureFormat.Stencil);
    expect([layer?.width, layer?.height]).toEqual([64, 64]);
    expect(copy).not.toHaveBeenCalled();
    expect(device.gl.getError()).toBe(device.gl.NO_ERROR);
  } finally {
    copy.mockRestore();
  }
});

it.each([true, false])("keeps sequential blending in a stencil span (screen alpha=%s)", async (alpha) => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { alpha, shaderCompiler: new ShaderCompiler() });
  const name = "Test/OverlayUnboundedSource";
  const shader =
    Shader.find(name) ??
    Shader.create(`Shader "${name}" { SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward" }
      RenderQueueType = Transparent;
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.One;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      mat4 renderer_MVPMat;
      vec4 material_Color;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() { gl_FragColor = material_Color; }
    } } }`)!;
  f.engine.sceneManager.activeScene.background.solidColor.set(1, 0, 0, 1);
  const mask = addMask(f.ui, 80, 80);
  const first = new Material(f.engine, shader);
  first.shaderData.setVector4("material_Color", new Vector4(0.85, 0, 0, 0.25));
  addImage(f, mask.entity, 110, 110).setMaterial(first);
  const second = new Material(f.engine, shader);
  second.shaderData.setVector4("material_Color", new Vector4(0, 0, 0, 0.5));
  addImage(f, mask.entity, 108, 108, 2).setMaterial(second);

  mask.enabled = false;
  render(f);
  expect([...pixel(f, 64, 64)]).toEqual([128, 0, 0, 255]);
  mask.enabled = true;
  render(f);
  expect([...pixel(f, 64, 64)]).toEqual([128, 0, 0, 255]);
  expect([...pixel(f, 14, 64)]).toEqual([255, 0, 0, 255]);
});

it.each([false, true])(
  "copies integer pixel extents for an odd right-half camera viewport (antialias=%s)",
  async (antialias) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { alpha: false, antialias });
    f.engine.canvas.setResolution(101, 100);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.viewport.set(0.5, 0, 0.5, 1);
    camera.clearFlags = CameraClearFlags.Depth;
    const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
    const gl = device.gl;
    expect(gl.getParameter(gl.SAMPLES)).toBe(antialias ? 4 : 0);
    device.scissor(100, 0, 1, 100);
    device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(1, 0, 0, 1));
    device.scissor(0, 0, 101, 100);
    const blit = vi.spyOn(gl, "blitFramebuffer");
    try {
      render(f);
      expect(
        blit.mock.calls.some(([x0, , x1, , dx0, , dx1]) => x0 === 50 && x1 === 100 && dx0 === 0 && dx1 === 50)
      ).toBe(true);
      expect(pixel(f, 99, 50)[0]).toBe(0);
      expect(pixel(f, 100, 50)[0]).toBe(255);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      blit.mockRestore();
    }
  }
);

it.each([true, false])(
  "preserves individual columns in a normalized 29-pixel camera viewport (alpha=%s)",
  async (alpha) => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { alpha, antialias: !alpha });
    f.engine.canvas.setResolution(100, 100);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.viewport.set(29 / 100, 0, 29 / 100, 1);
    camera.msaaSamples = alpha ? MSAASamples.None : MSAASamples.FourX;
    camera.clearFlags = CameraClearFlags.Depth;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const device = f.engine._hardwareRenderer;
    const gl = device.gl;
    expect(gl.getParameter(gl.SAMPLES)).toBe(alpha ? 0 : 4);
    for (const x of [28, 43, 57]) {
      device.scissor(x, 0, 1, 100);
      device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(1, 0, 0, 1));
    }
    device.scissor(0, 0, 100, 100);
    const reference = readFrame(f);
    render(f);
    expect(pixel(f, 29, 50)[0]).toBe(0);
    expect(readFrame(f)).toEqual(reference);
    expect(camera.shaderData.getTexture("camera_DepthTexture")!.width).toBe(29);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  }
);

it.each([false, true])("blits the camera viewport in source row order (screen=%s)", async (screen) => {
  const f = await createFixture();
  f.engine.canvas.setResolution(100, 100);
  const device = f.engine._hardwareRenderer;
  const src = screen ? null : new RenderTarget(f.engine, 100, 100, new Texture2D(f.engine, 100, 100));
  const result = new Texture2D(f.engine, 29, 20);
  const dst = new RenderTarget(f.engine, 29, 20, result);
  const viewport = new Vector4(29 / 100, 0.1, 29 / 100, 0.2);
  device.activeRenderTarget(src, viewport, !screen);
  device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(1, 0, 0, 1));
  device.scissor(29, screen ? 89 : 10, 29, 1);
  device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(0, 1, 0, 1));
  device.activeRenderTarget(dst, new Vector4(0, 0, 1, 1), true);
  device.blitInternalRTByBlitFrameBuffer(src, dst, CameraClearFlags.DepthStencil, viewport);
  const data = new Uint8Array(4);
  result.getPixelBuffer(0, 0, 1, 1, data);
  expect([...data]).toEqual([0, 255, 0, 255]);
  result.getPixelBuffer(28, 19, 1, 1, data);
  expect([...data]).toEqual([255, 0, 0, 255]);
});

it("scissors a 201-pixel camera target after binding a 100-pixel screen with the same scissor rectangle", async () => {
  const f = await createFixture();
  f.engine.canvas.setResolution(100, 100);
  const device = f.engine._hardwareRenderer;
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const color = new Texture2D(f.engine, 201, 201);
  camera.renderTarget = new RenderTarget(f.engine, 201, 201, color);
  const full = new Vector4(0, 0, 1, 1);
  device.activeRenderTarget(camera.renderTarget, full, true);
  device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(1, 0, 0, 1));
  device.activeRenderTarget(null, full, false);
  camera.viewport.set(0, 0, 0.5, 0.5);
  camera.render();
  const data = new Uint8Array(4);
  color.getPixelBuffer(99, 99, 1, 1, data);
  expect([...data]).toEqual([0, 0, 0, 255]);
  color.getPixelBuffer(200, 200, 1, 1, data);
  expect([...data]).toEqual([255, 0, 0, 255]);
});

it("releases the opaque MSAA resolve renderbuffer when the canvas shrinks and UI stops rendering", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { alpha: false, antialias: true });
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const material = new UnlitMaterial(f.engine);
  material.isTransparent = true;
  material.shaderData.setFloat("blendEnabled", 0);
  addImage(f, addMask(f.ui, 64, 64).entity, 64, 64).setMaterial(material);
  render(f);
  const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
  const first = device["_resolveColor"];
  expect(device.gl.isRenderbuffer(first)).toBe(true);
  f.engine.resourceManager.gc();
  expect(device.gl.isRenderbuffer(first)).toBe(false);
  render(f);
  const rb = device["_resolveColor"];
  expect(device.gl.isRenderbuffer(rb)).toBe(true);
  f.engine.canvas.setResolution(32, 32);
  expect(device.gl.isRenderbuffer(rb)).toBe(false);
  f.ui.isActive = false;
  for (let i = 0; i < 61; i++) f.engine.update();
  f.engine.resourceManager.gc();
  expect(device.gl.isRenderbuffer(rb)).toBe(false);
});

it("reuses opaque MSAA resolve storage across two depth-clearing half-screen cameras", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { alpha: false, antialias: true });
  f.engine.canvas.setResolution(100, 100);
  const left = f.root.findByName("camera")!.getComponent(Camera)!;
  const right = f.root.createChild("right").addComponent(Camera);
  left.viewport.set(0, 0, 0.5, 1);
  right.viewport.set(0.5, 0, 0.5, 1);
  left.clearFlags = right.clearFlags = CameraClearFlags.Depth;
  const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
  const gl = device.gl;
  expect(gl.getParameter(gl.SAMPLES)).toBe(4);
  clearScreen(f);
  device.scissor(50, 0, 50, 100);
  device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(0, 1, 0, 1));
  device.scissor(0, 0, 100, 100);
  const storage = vi.spyOn(gl, "renderbufferStorage");
  try {
    for (let frame = 0; frame < 2; frame++) {
      storage.mockClear();
      render(f);
      if (frame === 0) {
        expect(storage).toHaveBeenCalledWith(gl.RENDERBUFFER, gl.RGB8, 50, 100);
        expect(storage).toHaveBeenCalledWith(gl.RENDERBUFFER, gl.RGB8, 100, 100);
      } else {
        expect(storage).not.toHaveBeenCalled();
      }
      expect([...pixel(f, 49, 50)]).toEqual([0, 0, 255, 255]);
      expect([...pixel(f, 50, 50)]).toEqual([0, 255, 0, 255]);
    }
    const large = device["_resolveColor"];
    f.engine.canvas.setResolution(64, 64);
    expect(gl.isRenderbuffer(large)).toBe(false);
    render(f);
    const small = device["_resolveColor"];
    expect(gl.isRenderbuffer(small)).toBe(true);
    f.engine.resourceManager.gc();
    expect(gl.isRenderbuffer(small)).toBe(false);
  } finally {
    storage.mockRestore();
  }
});

it("copies each column from the 29-pixel internal color target to the opaque texture", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  f.engine.canvas.setResolution(100, 100);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.viewport.set(29 / 100, 0, 29 / 100, 1);
  camera.clearFlags = CameraClearFlags.Depth;
  camera.opaqueTextureEnabled = true;
  camera.opaqueTextureDownsampling = Downsampling.None;
  const device = f.engine._hardwareRenderer;
  device.scissor(43, 0, 1, 100);
  device.clearRenderTarget(f.engine, CameraClearFlags.Color, new Color(1, 0, 0, 1));
  device.scissor(0, 0, 100, 100);
  const pass = vi.spyOn(camera._renderPipeline["_opaqueTexturePass"], "onRender");
  try {
    render(f);
    expect(pass.mock.calls[0][1].width).toBe(29);
    const opaque = camera.shaderData.getTexture("camera_OpaqueTexture") as Texture2D;
    expect(opaque.width).toBe(29);
    const row = new Uint8Array(29 * 4);
    opaque.getPixelBuffer(0, 50, 29, 1, row);
    for (let x = 0; x < 29; x++) expect(row[4 * x]).toBe(x === 14 ? 255 : 0);
  } finally {
    pass.mockRestore();
  }
});
