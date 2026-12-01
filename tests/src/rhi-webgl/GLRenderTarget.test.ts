import {
  RenderBufferDepthFormat,
  RenderTarget,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFormat
} from "@galacean/engine-core";
import { Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("GLRenderTarget", () => {
  let engine: WebGLEngine;
  const viewport = new Vector4(0, 0, 1, 1);

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 2;
    engine = await WebGLEngine.create({ canvas });
  });

  afterAll(() => engine.destroy());

  describe("lifecycle", () => {
    it("should create and destroy non-MSAA render target", () => {
      const colorTexture = new Texture2D(engine, 512, 512);
      const renderTarget = new RenderTarget(engine, 512, 512, colorTexture, TextureFormat.Depth16, 1);

      // @ts-ignore
      const glRenderTarget = renderTarget._platformRenderTarget as any;

      expect(() => {
        glRenderTarget.activeRenderTarget(0);
        glRenderTarget.blitRenderTarget();
      }).not.toThrow();

      renderTarget.destroy();
    });

    it("should create and destroy MSAA render target", () => {
      const colorTexture = new Texture2D(engine, 512, 512);
      const renderTarget = new RenderTarget(engine, 512, 512, colorTexture, TextureFormat.Depth16, 4);

      // @ts-ignore
      const glRenderTarget = renderTarget._platformRenderTarget as any;

      expect(() => {
        glRenderTarget.activeRenderTarget(0);
        glRenderTarget.blitRenderTarget();
      }).not.toThrow();

      renderTarget.destroy();
    });
  });

  it("writes each color attachment at the selected mip and preserves both base images", () => {
    const rhi = engine._hardwareRenderer;
    const gl = rhi.gl;
    const color0 = new Texture2D(engine, 8, 2, TextureFormat.R8G8B8A8_UNorm, true, false);
    const color1 = new Texture2D(engine, 8, 2, TextureFormat.R8G8B8A8_UNorm, true, false);
    const target = new RenderTarget(engine, 8, 2, [color0, color1], null);

    rhi.activeRenderTarget(target, viewport, true, 0);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 1, 1]);
    gl.clearBufferfv(gl.COLOR, 1, [1, 1, 0, 1]);

    rhi.activeRenderTarget(target, viewport, true, 2);
    expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
    expect(Array.from(gl.getParameter(gl.VIEWPORT))).toEqual([0, 0, 2, 1]);
    expect(Array.from(gl.getParameter(gl.SCISSOR_BOX))).toEqual([0, 0, 2, 1]);
    gl.clearBufferfv(gl.COLOR, 0, [1, 0, 0, 1]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 1, 0, 1]);

    function expectMipColor(texture: Texture2D, level: number, width: number, height: number, rgba: number[]) {
      const pixels = new Uint8Array(width * height * 4);
      texture.getPixelBuffer(0, 0, width, height, level, pixels);
      for (let i = 0; i < pixels.length; i += 4) {
        expect(Array.from(pixels.subarray(i, i + 4))).toEqual(rgba);
      }
    }
    expectMipColor(color0, 2, 2, 1, [255, 0, 0, 255]);
    expectMipColor(color1, 2, 2, 1, [0, 255, 0, 255]);
    expectMipColor(color0, 0, 8, 2, [0, 0, 255, 255]);
    expectMipColor(color1, 0, 8, 2, [255, 255, 0, 255]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("resizes the attached depth renderbuffer when switching from mip 0 to 1 and back", () => {
    const rhi = engine._hardwareRenderer;
    const gl = rhi.gl;
    const texture = new Texture2D(engine, 1, 8);
    const target = new RenderTarget(engine, 1, 8, texture, RenderBufferDepthFormat.Depth);

    for (const [level, height] of [
      [0, 8],
      [1, 4],
      [undefined, 8]
    ] as const) {
      rhi.activeRenderTarget(target, viewport, true, level);
      expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
      const depthBuffer = gl.getFramebufferAttachmentParameter(
        gl.FRAMEBUFFER,
        gl.DEPTH_ATTACHMENT,
        gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME
      );
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
      expect(gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_WIDTH)).toBe(1);
      expect(gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_HEIGHT)).toBe(height);
      expect(Array.from(gl.getParameter(gl.VIEWPORT))).toEqual([0, 0, 1, height]);
      expect(Array.from(gl.getParameter(gl.SCISSOR_BOX))).toEqual([0, 0, 1, height]);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("clips a mip clear when its viewport matches the full canvas viewport", () => {
    const rhi = engine._hardwareRenderer;
    const gl = rhi.gl;
    const color = new Texture2D(engine, 8, 8, TextureFormat.R8G8B8A8_UNorm, true, false);
    const target = new RenderTarget(engine, 8, 8, color, null);

    rhi.activeRenderTarget(target, viewport, true, 1);
    gl.clearBufferfv(gl.COLOR, 0, [1, 0, 0, 1]);
    rhi.activeRenderTarget(null, viewport, false);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);

    // The same 2x2 box covers the canvas and only one quarter of the 4x4 mip.
    rhi.activeRenderTarget(target, new Vector4(0, 0, 0.5, 0.5), true, 1);
    gl.clearBufferfv(gl.COLOR, 0, [0, 1, 0, 1]);
    const pixel = new Uint8Array(4);
    color.getPixelBuffer(1, 1, 1, 1, 1, pixel);
    expect(Array.from(pixel)).toEqual([0, 255, 0, 255]);
    color.getPixelBuffer(2, 2, 1, 1, 1, pixel);
    expect(Array.from(pixel)).toEqual([255, 0, 0, 255]);

    rhi.activeRenderTarget(null, viewport, false);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("preserves multisample pixels outside a smaller mip during a full-viewport clear", () => {
    const rhi = engine._hardwareRenderer;
    const gl = rhi.gl;
    const color = new Texture2D(engine, 4, 4, TextureFormat.R8G8B8A8_UNorm, true, false);
    const target = new RenderTarget(engine, 4, 4, color, null, 4);

    rhi.activeRenderTarget(target, viewport, true, 0);
    gl.clearBufferfv(gl.COLOR, 0, [1, 0, 0, 1]);
    rhi.activeRenderTarget(target, viewport, true, 1);
    gl.clearBufferfv(gl.COLOR, 0, [0, 1, 0, 1]);
    target._blitRenderTarget();
    rhi.activeRenderTarget(target, viewport, true, 0);
    target._blitRenderTarget();

    const pixel = new Uint8Array(4);
    color.getPixelBuffer(1, 1, 1, 1, 1, pixel);
    expect(Array.from(pixel)).toEqual([0, 255, 0, 255]);
    color.getPixelBuffer(3, 3, 1, 1, 0, pixel);
    expect(Array.from(pixel)).toEqual([255, 0, 0, 255]);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("selects a single cube color face and keeps the depth texture on the same mip", () => {
    const rhi = engine._hardwareRenderer;
    const gl = rhi.gl;
    const color = new TextureCube(engine, 4);
    const depth = new Texture2D(engine, 4, 4, TextureFormat.Depth16);
    const target = new RenderTarget(engine, 4, 4, color, depth);

    for (const [level, face] of [
      [0, undefined],
      [0, TextureCubeFace.NegativeZ],
      [1, TextureCubeFace.NegativeZ]
    ] as const) {
      rhi.activeRenderTarget(target, viewport, false, level, face);
      const boundFace = gl.getFramebufferAttachmentParameter(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE
      );
      expect(boundFace).toBe(gl.TEXTURE_CUBE_MAP_POSITIVE_X + (face ?? TextureCubeFace.PositiveX));
      for (const attachment of [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]) {
        expect(
          gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, attachment, gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL)
        ).toBe(level);
      }
      expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
