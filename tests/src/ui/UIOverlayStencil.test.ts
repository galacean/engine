import { getForwardMaskMode, UIMaskClipMode } from "@galacean/engine-ui/src/component/advanced/mask/UIMaskClipMode";
import type { WebGLGraphicDevice } from "@galacean/engine-rhi-webgl";
import { Color, Vector4 } from "@galacean/engine-math";
import {
  Blitter,
  Camera,
  CameraClearFlags,
  Material,
  RenderBufferStoreAction,
  RenderTarget,
  Scene,
  Shader,
  ShaderMacro,
  Texture2D,
  TextureFormat,
  UnlitMaterial
} from "@galacean/engine-core";
import { CanvasRenderMode, UICanvas, UIMaskMode } from "@galacean/engine-ui";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  pixel,
  render,
  setSpriteMask,
  type Fixture,
  usesUIStencil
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

it("prepares masks only when the Overlay draw needs them", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const image = addImage(f, f.ui, 80, 80);
  const masks = f.engine.sceneManager.activeScene._maskManager;
  const prepare = vi.spyOn(masks, "_prepareMask");

  clearScreen(f);
  render(f);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(prepare.mock.results[0].value).toBeUndefined();
  prepare.mockClear();
  expect(pixel(f, 44, 64)[0]).toBe(255);

  image.entity.parent = addMask(f.ui, 32, 32).entity;
  clearScreen(f);
  render(f);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(prepare.mock.results[0].value).toBeTruthy();
  expect(pixel(f, 44, 64)[0]).toBe(0);
  expect(pixel(f, 64, 64)[0]).toBe(255);
  prepare.mockRestore();
});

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
  setSpriteMask(first, f.sprite);
  const second = addMask(first.entity, 100, 100);
  setSpriteMask(second, f.sprite);
  const image = addImage(f, addMask(second.entity, 16, 16).entity, 100, 100);
  for (const x of [0, 24, 200, 2 ** 20]) {
    f.root.transform.position.x = x;
    for (const stencil of [false, true]) {
      first.enabled = second.enabled = stencil;
      render(f);
      expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(stencil);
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
  setSpriteMask(outer, f.sprite);
  setSpriteMask(inner, f.sprite);
  const rect = addMask(inner.entity, width, 24);
  rect.entity.transform.position.x = offset;
  const image = addImage(f, rect.entity, 48, 48);
  const gl = f.engine._hardwareRenderer.gl;
  for (const parentX of [0, 1_048_576]) {
    f.root.transform.position.x = parentX;
    for (const path of ["shader", "stencil"]) {
      outer.enabled = inner.enabled = path === "stencil";
      render(f);
      expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(path !== "shader");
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
  "composites merged badges in one full-screen layer without a screen copy (alpha=%s, antialias=%s)",
  async (alpha, antialias) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { alpha, antialias });
    f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
    const gl = f.engine._hardwareRenderer.gl;
    expect(gl.getParameter(gl.SAMPLES)).toBe(antialias ? 4 : 0);
    const outer = addMask(f.ui, 96, 96);
    setSpriteMask(outer, f.sprite);
    const inner = addMask(outer.entity, 64, 64);
    setSpriteMask(inner, f.sprite);
    for (const x of [-16, 16]) {
      const badge = addImage(f, inner.entity, 8, 12, x);
      badge.color.a = 64 / 255;
      badge.entity.transform.position.y = 14;
    }
    const composite = vi.spyOn(Blitter, "blitTexture");
    const copy = vi.spyOn(gl, "copyTexSubImage2D");
    const blit = vi.spyOn(gl, "blitFramebuffer");
    try {
      inner.enabled = false;
      clearScreen(f);
      render(f);
      const reference = readFrame(f);
      expect(pixel(f, 48, 78)[0]).toBeGreaterThan(0);
      expect(composite).not.toHaveBeenCalled();
      expect(f.engine.resourceManager.findResourcesByType(RenderTarget)).toHaveLength(0);
      inner.enabled = true;
      clearScreen(f);
      render(f);
      expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(1);
      expect(composite).toHaveBeenCalledTimes(1);
      expect(
        f.engine.resourceManager.findResourcesByType(RenderTarget).map((rt) => [rt.width, rt.height, rt._depthFormat])
      ).toEqual([[128, 128, TextureFormat.Stencil]]);
      expect(readFrame(f)).toEqual(reference);
      expect(copy).not.toHaveBeenCalled();
      expect(blit).not.toHaveBeenCalled();
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      composite.mockRestore();
      copy.mockRestore();
      blit.mockRestore();
    }
  }
);

it("clips Shader and Stencil in logical coordinates on a smaller drawing buffer and recovers from zero width", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const gl = f.engine._hardwareRenderer.gl;
  const outer = addMask(f.ui, 32, 64);
  setSpriteMask(outer, f.sprite);
  const hole = addMask(outer.entity, 8, 64);
  setSpriteMask(hole, f.sprite);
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

it("matches screen pixel edges on a 100-pixel drawing buffer", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  f.engine.canvas.setResolution(100, 100);
  f.ui.getComponent(UICanvas)!.referenceResolution.set(100, 100);
  const outer = addMask(f.ui, 80, 80);
  setSpriteMask(outer, f.sprite);
  const inner = addMask(outer.entity, 64, 64);
  setSpriteMask(inner, f.sprite);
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

function stencilParent(f: Fixture, parent = f.ui, width = 128) {
  const outer = setSpriteMask(addMask(parent, width, 112), f.sprite);
  return setSpriteMask(addMask(outer.entity, width, 112), f.sprite).entity;
}

it("draws all overlay elements into one full-screen stencil layer in order when the screen lacks stencil", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const gl = f.engine._hardwareRenderer.gl;
  const draws = [
    addImage(f, f.ui, 100, 48),
    addImage(f, stencilParent(f, f.ui, 80), 96, 48),
    addImage(f, f.ui, 60, 48),
    addImage(f, stencilParent(f, f.ui, 40), 58, 48),
    addImage(f, f.ui, 20, 48)
  ];
  const colors = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 1, 0],
    [1, 0, 1]
  ];
  const screen: boolean[] = [];
  const spies = draws.map((image, i) => {
    const [r, g, b] = colors[i];
    image.color.set(r, g, b, 1);
    const update = image._updateTransformShaderData.bind(image);
    return vi.spyOn(image, "_updateTransformShaderData").mockImplementation((context, onlyMVP) => {
      screen.push(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === null);
      update(context, onlyMVP);
    });
  });
  const composite = vi.spyOn(Blitter, "blitTexture");
  try {
    clearScreen(f);
    render(f);
    expect(screen).toEqual([false, false, false, false, false]);
    expect(composite).toHaveBeenCalledTimes(1);
    for (const [i, x] of [18, 29, 39, 49, 64].entries()) {
      expect([...pixel(f, x, 64)]).toEqual([...colors[i].map((v) => 255 * v), 255]);
    }
  } finally {
    for (const spy of spies) spy.mockRestore();
    composite.mockRestore();
  }
});

it.each([false, true])(
  "draws stencil overlays directly onto the main framebuffer when it already has stencil (external=%s)",
  async (external) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingStencil: !external });
    f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
    const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
    const gl = device.gl;
    let framebuffer: WebGLFramebuffer | null = null;
    let colorBuffer: WebGLRenderbuffer | null = null;
    let stencilBuffer: WebGLRenderbuffer | null = null;
    if (external) {
      framebuffer = gl.createFramebuffer();
      colorBuffer = gl.createRenderbuffer();
      stencilBuffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, colorBuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 128, 128);
      gl.bindRenderbuffer(gl.RENDERBUFFER, stencilBuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.STENCIL_INDEX8, 128, 128);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colorBuffer);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.STENCIL_ATTACHMENT, gl.RENDERBUFFER, stencilBuffer);
      expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
      device._mainFrameBuffer = framebuffer;
      device._mainFrameWidth = device._mainFrameHeight = 128;
    }

    const front = f.root.createChild("front").addComponent(UICanvas);
    front.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
    front.referenceResolution.set(128, 128);
    front.referenceResolutionPerUnit = 1;
    front.sortOrder = 1;

    const back = addImage(f, stencilParent(f, f.ui, 80), 100, 48);
    back.color.set(1, 0, 0, 1);
    const middle = addImage(f, f.ui, 60, 48);
    middle.color.set(0, 1, 0, 1);
    const top = addImage(f, stencilParent(f, front.entity, 32), 48, 48);
    top.color.set(1, 1, 0, 1);

    const bound: (WebGLFramebuffer | null)[] = [];
    const spies = [back, middle, top].map((image) => {
      const update = image._updateTransformShaderData.bind(image);
      return vi.spyOn(image, "_updateTransformShaderData").mockImplementation((context, onlyMVP) => {
        bound.push(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING));
        update(context, onlyMVP);
      });
    });
    const composite = vi.spyOn(Blitter, "blitTexture");
    try {
      clearScreen(f);
      render(f);
      expect(bound).toEqual([framebuffer, framebuffer, framebuffer]);
      expect(composite).not.toHaveBeenCalled();
      expect(f.engine.resourceManager.findResourcesByType(RenderTarget)).toHaveLength(0);
      expect([...pixel(f, 18, 64)]).toEqual([0, 0, 255, 255]);
      expect([...pixel(f, 29, 64)]).toEqual([255, 0, 0, 255]);
      expect([...pixel(f, 40, 64)]).toEqual([0, 255, 0, 255]);
      expect([...pixel(f, 64, 64)]).toEqual([255, 255, 0, 255]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      for (const spy of spies) spy.mockRestore();
      composite.mockRestore();
      if (external) {
        device._mainFrameBuffer = null;
        device._mainFrameWidth = device._mainFrameHeight = 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteRenderbuffer(colorBuffer);
        gl.deleteRenderbuffer(stencilBuffer);
      }
    }
  }
);

it.each([false, true])(
  "caches default framebuffer stencil bits without per-frame STENCIL_BITS queries (existingStencil=%s)",
  async (existingStencil) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingStencil });
    f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
    addImage(f, stencilParent(f, f.ui, 64), 96, 48);
    const gl = f.engine._hardwareRenderer.gl;
    const getParameter = vi.spyOn(gl, "getParameter");
    try {
      clearScreen(f);
      render(f);
      render(f);
      const stencilQueries = getParameter.mock.calls.filter(([pname]) => pname === gl.STENCIL_BITS);
      expect(stencilQueries).toHaveLength(0);
      expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
      expect([...pixel(f, 20, 64)]).toEqual([0, 0, 255, 255]);
    } finally {
      getParameter.mockRestore();
    }
  }
);

it("skips redundant stencil clears across interleaved normal UI and multiple overlay canvases", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const first = addImage(f, stencilParent(f, f.ui, 64), 96, 48);
  first.color.set(1, 0, 0, 1);
  const middle = addImage(f, f.ui, 40, 48);
  middle.color.set(0, 1, 0, 1);
  const second = addImage(f, stencilParent(f, f.ui, 64), 20, 48);
  second.color.set(1, 1, 0, 1);

  const front = f.root.createChild("front").addComponent(UICanvas);
  front.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  front.referenceResolution.set(128, 128);
  front.referenceResolutionPerUnit = 1;
  front.sortOrder = 1;
  const trailing = addImage(f, front.entity, 10, 48);
  trailing.color.set(1, 0, 1, 1);

  const rhi = f.engine._hardwareRenderer;
  const blitPrimitive = f.engine._basicResources.blitMesh._primitive;
  const clearSpy = vi.spyOn(rhi, "clearRenderTarget");
  const drawSpy = vi.spyOn(rhi, "drawPrimitive");
  try {
    clearScreen(f);
    clearSpy.mockClear();
    drawSpy.mockClear();
    render(f);
    const stencilClears = clearSpy.mock.calls.filter(([, flags]) => (flags & CameraClearFlags.Stencil) !== 0);
    const blitDraws = drawSpy.mock.calls.filter(([primitive]) => primitive === blitPrimitive);
    // 1 initial RT Color|Stencil clear (0 mid-pass canvas clears).
    expect(stencilClears).toHaveLength(1);
    // 2 UIStencilMaskHandler suffix inits + 1 final Blitter composite (0 clears on middle/trailing normal UI).
    expect(blitDraws).toHaveLength(3);
    expect([...pixel(f, 20, 64)]).toEqual([0, 0, 255, 255]);
    expect([...pixel(f, 38, 64)]).toEqual([255, 0, 0, 255]);
    expect([...pixel(f, 50, 64)]).toEqual([0, 255, 0, 255]);
    expect([...pixel(f, 56, 64)]).toEqual([255, 255, 0, 255]);
    expect([...pixel(f, 64, 64)]).toEqual([255, 0, 255, 255]);
  } finally {
    clearSpy.mockRestore();
    drawSpy.mockRestore();
  }
});

it("uploads the shared canvas chunk once and composites translated canvases in sort order", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const front = f.root.createChild("front").addComponent(UICanvas);
  front.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  front.referenceResolution.set(128, 128);
  front.referenceResolutionPerUnit = 1;
  front.sortOrder = 2;
  front.entity.transform.position.x += 320;
  front.entity.transform.position.y -= 180;
  const red = addImage(f, stencilParent(f), 56, 32, -12);
  const green = addImage(f, stencilParent(f, front.entity, 48), 60, 24, 12);
  green.color.set(0, 1, 0, 1);
  const upload = vi.spyOn(f.engine._batcherManager, "uploadBuffer");
  const composite = vi.spyOn(Blitter, "blitTexture");
  try {
    clearScreen(f);
    render(f);
    const [backElement] = f.ui.getComponent(UICanvas)!._batchedRenderElements;
    const [frontElement] = front._batchedRenderElements;
    expect(backElement.component).toBe(red);
    expect(backElement.primitive).toBe(frontElement.primitive);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(composite).toHaveBeenCalledTimes(1);
    const expected = new Uint8Array(128 * 128 * 4);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const frontPixel = x >= 46 && x < 88 && y >= 52 && y < 76;
        const backPixel = x >= 24 && x < 80 && y >= 48 && y < 80;
        expected.set(
          frontPixel ? [0, 255, 0, 255] : backPixel ? [255, 0, 0, 255] : [0, 0, 255, 255],
          4 * (y * 128 + x)
        );
      }
    }
    expect(readFrame(f)).toEqual(expected);
  } finally {
    upload.mockRestore();
    composite.mockRestore();
  }
});

it("composites each scene before the next scene prepares its overlays", async () => {
  const f = await createFixture();
  const { engine } = f;
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  addImage(f, stencilParent(f), 64, 40);
  const scene = new Scene(engine);
  engine.sceneManager.addScene(scene);
  const front = scene.createRootEntity().addComponent(UICanvas);
  front.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  front.referenceResolution.set(128, 128);
  front.referenceResolutionPerUnit = 1;
  addImage(f, stencilParent(f, front.entity), 24, 24).color.set(0, 1, 0, 1);
  const prepare = vi.spyOn(front, "_prepareRender");
  const composite = vi.spyOn(Blitter, "blitTexture");
  try {
    clearScreen(f);
    render(f);
    expect(composite).toHaveBeenCalledTimes(2);
    expect(composite.mock.invocationCallOrder[0]).toBeLessThan(prepare.mock.invocationCallOrder[0]);
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(composite.mock.invocationCallOrder[1]);
    expect(composite.mock.calls[0][1]).toBe(composite.mock.calls[1][1]);
    expect([...pixel(f, 64, 64)]).toEqual([0, 255, 0, 255]);
    expect([...pixel(f, 40, 64)]).toEqual([255, 0, 0, 255]);
  } finally {
    prepare.mockRestore();
    composite.mockRestore();
  }
});

it("skips unsupported masked draws and preserves adjacent UI on a differently sized external framebuffer", async () => {
  const f = await createFixture();
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  const device = f.engine._hardwareRenderer as WebGLGraphicDevice;
  const gl = device.gl;
  const framebuffer = gl.createFramebuffer();
  const buffer = gl.createRenderbuffer();
  const copy = vi.spyOn(device, "copyRenderTargetToSubTexture");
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
    expectClick(f, image, 64, 64, false);

    const between = addImage(f, f.ui, 16, 16, -38);
    between.color.set(0, 1, 0, 1);
    const outerTail = addMask(f.ui, 16, 16);
    outerTail.entity.transform.position.x = 44;
    setSpriteMask(outerTail, f.sprite);
    const innerTail = addMask(outerTail.entity, 16, 16);
    setSpriteMask(innerTail, f.sprite);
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
    mask.enabled = false;
    render(f);
    expect([...pixel(f, 32, 64)]).toEqual([255, 0, 0, 255]);
    expectClick(f, image, 64, 64, true);
    expect([...pixel(f, 8, 64)]).toEqual([0, 0, 255, 255]);
    mask.enabled = true;
    setSpriteMask(mask, f.sprite);
    image.enabled = false;
    const inner = addMask(mask.entity, 100, 100);
    setSpriteMask(inner, f.sprite);
    addImage(f, inner.entity, 128, 128);
    for (const stencil of [false, true]) {
      inner.enabled = stencil;
      clearScreen(f);
      render(f);
      expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(stencil);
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
  }
});

it.each([0, 4])(
  "composites a local stencil layer on a same-size external framebuffer with %i samples",
  async (samples) => {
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
      const outer = addMask(f.ui, 32, 32);
      setSpriteMask(outer, f.sprite);
      const inner = addMask(outer.entity, 32, 32);
      setSpriteMask(inner, f.sprite);
      addImage(f, inner.entity, 64, 64);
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
      expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      device._mainFrameBuffer = null;
      device._mainFrameWidth = device._mainFrameHeight = 0;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteRenderbuffer(buffer);
    }
  }
);

it("reuses the exact full-screen layer and releases it on idle, resize, GC and destroy", async () => {
  const f = await createFixture();
  const { engine } = f;
  f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
  engine.canvas.setResolution(103, 79);
  addImage(f, stencilParent(f), 32, 16);
  const finish = vi.spyOn(engine._hardwareRenderer, "finishRenderTarget");
  const gl = engine._hardwareRenderer.gl;
  const invalidate = vi.spyOn(gl, "invalidateFramebuffer");
  const composite = vi.spyOn(Blitter, "blitTexture");
  try {
    for (const release of ["idle", "resize", "gc", "destroy"]) {
      render(f);
      const [target] = engine.resourceManager.findResourcesByType(RenderTarget);
      const color = target.getColorTexture(0)!;
      const material = composite.mock.calls[0][5]!;
      expect([target.width, target.height, target.antiAliasing]).toEqual([
        engine.canvas.width,
        engine.canvas.height,
        1
      ]);
      expect(finish).toHaveBeenCalledWith(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
      expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]);
      render(f);
      expect(composite.mock.calls[1][1]).toBe(color);
      if (release === "idle") {
        f.ui.isActive = false;
        for (let i = 1; i < 60; i++) engine.update();
        expect(target.destroyed).toBe(false);
        engine.update();
        f.ui.isActive = true;
      } else if (release === "resize") {
        engine.canvas.setResolution(99, 87);
      } else if (release === "gc") {
        engine.resourceManager.gc();
      } else {
        engine.destroy();
      }
      expect(target.destroyed && color.destroyed && material.destroyed).toBe(true);
      finish.mockClear();
      invalidate.mockClear();
      composite.mockClear();
    }
  } finally {
    finish.mockRestore();
    invalidate.mockRestore();
    composite.mockRestore();
  }
});

it.each([true, false])(
  "requires each custom Overlay pass to opt into Shader clipping (all tagged=%s)",
  async (allTagged) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
    const passes = [
      { name: "First", shaderClip: true, color: "1.0, 0.0, 0.0, 0.5" },
      { name: "Second", shaderClip: allTagged, color: "0.0, 1.0, 0.0, 0.5" }
    ].map(
      ({ name, shaderClip, color }) => `Pass "${name}" {
      Tags { pipelineStage = "Forward" ${shaderClip ? ', uiMask = "Shader"' : ""} }
      RenderQueueType = Transparent;
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha; DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One; DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/UI/MaskClip.glsl"
      mat4 renderer_MVPMat;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() {
        #ifdef RENDERER_UI_MASK
        clipUI();
        #endif
        gl_FragColor = vec4(${color});
      }
    }`
    );
    const shader = Shader.create(
      `Shader "Test/OverlayCustomMask${allTagged}" { SubShader "Default" { ${passes.join("\n")} } }`
    );
    const mask = addMask(f.ui, 32, 32);
    const image = addImage(f, mask.entity, 80, 80);
    image.setMaterial(new Material(f.engine, shader));
    clearScreen(f);
    render(f);
    const [element] = f.ui.getComponent(UICanvas)!._batchedRenderElements;
    expect(getForwardMaskMode(element)).toBe(allTagged ? UIMaskClipMode.Shader : UIMaskClipMode.Skip);
    const center = pixel(f, 64, 64);
    for (const [i, expected] of (allTagged ? [64, 128, 63, 255] : [0, 0, 255, 255]).entries()) {
      expect(Math.abs(center[i] - expected)).toBeLessThanOrEqual(1);
    }
    expect([...pixel(f, 44, 64)]).toEqual([0, 0, 255, 255]);
    expectClick(f, image, 64, 64, allTagged);
  }
);

it.each([false, true])(
  "preserves screen gl_FragCoord.y for an asymmetric Shader draw (inside layer=%s)",
  async (insideLayer) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    if (insideLayer) addImage(f, stencilParent(f), 56, 56);
    const mask = addMask(f.ui, 30, 56);
    addImage(f, mask.entity, 4, 4).entity.transform.position.y = -21;
    const image = addImage(f, mask.entity, 32, 32);
    const shader =
      Shader.find("Test/OverlayFragCoord") ??
      Shader.create(`Shader "Test/OverlayFragCoord" {
    SubShader "Default" { Pass "Default" {
      Tags { pipelineStage = "Forward", uiMask = "Shader" }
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
      #include "ShaderLibrary/UI/MaskClip.glsl"
      void frag() {
        #ifdef RENDERER_UI_MASK
        clipUI();
        #endif
        gl_FragColor = gl_FragCoord.y > 70.0 ? vec4(1,0,0,1) : vec4(0,1,0,1);
      }
    } }
  }`)!;
    image.setMaterial(new Material(f.engine, shader));
    addImage(f, mask.entity, 4, 4).entity.transform.position.y = 21;
    if (insideLayer) addImage(f, stencilParent(f), 6, 64, 12);
    const device = f.engine._hardwareRenderer;
    const copy = vi.spyOn(device, "copyRenderTargetToSubTexture");
    try {
      render(f);
      expect([...pixel(f, 64, 69)]).toEqual([0, 255, 0, 255]);
      expect([...pixel(f, 64, 70)]).toEqual([255, 0, 0, 255]);
      expect(pixel(f, 48, 64)[0]).toBe(insideLayer ? 255 : 0);
      const batches = f.ui.getComponent(UICanvas)!._batchedRenderElements;
      expect(batches.map((element) => element.subPrimitive.count)).toEqual(insideLayer ? [6, 12, 6, 6] : [12, 6]);
      const layer = f.engine.resourceManager
        .findResourcesByType(RenderTarget)
        .find((target) => target._depthFormat === TextureFormat.Stencil);
      expect(!!layer).toBe(insideLayer);
      expect(copy).not.toHaveBeenCalled();
      expect(device.gl.getError()).toBe(device.gl.NO_ERROR);
    } finally {
      copy.mockRestore();
    }
  }
);

it.each([true, false])(
  "keeps custom sequential blending with explicit Shader clipping (screen alpha=%s)",
  async (alpha) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, {
      alpha,
      antialias: true,
      shaderCompiler: new ShaderCompiler()
    });
    const name = "Test/OverlayUnboundedSource";
    const shader =
      Shader.find(name) ??
      Shader.create(`Shader "${name}" { SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward", uiMask = "Shader" }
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
      #include "ShaderLibrary/UI/MaskClip.glsl"
      mat4 renderer_MVPMat;
      vec4 material_Color;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() {
        #ifdef RENDERER_UI_MASK
        clipUI();
        #endif
        gl_FragColor = material_Color;
      }
    } } }`)!;
    f.engine.sceneManager.activeScene.background.solidColor.set(1, 0, 0, 1);
    const outer = addMask(f.ui, 96, 96);
    setSpriteMask(outer, f.sprite);
    const inner = addMask(outer.entity, 96, 96);
    setSpriteMask(inner, f.sprite);
    outer.enabled = inner.enabled = false;
    const mask = addMask(inner.entity, 80, 80);
    const first = new Material(f.engine, shader);
    first.shaderData.setVector4("material_Color", new Vector4(0.85, 0, 0, 0.25));
    addImage(f, mask.entity, 110, 110).setMaterial(first);
    const second = new Material(f.engine, shader);
    second.shaderData.setVector4("material_Color", new Vector4(0, 0, 0, 0.5));
    const top = addImage(f, mask.entity, 108, 108, 2);
    top.setMaterial(second);

    mask.enabled = false;
    render(f);
    expect([...pixel(f, 64, 64)]).toEqual([128, 0, 0, 255]);
    mask.enabled = true;
    render(f);
    expect([...pixel(f, 64, 64)]).toEqual([128, 0, 0, 255]);
    expect([...pixel(f, 14, 64)]).toEqual([255, 0, 0, 255]);
    expectClick(f, top, 64, 64, true);
    outer.enabled = inner.enabled = true;
    expectClick(f, top, 64, 64, false);
    render(f);
    expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
    expect(
      f.engine.resourceManager
        .findResourcesByType(RenderTarget)
        .filter((target) => target._depthFormat === TextureFormat.Stencil)
    ).toHaveLength(0);
  }
);
