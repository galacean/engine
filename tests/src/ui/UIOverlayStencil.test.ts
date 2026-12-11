import { Blitter, Camera, CameraClearFlags, RenderBufferStoreAction, Texture2D } from "@galacean/engine-core";
import { CanvasRenderMode, UICanvas, UITransform } from "@galacean/engine-ui";
import { describe, expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  expectVisible,
  pixel,
  render,
  setSpriteMask,
  usesUIStencil,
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
  it("uses 0 RT and 0 Blit when Overlay masks fit in Shader", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 40, 40);
    const image = addImage(f, mask.entity, 120, 120);
    const blitSpy = vi.spyOn(Blitter, "blitTexture");
    render(f);
    expect(blitSpy).not.toHaveBeenCalled();
    expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(false);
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

    // Zero-width drawing buffer does not throw and recovers on restore.
    f.canvas.width = 0;
    render(f);
    f.canvas.width = 128;
    render(f);
    expect(pixel(f, 64, 64)[1]).toBeGreaterThan(220);
  });
});
