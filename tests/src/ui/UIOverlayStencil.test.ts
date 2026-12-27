import {
  Blitter,
  Font,
  Material,
  RenderBufferStoreAction,
  Script,
  Shader,
  ShaderMacro,
  Sprite,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Text, UICanvas, UIMaskMode, UITransform } from "@galacean/engine-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  expectVisible,
  pixel,
  render,
  setSpriteMask,
  type Fixture
} from "./uiMaskFixture";

function addTwoSpriteMask(f: Fixture, parent = f.ui, size = 48) {
  const outer = addMask(parent, size, size);
  const inner = addMask(outer.entity, size, size);
  setSpriteMask(outer, f.sprite);
  setSpriteMask(inner, f.sprite);
  return { outer, inner };
}

describe("UIOverlayPass routing and lifecycle", () => {
  afterEach(() => vi.restoreAllMocks());

  it("scissors an Overlay rectangle directly without a stencil attachment or blit", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { stencil: false });
    const { gl } = f.engine._hardwareRenderer;
    const scissor = vi.spyOn(gl, "scissor");
    const mask = addMask(f.ui, 40, 40);
    const image = addImage(f, mask.entity, 120, 120);
    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(blitSpy).not.toHaveBeenCalled();
    expect(scissor).toHaveBeenCalledWith(44, 44, 40, 40);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);
  });

  it("draws directly to the screen without a layer or blit when stencil is available", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingStencil: true });
    const { gl } = f.engine._hardwareRenderer;
    expect(gl.getParameter(gl.STENCIL_BITS)).toBeGreaterThanOrEqual(8);

    const bg = addImage(f, f.ui, 120, 120);
    bg.color.set(0, 0, 1, 1);
    const { inner } = addTwoSpriteMask(f, f.ui, 40);
    const fg = addImage(f, inner.entity, 120, 120);
    const top = addImage(f, f.ui, 16, 16, -40);
    top.color.set(0, 1, 0, 1);

    const allocate = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(allocate.mock.calls.some(([, , , depth]) => depth === TextureFormat.Stencil)).toBe(false);
    expect(blitSpy).not.toHaveBeenCalled();
    expect(pixel(f, 64, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 24, 64)[1]).toBeGreaterThan(220);
    expect(pixel(f, 100, 64)[2]).toBeGreaterThan(220);
    expectClick(f, fg, 64, 64, true);
    expectClick(f, fg, 100, 64, false);
  });

  it("uses all eight screen stencil bits directly with MSAA", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true, existingStencil: true });
    const { gl } = f.engine._hardwareRenderer;
    expect(gl.getParameter(gl.SAMPLES)).toBeGreaterThan(1);
    expect(gl.getParameter(gl.STENCIL_BITS)).toBeGreaterThanOrEqual(8);
    let parent = f.ui;
    for (let i = 0; i < 7; i++) {
      parent = setSpriteMask(addMask(parent, 100, 100), f.sprite).entity;
    }
    const last = setSpriteMask(addMask(parent, 40, 40), f.sprite);
    addImage(f, last.entity, 120, 120);
    const blit = vi.spyOn(Blitter, "blitTexture");
    const row = () => [64, 94, 120].map((x) => pixel(f, x, 64)[0]);
    render(f);
    expect(row()).toEqual([255, 0, 0]);
    last.mode = UIMaskMode.VisibleOutside;
    render(f);
    expect(row()).toEqual([0, 255, 0]);
    expect(blit).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("returns the RGBA8+Stencil layer to the pool after compositing and releases it on resize, GC and destroy", async () => {
    const f = await createFixture();
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 40);
    const image = addImage(f, inner.entity, 120, 120);
    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    const finishSpy = vi.spyOn(f.engine._hardwareRenderer, "finishRenderTarget");

    render(f);
    expect(blitSpy).toHaveBeenCalledTimes(1);
    expect(finishSpy).toHaveBeenCalledWith(
      expect.anything(),
      RenderBufferStoreAction.Store,
      RenderBufferStoreAction.Discard
    );
    const firstTex = blitSpy.mock.calls[0][1] as Texture2D;
    expect(firstTex.width).toBe(128);
    expect(firstTex.height).toBe(128);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);

    // Another pass can immediately borrow the target and its color attachment.
    const pool = f.engine._renderTargetPool;
    const borrowed = pool.allocateRenderTarget(
      128,
      128,
      TextureFormat.R8G8B8A8_UNorm,
      TextureFormat.Stencil,
      false,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );
    expect(borrowed.getColorTexture(0)).toBe(firstTex);
    pool.freeRenderTarget(borrowed);

    // Reused on next frame.
    blitSpy.mockClear();
    render(f);
    expect(blitSpy).toHaveBeenCalledTimes(1);
    expect(blitSpy.mock.calls[0][1]).toBe(firstTex);
    expect(firstTex.destroyed).toBe(false);

    // Resize releases and recreates exact-size target.
    f.engine.canvas.setResolution(96, 96);
    render(f);
    expect(firstTex.destroyed).toBe(true);
    const resizedTex = blitSpy.mock.calls[blitSpy.mock.calls.length - 1][1] as Texture2D;
    expect(resizedTex.width).toBe(96);

    // The pool owns the idle target until GC, even when no overlay draws need it.
    outer.enabled = inner.enabled = false;
    render(f);
    expect(resizedTex.destroyed).toBe(false);
    f.engine.resourceManager.gc();
    expect(resizedTex.destroyed).toBe(true);

    outer.enabled = inner.enabled = true;
    render(f);
    const finalTexture = blitSpy.mock.calls[blitSpy.mock.calls.length - 1][1];
    const material = blitSpy.mock.calls[0][5]!;
    expect(blitSpy.mock.calls[blitSpy.mock.calls.length - 1][5]).toBe(material);
    f.engine.destroy();
    expect(finalTexture.destroyed).toBe(true);
    expect(material.destroyed).toBe(true);
  });

  it("restores the screen scissor after a failed Overlay draw", async () => {
    const f = await createFixture();
    const { engine } = f;
    const mask = addMask(f.ui, 40, 40);
    addImage(f, mask.entity, 120, 120);
    render(f);
    const { gl } = engine._hardwareRenderer;
    vi.spyOn(engine._hardwareRenderer, "drawPrimitive").mockImplementationOnce(() => {
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
      throw new Error("scissored draw failed");
    });
    expect(() => engine._drawOverlay!(f.root.scene!)).toThrow("scissored draw failed");
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
  });

  it.each([false, true])("recovers from a failed Overlay draw with screen stencil %s", async (existingStencil) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingStencil });
    const { inner } = addTwoSpriteMask(f, f.ui, 40);
    addImage(f, inner.entity, 120, 120);
    render(f);

    const { engine } = f;
    const scene = f.root.scene!;
    const context = engine._renderContext;
    const srgb = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");
    const wasSRGBCorrect = engine._macroCollection.isEnable(srgb);
    const free = vi.spyOn(engine._renderTargetPool, "freeRenderTarget");
    vi.spyOn(engine._hardwareRenderer, "drawPrimitive").mockImplementationOnce(() => {
      throw new Error("overlay draw failed");
    });

    expect(() => engine._drawOverlay!(scene)).toThrow("overlay draw failed");
    expect(free).toHaveBeenCalledTimes(existingStencil ? 0 : 1);
    expect(context.renderTarget).toBeNull();
    expect(context.camera).toBeNull();
    expect(context.canClearStencil).toBe(false);
    expect(scene._maskManager.activeHandler).toBeUndefined();
    expect(engine._macroCollection.isEnable(srgb)).toBe(wasSRGBCorrect);
    const { gl } = engine._hardwareRenderer;
    expect(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)).toBeNull();

    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    if (existingStencil) {
      expect(blit).not.toHaveBeenCalled();
    } else {
      expect(blit.mock.calls[0][1]).toBe(free.mock.calls[0][0]!.getColorTexture(0));
    }
    expect(pixel(f, 64, 64)[0]).toBe(255);
    expect(pixel(f, 10, 64)[0]).toBe(0);
  });

  it.each([1, 0.5])("composites single-sample geometry at alpha %f on MSAA", async (alpha) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    f.engine.sceneManager.activeScene.background.solidColor.set(0, 0, 1, 1);
    const outer = addMask(f.ui, 112, 112);
    const inner = setSpriteMask(addMask(outer.entity, 112, 112), f.sprite);
    const image = addImage(f, inner.entity, 64, 64);
    image.entity.transform.setRotation(0, 0, 25);
    image.color.a = alpha;

    const readEdges = (): number => {
      const pixels = new Uint8Array(128 * 128 * 4);
      gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const interiorRed = pixels[(64 * 128 + 64) * 4];
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 0 && pixels[i] < interiorRed) count++;
      }
      return count;
    };
    inner.enabled = false;
    render(f);
    expect(gl.getParameter(gl.STENCIL_BITS)).toBe(0);
    expect(gl.getParameter(gl.SAMPLES)).toBeGreaterThan(1);
    expect(readEdges()).toBeGreaterThan(0);
    const directColor = pixel(f, 64, 64);

    inner.enabled = true;
    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(readEdges()).toBe(0);
    // Storing alpha in RGBA8 can round the background contribution by one code value.
    const color = pixel(f, 64, 64);
    expect([color[0], color[1], color[3]]).toEqual([directColor[0], directColor[1], directColor[3]]);
    expect(Math.abs(color[2] - directColor[2])).toBeLessThanOrEqual(alpha === 1 ? 0 : 1);
    expect(blit).toHaveBeenCalledTimes(1);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([false, true])("preserves blend order on MSAA with masked draw first: %s", async (first) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    // Pixel-aligned geometry isolates blend order from differences in edge sampling.
    const addBlue = () => {
      const image = addImage(f, f.ui, 64, 64);
      image.color.set(0, 0, 1, 1);
    };
    if (!first) addBlue();
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 126);
    const red = addImage(f, inner.entity, 64, 64);
    addImage(f, inner.entity, 4, 4, 57);
    if (first) addBlue();
    const pixels = () => {
      render(f);
      const data = new Uint8Array(128 * 128 * 4);
      gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    };
    expect(gl.getParameter(gl.SAMPLES)).toBeGreaterThan(1);
    for (const alpha of [1, 0.5]) {
      red.color.a = alpha;
      outer.enabled = inner.enabled = false;
      const direct = pixels();
      outer.enabled = inner.enabled = true;
      const masked = pixels();
      const blueTolerance = !first && alpha === 0.5 ? 1 : 0;
      expect(masked.every((v, i) => Math.abs(v - direct[i]) <= (i % 4 === 2 ? blueTolerance : 0))).toBe(true);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps alpha holes and tint when the mask geometry contains every receiver", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 112);
    const stripes = new Texture2D(f.engine, 2, 1);
    stripes.filterMode = TextureFilterMode.Point;
    stripes.setPixelBuffer(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]));
    inner.sprite = new Sprite(f.engine, stripes);
    const image = addImage(f, inner.entity, 72, 36);
    image.color.set(1, 0.4, 0.2, 0.75);
    addImage(f, inner.entity, 4, 4, 40);
    for (const size of [1, 2]) {
      const source = new Texture2D(f.engine, size, 1);
      source.setPixelBuffer(new Uint8Array([192, 160, 96, 128, 80, 230, 64, 160].slice(0, size * 4)));
      image.sprite = new Sprite(f.engine, source);
      outer.enabled = inner.enabled = false;
      render(f);
      const right = pixel(f, 80, 64);
      expect(right[0]).toBeGreaterThan(0);
      outer.enabled = inner.enabled = true;
      render(f);
      expect(pixel(f, 48, 64)[0]).toBe(0);
      expect(pixel(f, 80, 64)).toEqual(right);
    }
  });

  it("shares one stencil layer across consecutive masks and switches the stencil test for Outside", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    const stripes = new Texture2D(f.engine, 2, 1);
    stripes.filterMode = TextureFilterMode.Point;
    stripes.setPixelBuffer(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]));
    for (const x of [-30, 30]) {
      const { outer, inner } = addTwoSpriteMask(f, f.ui, 56);
      outer.entity.transform.setPosition(x, 0, 0);
      inner.sprite = new Sprite(f.engine, stripes);
      if (x > 0) inner.mode = UIMaskMode.VisibleOutside;
      for (const offset of [-10, 10]) {
        const image = addImage(f, inner.entity, 12, 12, offset);
        image.setMaterial(image.getMaterial()!.clone());
      }
    }
    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect([24, 44, 84, 104].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, 255, 0]);
    expect(blit).toHaveBeenCalledTimes(1);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("uses actual mask alpha and rechecks containment after resizing", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { inner } = addTwoSpriteMask(f, f.ui, 116);
    const texture = new Texture2D(f.engine, 1, 1);
    texture.setPixelBuffer(new Uint8Array([255, 255, 255, 96]));
    inner.sprite = new Sprite(f.engine, texture);
    addImage(f, inner.entity, 20, 20, -24);
    addImage(f, inner.entity, 20, 20, 24);
    const colors = () => {
      render(f);
      return [40, 88].map((x) => pixel(f, x, 64)[0]);
    };
    expect(colors()).toEqual([0, 0]);
    inner.alphaThreshold = 0.25;
    expect(colors()).toEqual([255, 255]);
    inner.mode = UIMaskMode.VisibleOutside;
    expect(colors()).toEqual([0, 0]);
    (inner.entity.transform as UITransform).size.set(16, 16);
    expect(colors()).toEqual([255, 255]);
    expect(f.engine._hardwareRenderer.gl.getError()).toBe(0);
  });

  it.each([
    { antialias: false, existingStencil: false },
    { antialias: true, existingStencil: false },
    { antialias: false, existingStencil: true },
    { antialias: true, existingStencil: true }
  ])("preserves screen depth with MSAA $antialias and screen stencil $existingStencil", async (options) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { ...options, existingDepth: true });
    const { gl } = f.engine._hardwareRenderer;
    class Occluder extends Script {
      override onBeginRender() {
        const framebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
        const write = gl.getParameter(gl.DEPTH_WRITEMASK);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.depthMask(true);
        gl.clearDepth(0);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.clearDepth(1);
        gl.depthMask(write);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      }
    }
    const { inner } = addTwoSpriteMask(f);
    addImage(f, inner.entity, 24, 24);
    addImage(f, inner.entity, 12, 12);
    addImage(f, f.ui, 20, 20, 40);
    render(f);
    expect([pixel(f, 64, 64)[0], pixel(f, 104, 64)[0]]).toEqual([255, 255]);
    f.root.findByName("camera")!.addComponent(Occluder);
    render(f);
    expect([pixel(f, 64, 64)[0], pixel(f, 104, 64)[0]]).toEqual([0, 0]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("moves a cropped point mask shared by Image and Text without shifting the alpha transition", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 44);
    const texture = new Texture2D(f.engine, 2, 1);
    texture.filterMode = TextureFilterMode.Point;
    texture.setPixelBuffer(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]));
    inner.sprite = new Sprite(f.engine, texture);
    addImage(f, inner.entity, 76, 38);
    const label = inner.entity.createChild("label").addComponent(Text);
    // This fixture uses one canvas pixel per unit. Text lays out glyphs at 100 pixels per unit.
    label.entity.transform.setScale(100, 100, 1);
    (label.entity.transform as UITransform).size.set(60, 34);
    label.font = Font.createFromOS(f.engine, "sans-serif");
    label.text = "MMMM";
    label.fontSize = 14;
    label.color.set(1, 1, 0, 1);
    const { gl } = f.engine._hardwareRenderer;
    const pixels = new Uint8Array(44 * 34 * 4);
    for (const x of [32, 96, 60]) {
      outer.entity.transform.setPosition(x - 64, 0, 0);
      render(f);
      expect([-1, 0, 21, 22, 30].map((dx) => pixel(f, x + dx, 64)[0])).toEqual([0, 255, 255, 0, 0]);
      gl.readPixels(x - 22, 47, 44, 34, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const green = pixels.filter((_, i) => i % 4 === 1);
      expect(green.some((v) => v > 0)).toBe(true);
      expect(green.every((v, i) => i % 44 >= 22 || v === 0)).toBe(true);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("uses one single-sample stencil layer per frame for Inside and Outside on MSAA", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const rhi = f.engine._hardwareRenderer;
    const allocate = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
    for (const x of [-30, 30]) {
      const { outer, inner } = addTwoSpriteMask(f);
      outer.entity.transform.setPosition(x, 0, 0);
      (inner.entity.transform as UITransform).size.set(12, 12);
      if (x > 0) inner.mode = UIMaskMode.VisibleOutside;
      addImage(f, inner.entity, 88, 88);
      addImage(f, inner.entity, 6, 6);
    }
    for (let i = 0; i < 2; i++) {
      render(f);
      expect([34, 49, 64, 94, 109].map((x) => pixel(f, x, 64)[0])).toEqual([255, 0, 0, 0, 255]);
    }
    const layers = allocate.mock.calls.filter(([, , , depth]) => depth === TextureFormat.Stencil);
    expect(layers.map((args) => args[7])).toEqual([1, 1]);
    expect(rhi.gl.getError()).toBe(rhi.gl.NO_ERROR);
  });

  it("keeps the same half-pixel edge when a Scissor rectangle moves into a stencil layer on MSAA", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const outer = setSpriteMask(addMask(f.ui, 100, 100), f.sprite);
    const inner = addMask(outer.entity, 40, 60);
    inner.entity.transform.setPosition(20.5, 0, 0);
    addImage(f, inner.entity, 120, 120, -20.5);
    const blit = vi.spyOn(Blitter, "blitTexture");
    for (const enabled of [false, true]) {
      outer.enabled = enabled;
      render(f);
      expect(blit).toHaveBeenCalledTimes(enabled ? 1 : 0);
      expect([63, 64, 65].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, 255]);
    }
  });

  it("restores the parent mask after drawing nested masks", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { inner } = addTwoSpriteMask(f, f.ui, 124);
    const stripes = new Texture2D(f.engine, 2, 1);
    stripes.filterMode = TextureFilterMode.Point;
    stripes.setPixelBuffer(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]));
    inner.sprite = new Sprite(f.engine, stripes);
    addImage(f, inner.entity, 120, 120);
    for (const size of [100, 80]) {
      const nested = addMask(inner.entity, size, size);
      setSpriteMask(nested, f.sprite);
      addImage(f, nested.entity, 120, 120);
    }
    const last = addImage(f, inner.entity, 120, 120);
    last.color.set(0, 0, 1, 1);
    last.setMaterial(last.getMaterial()!.clone());
    render(f);
    expect([50, 62, 66, 78].map((x) => pixel(f, x, 64)[2])).toEqual([0, 0, 255, 255]);
    // Only the parent mask includes this pixel. Both nested masks end before it.
    expect(pixel(f, 116, 64)[2]).toBe(255);
    expect(f.engine._hardwareRenderer.gl.getError()).toBe(0);
  });

  it("preserves the order of clipped and ordinary draws on MSAA", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    const outside = (size: number, hole: number, x: number) => {
      const { inner } = addTwoSpriteMask(f, f.ui, size);
      inner.mode = UIMaskMode.VisibleOutside;
      (inner.entity.transform as UITransform).size.set(hole, hole);
      inner.entity.transform.setPosition(x, 0, 0);
      return addImage(f, inner.entity, 120, 120, -x);
    };
    outside(120, 12, -32);
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 48);
    outer.entity.transform.setRotation(0, 0, 24);
    inner.entity.transform.setRotation(0, 0, -48);
    addImage(f, inner.entity, 120, 120).color.set(0, 1, 0, 1);
    addImage(f, f.ui, 80, 8, 38).color.set(1, 1, 1, 1);
    outside(112, 88, 0).color.set(0, 0, 1, 1);
    render(f);
    const colors = [14, 24, 32, 48, 64, 96, 114, 124].map((x) => Array.from(pixel(f, x, 64).slice(0, 3)));
    expect(colors).toEqual([
      [0, 0, 255],
      [255, 0, 0],
      [0, 0, 0],
      [0, 255, 0],
      [255, 255, 255],
      [255, 255, 255],
      [0, 0, 255],
      [255, 255, 255]
    ]);
    expect(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)).toBeNull();
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("keeps rotated stencil masks stable as siblings enter and leave the view", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const rhi = f.engine._hardwareRenderer;
    const { gl } = rhi;
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 72);
    outer.entity.transform.setRotation(0, 0, 24);
    inner.entity.transform.setRotation(0, 0, -48);
    addImage(f, inner.entity, 120, 120);
    const blit = vi.spyOn(Blitter, "blitTexture");
    expect(gl.getParameter(gl.SAMPLES)).toBeGreaterThan(1);
    expect(gl.getParameter(gl.STENCIL_BITS)).toBe(0);
    const shared = addImage(f, inner.entity, 6, 6, 512);
    shared.color.set(0, 1, 0, 1);
    shared.setMaterial(shared.getMaterial()!.clone());
    const readRed = () => {
      render(f);
      const pixels = new Uint8Array(128 * 128 * 4);
      gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels.filter((_, i) => i % 4 === 0);
    };
    shared.enabled = false;
    const solo = readRed();
    shared.enabled = true;
    const culled = readRed();
    shared.entity.transform.setPosition(0, 0, 0);
    const centered = readRed();
    expect(pixel(f, 64, 64)[1]).toBe(255);
    const differences = (frame: Uint8Array, radius: number) =>
      frame.filter((v, i) => v !== solo[i] && Math.hypot((i % 128) - 64, Math.floor(i / 128) - 64) >= radius).length;
    expect.soft(differences(culled, 0)).toBe(0);
    // Ignore only the area containing the green sibling.
    expect.soft(differences(centered, 8)).toBe(0);
    const nested = addMask(inner.entity, 12, 12);
    addImage(f, nested.entity, 120, 120).color.set(0, 0, 1, 1);
    render(f);
    expect(blit).toHaveBeenCalledTimes(4);
    expect(pixel(f, 64, 64)[2]).toBe(255);
    expect(pixel(f, 80, 64)[0]).toBe(255);
    expect(pixel(f, 10, 10)[0]).toBe(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([false, true])("keeps custom blend order with MSAA %s", async (antialias) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, {
      antialias,
      shaderCompiler: new ShaderCompiler()
    });
    f.engine.sceneManager.activeScene.background.solidColor.set(1, 1, 1, 1);

    const left = addTwoSpriteMask(f, f.ui, 36);
    left.outer.entity.transform.setPosition(-30, 0, 0);
    addImage(f, left.inner.entity, 100, 100).color.set(0, 1, 0, 1);
    addImage(f, left.inner.entity, 8, 8).color.set(0, 1, 0, 1);

    const multiplyRed = Shader.create(`Shader "Test/OverlayMultiplyRed${antialias}" {
      SubShader "Default" {
        Pass "Multiply" {
          Tags { pipelineStage = "Forward" }
          BlendState = {
            Enabled = true;
            SourceColorBlendFactor = BlendFactor.DestinationColor;
            DestinationColorBlendFactor = BlendFactor.Zero;
            SourceAlphaBlendFactor = BlendFactor.One;
            DestinationAlphaBlendFactor = BlendFactor.Zero;
          }
          DepthState = { Enabled = false; WriteEnabled = false; }
          RasterState = { CullMode = CullMode.Off; }
          RenderQueueType = Transparent;
          VertexShader = vert;
          FragmentShader = frag;
          mat4 renderer_MVPMat;
          struct Attributes { vec3 POSITION; };
          void vert(Attributes attr) { gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); }
          void frag() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }
        }
      }
    }`)!;
    const rect = addMask(f.ui, 96, 96);
    addImage(f, rect.entity, 120, 120).setMaterial(new Material(f.engine, multiplyRed));

    const right = addTwoSpriteMask(f, f.ui, 36);
    right.outer.entity.transform.setPosition(30, 0, 0);
    addImage(f, right.inner.entity, 100, 100).color.set(0, 0, 1, 1);
    addImage(f, right.inner.entity, 8, 8).color.set(0, 0, 1, 1);

    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(Array.from(pixel(f, 10, 64))).toEqual([255, 255, 255, 255]);
    expect(Array.from(pixel(f, 64, 64))).toEqual([255, 0, 0, 255]);
    expect(Array.from(pixel(f, 34, 64))).toEqual([0, 0, 0, 255]);
    expect(Array.from(pixel(f, 94, 64))).toEqual([0, 0, 255, 255]);
    expect(blit).toHaveBeenCalledTimes(2);
    expect(blit.mock.calls[0][1]).toBe(blit.mock.calls[1][1]);
  });

  it("handles scaled drawing buffer, multi-canvas sort order, and zero-width recovery", async () => {
    const f = await createFixture();
    // Second overlay canvas with higher sortOrder composites on top.
    const secondCanvas = f.root.createChild("canvas2");
    const ui2 = secondCanvas.addComponent(UICanvas);
    ui2.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
    ui2.sortOrder = 1;
    ui2.referenceResolution.set(128, 128);
    ui2.referenceResolutionPerUnit = 1;

    const { inner } = addTwoSpriteMask(f, f.ui, 60);
    addImage(f, inner.entity, 120, 120);
    const green = addImage(f, secondCanvas, 20, 20);
    green.color.set(0, 1, 0, 1);

    // Render on scaled canvas + verify large translation parity.
    f.root.transform.position.x = 2 ** 16;
    render(f);
    expect(pixel(f, 64, 64)[1]).toBeGreaterThan(220);
    expect(pixel(f, 44, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 10, 64)[0]).toBe(0);

    // A continuous stencil group crossing canvases still composites once.
    const secondMask = addTwoSpriteMask(f, secondCanvas, 40);
    green.entity.parent = secondMask.inner.entity;
    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(blit).toHaveBeenCalledTimes(1);
    expect(pixel(f, 64, 64)[1]).toBeGreaterThan(220);
    expect(pixel(f, 44, 64)[0]).toBeGreaterThan(220);

    // Zero-width drawing buffer does not throw and recovers on restore.
    f.canvas.width = 0;
    render(f);
    f.canvas.width = 128;
    render(f);
    expect(pixel(f, 64, 64)[1]).toBeGreaterThan(220);
  });
});
