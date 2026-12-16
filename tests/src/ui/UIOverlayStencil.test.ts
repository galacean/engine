import {
  Blitter,
  CameraClearFlags,
  Font,
  GLCapabilityType,
  Material,
  RenderBufferStoreAction,
  Script,
  Shader,
  Sprite,
  Texture2D,
  TextureFilterMode,
  TextureFormat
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
  requestsUIStencil,
  type Fixture
} from "./uiMaskFixture";

function addTwoSpriteMask(f: Fixture, parent = f.ui, size = 48) {
  const outer = addMask(parent, size, size);
  const inner = addMask(outer.entity, size, size);
  setSpriteMask(outer, f.sprite);
  setSpriteMask(inner, f.sprite);
  return { outer, inner };
}

describe("UIOverlayPass 3-case routing and lifecycle", () => {
  afterEach(() => vi.restoreAllMocks());

  it("uses 0 RT and 0 Blit when Overlay masks fit in Shader", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 40, 40);
    const image = addImage(f, mask.entity, 120, 120);
    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(blitSpy).not.toHaveBeenCalled();
    expect(requestsUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(false);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);
  });

  it("draws directly to main framebuffer with 0 RT / 0 Blit when main FBO has >= 8 stencil bits", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingStencil: true });
    const rhi = f.engine._hardwareRenderer as unknown as { getMainFrameBufferStencilBits(): number };
    expect(rhi.getMainFrameBufferStencilBits()).toBeGreaterThanOrEqual(8);

    const bg = addImage(f, f.ui, 120, 120);
    bg.color.set(0, 0, 1, 1);
    const { inner } = addTwoSpriteMask(f, f.ui, 40);
    const fg = addImage(f, inner.entity, 120, 120);
    const top = addImage(f, f.ui, 16, 16, -40);
    top.color.set(0, 1, 0, 1);

    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    const clearSpy = vi.spyOn(f.engine._hardwareRenderer, "clearRenderTarget");
    render(f);
    expect(blitSpy).not.toHaveBeenCalled();
    expect(clearSpy.mock.calls.some(([, flags]) => flags === CameraClearFlags.Stencil)).toBe(false);
    expect(pixel(f, 64, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 24, 64)[1]).toBeGreaterThan(220);
    expect(pixel(f, 100, 64)[2]).toBeGreaterThan(220);
    expectClick(f, fg, 64, 64, true);
    expectClick(f, fg, 100, 64, false);
  });

  it("uses 1 exact-size RGBA8+Stencil RT + Discard + 1 premultiplied Blit when screen lacks stencil, and releases on idle/resize/GC/destroy", async () => {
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

    // Idle 60 frames automatically releases offscreen layer when Stencil is no longer needed.
    outer.enabled = inner.enabled = false;
    for (let i = 0; i < 59; i++) f.engine.update();
    expect(resizedTex.destroyed).toBe(false);
    f.engine.update();
    expect(resizedTex.destroyed).toBe(true);

    // Public resourceManager.gc() releases an idle offscreen layer immediately before 60 frames.
    outer.enabled = inner.enabled = true;
    blitSpy.mockClear();
    render(f);
    const gcTex = blitSpy.mock.calls[0][1] as Texture2D;
    expect(gcTex.destroyed).toBe(false);
    outer.enabled = inner.enabled = false;
    render(f);
    expect(gcTex.destroyed).toBe(false);
    f.engine.resourceManager.gc();
    expect(gcTex.destroyed).toBe(true);

    outer.enabled = inner.enabled = true;
    render(f);
    const finalTexture = blitSpy.mock.calls[blitSpy.mock.calls.length - 1][1];
    f.engine.destroy();
    expect(finalTexture.destroyed).toBe(true);
  });

  it.each([1, 0.5])("preserves multisample edges and color at image alpha %f", async (alpha) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    f.engine.sceneManager.activeScene.background.solidColor.set(0, 0, 1, 1);
    const { inner } = addTwoSpriteMask(f, f.ui, 112);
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
    const directEdges = readEdges();
    expect(directEdges).toBeGreaterThan(0);
    const directColor = pixel(f, 64, 64);

    inner.enabled = true;
    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(readEdges()).toBe(directEdges);
    expect(pixel(f, 64, 64)).toEqual(directColor);
    expect(blit).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([false, true])("preserves overlapping MSAA geometry when the masked draw comes first: %s", async (first) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    const addBlue = () => {
      const image = addImage(f, f.ui, 64, 64);
      image.entity.transform.setRotation(0, 0, 27);
      image.color.set(0, 0, 1, 1);
    };
    if (!first) addBlue();
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 126);
    const red = addImage(f, inner.entity, 64, 64);
    red.entity.transform.setRotation(0, 0, 27);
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
      expect(masked.every((v, i) => v === direct[i])).toBe(true);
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

  it("reuses consecutive mask uniforms and uploads the next pair even for the same shader", async () => {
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
    const uploads = vi.spyOn(gl, "uniformMatrix4fv");
    render(f);
    expect([24, 44, 84, 104].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, 255, 0]);
    if (f.engine._hardwareRenderer.canIUse(GLCapabilityType.sampleVariables)) {
      expect(uploads.mock.calls.filter(([, , values]) => values.length === 8 * 16)).toHaveLength(2);
    }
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

  it.each([false, true])("preserves screen depth for shared and ordinary receivers with MSAA %s", async (antialias) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias, existingDepth: true });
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

  it("packs Inside and Outside into separate regions of the same coverage target", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const rhi = f.engine._hardwareRenderer;
    const supports = rhi.canIUse.bind(rhi);
    vi.spyOn(rhi, "canIUse").mockImplementation((cap) => cap !== GLCapabilityType.clipCullDistance && supports(cap));
    const finish = vi.spyOn(rhi, "finishRenderTarget");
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
    const resolves = finish.mock.calls.filter(([target]) => target?._depthFormat === TextureFormat.Stencil);
    if (rhi.canIUse(GLCapabilityType.sampleVariables)) {
      expect(resolves).toHaveLength(2);
      expect(resolves[0][0]).toBe(resolves[1][0]);
    }
    expect(rhi.gl.getError()).toBe(rhi.gl.NO_ERROR);
  });

  it("keeps screen coordinates when returning from an offset coverage tile", async () => {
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
    expect(f.engine._hardwareRenderer.gl.getError()).toBe(0);
  });

  it("flushes the previous coverage atlas before reusing it across clipped and ordinary draws", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const rhi = f.engine._hardwareRenderer;
    const { gl } = rhi;
    const finish = vi.spyOn(rhi, "finishRenderTarget");
    const outside = (size: number, hole: number, x: number) => {
      const { inner } = addTwoSpriteMask(f, f.ui, size);
      inner.mode = UIMaskMode.VisibleOutside;
      (inner.entity.transform as UITransform).size.set(hole, hole);
      inner.entity.transform.setPosition(x, 0, 0);
      return addImage(f, inner.entity, 120, 120, -x);
    };
    // The two large rings cannot share a 128×128 atlas. The smaller ring exposes all prior draws.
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
    if (rhi.canIUse(GLCapabilityType.sampleVariables)) {
      const resolves = finish.mock.calls.filter(([target]) => target?._depthFormat === TextureFormat.Stencil);
      expect(resolves).toHaveLength(rhi.canIUse(GLCapabilityType.clipCullDistance) ? 2 : 3);
      expect(resolves.every(([target]) => target === resolves[0][0])).toBe(true);
    }
    expect(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)).toBeNull();
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([true, false])("keeps MSAA mask edges stable with clip distances allowed %s", async (allowClip) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const rhi = f.engine._hardwareRenderer;
    const { gl } = rhi;
    const supports = rhi.canIUse.bind(rhi);
    const canIUse = vi.spyOn(rhi, "canIUse");
    canIUse.mockImplementation((cap) => (allowClip || cap !== GLCapabilityType.clipCullDistance) && supports(cap));
    const perSample = rhi.canIUse(GLCapabilityType.sampleVariables);
    const clip = perSample && rhi.canIUse(GLCapabilityType.clipCullDistance);
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 72);
    outer.entity.transform.setRotation(0, 0, 24);
    inner.entity.transform.setRotation(0, 0, -48);
    addImage(f, inner.entity, 120, 120);
    const blit = vi.spyOn(Blitter, "blitTexture");
    const finish = vi.spyOn(rhi, "finishRenderTarget");
    const samples = gl.getParameter(gl.SAMPLES);
    expect(samples).toBeGreaterThan(1);
    expect(gl.getParameter(gl.STENCIL_BITS)).toBe(0);
    const shared = addImage(f, inner.entity, 6, 6, 512);
    shared.color.set(0, 1, 0, 1);
    shared.setMaterial(shared.getMaterial()!.clone());
    const resolves = () => finish.mock.calls.filter(([target]) => target?._depthFormat === TextureFormat.Stencil);
    const readRed = () => {
      finish.mockClear();
      render(f);
      expect(resolves()).toHaveLength(perSample && !clip ? 1 : 0);
      if (clip) {
        const { CLIP_DISTANCE0_WEBGL } = gl.getExtension(GLCapabilityType.clipCullDistance);
        for (let i = 0; i < 8; i++) expect(gl.isEnabled(CLIP_DISTANCE0_WEBGL + i)).toBe(false);
      }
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
    expect(blit).not.toHaveBeenCalled();
    if (perSample) expect(solo.some((v) => v > 0 && v < 255)).toBe(true);
    if (perSample && !clip) {
      const [target, color, depth] = resolves()[0];
      expect([target!.antiAliasing, color, depth]).toEqual([
        samples,
        RenderBufferStoreAction.Resolve,
        RenderBufferStoreAction.Discard
      ]);
      expect(target!.getColorTexture(0)!.format).toBe(samples <= 4 ? TextureFormat.R8_UNorm : TextureFormat.R8G8_UNorm);
      expect(target!.width).toBeLessThan(128);
    }
    const nested = addMask(inner.entity, 12, 12);
    addImage(f, nested.entity, 120, 120).color.set(0, 0, 1, 1);
    finish.mockClear();
    canIUse.mockImplementation((cap) => cap !== GLCapabilityType.sampleVariables && supports(cap));
    render(f);
    expect(resolves()).toHaveLength(0);
    expect(blit).not.toHaveBeenCalled();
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
    addImage(f, f.ui, 120, 120).setMaterial(new Material(f.engine, multiplyRed));

    const right = addTwoSpriteMask(f, f.ui, 36);
    right.outer.entity.transform.setPosition(30, 0, 0);
    addImage(f, right.inner.entity, 100, 100).color.set(0, 0, 1, 1);
    addImage(f, right.inner.entity, 8, 8).color.set(0, 0, 1, 1);

    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(Array.from(pixel(f, 64, 64))).toEqual([255, 0, 0, 255]);
    expect(Array.from(pixel(f, 34, 64))).toEqual([0, 0, 0, 255]);
    expect(Array.from(pixel(f, 94, 64))).toEqual([0, 0, 255, 255]);
    expect(blit).toHaveBeenCalledTimes(antialias ? 0 : 2);
    if (!antialias) expect(blit.mock.calls[0][1]).toBe(blit.mock.calls[1][1]);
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
