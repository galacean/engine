import {
  Blitter,
  CameraClearFlags,
  Material,
  RenderBufferStoreAction,
  Shader,
  Texture2D,
  TextureFormat
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, UICanvas } from "@galacean/engine-ui";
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

  it("shares a matching multisample stencil layer only across receivers of the same clip", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { antialias: true });
    const { gl } = f.engine._hardwareRenderer;
    const { outer, inner } = addTwoSpriteMask(f, f.ui, 72);
    outer.entity.transform.setRotation(0, 0, 24);
    inner.entity.transform.setRotation(0, 0, -48);
    addImage(f, inner.entity, 120, 120);
    const blit = vi.spyOn(Blitter, "blitTexture");
    const finish = vi.spyOn(f.engine._hardwareRenderer, "finishRenderTarget");
    const samples = gl.getParameter(gl.SAMPLES);
    expect(samples).toBeGreaterThan(1);

    const shared = addImage(f, inner.entity, 120, 120);
    shared.enabled = false;
    const nested = addMask(inner.entity, 12, 12);
    addImage(f, nested.entity, 120, 120);
    render(f);
    // Each receiver has its own exact clip, although both descend from the outer mask.
    expect(blit).not.toHaveBeenCalled();

    shared.enabled = true;
    render(f);
    expect(blit).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(
      expect.objectContaining({ _depthFormat: TextureFormat.Stencil, antiAliasing: samples }),
      RenderBufferStoreAction.Resolve,
      RenderBufferStoreAction.Discard
    );
    const pixels = new Uint8Array(128 * 128 * 4);
    gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    expect(pixels.some((v, i) => i % 4 === 0 && v > 0 && v < 255)).toBe(true);
    expect(pixel(f, 64, 64)[0]).toBe(255);
    expect(pixel(f, 10, 10)[0]).toBe(0);

    shared.enabled = false;
    blit.mockClear();
    render(f);
    expect(blit).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("preserves destination color and draw order between stencil groups", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    f.engine.sceneManager.activeScene.background.solidColor.set(1, 1, 1, 1);

    const left = addTwoSpriteMask(f, f.ui, 36);
    left.outer.entity.transform.setPosition(-30, 0, 0);
    addImage(f, left.inner.entity, 100, 100).color.set(0, 1, 0, 1);

    const multiplyRed = Shader.create(`Shader "Test/OverlayMultiplyRed" {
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

    const blit = vi.spyOn(Blitter, "blitTexture");
    render(f);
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
