import {
  CameraClearFlags,
  RenderBufferDepthFormat,
  RenderTarget,
  Texture2D,
  TextureFilterMode,
  TextureFormat
} from "@galacean/engine-core";
import { Color, Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { describe, beforeAll, expect, it } from "vitest";

describe("GLRenderTarget", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    engine = await WebGLEngine.create({ canvas });
  });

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

    it("should bind non-square mip levels independently and support RenderBufferDepthFormat.Depth", () => {
      const rhi = engine._hardwareRenderer;
      const mipTex = new Texture2D(engine, 8, 2, TextureFormat.R8G8B8A8_UNorm, true, false);
      mipTex.filterMode = TextureFilterMode.Point;
      const mipRT = new RenderTarget(engine, 8, 2, mipTex, null, 1);
      mipRT.autoGenerateMipmaps = false;

      const clearColors = [new Color(1, 0, 0, 1), new Color(0, 1, 0, 1), new Color(0, 0, 1, 1), new Color(1, 1, 0, 1)];
      for (let m = 0; m < 4; m++) {
        rhi.activeRenderTarget(mipRT, new Vector4(0, 0, 1, 1), true, m);
        rhi.clearRenderTarget(engine, CameraClearFlags.Color, clearColors[m]);
      }
      for (let m = 0; m < 4; m++) {
        const mw = Math.max(1, 8 >> m);
        const mh = Math.max(1, 2 >> m);
        const buf = new Uint8Array(mw * mh * 4);
        mipTex.getPixelBuffer(0, 0, mw, mh, m, buf);
        expect([buf[0], buf[1], buf[2]]).toEqual([
          clearColors[m].r * 255,
          clearColors[m].g * 255,
          clearColors[m].b * 255
        ]);
      }

      const rboTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, true, false);
      rboTex.filterMode = TextureFilterMode.Point;
      const rboRT = new RenderTarget(engine, 16, 16, rboTex, RenderBufferDepthFormat.Depth, 1);
      rboRT.autoGenerateMipmaps = false;
      const rboColors = [new Color(0, 1, 1, 1), new Color(1, 0, 1, 1), new Color(1, 1, 0, 1)];
      for (let m = 0; m < 3; m++) {
        rhi.activeRenderTarget(rboRT, new Vector4(0, 0, 1, 1), true, m);
        expect(rhi.gl.checkFramebufferStatus(rhi.gl.FRAMEBUFFER)).toBe(rhi.gl.FRAMEBUFFER_COMPLETE);
        rhi.clearRenderTarget(engine, CameraClearFlags.All, rboColors[m]);
      }
      // Switch back to mip 0 to verify depth RBO resizes back cleanly
      rhi.activeRenderTarget(rboRT, new Vector4(0, 0, 1, 1), true, 0);
      expect(rhi.gl.checkFramebufferStatus(rhi.gl.FRAMEBUFFER)).toBe(rhi.gl.FRAMEBUFFER_COMPLETE);
      rhi.activeRenderTarget(null, new Vector4(0, 0, 1, 1), false);
      for (let m = 0; m < 3; m++) {
        const mw = 16 >> m;
        const buf = new Uint8Array(mw * mw * 4);
        rboTex.getPixelBuffer(0, 0, mw, mw, m, buf);
        expect([buf[0], buf[1], buf[2]]).toEqual([
          rboColors[m].r * 255,
          rboColors[m].g * 255,
          rboColors[m].b * 255
        ]);
      }

      expect(rhi.gl.getError()).toBe(rhi.gl.NO_ERROR);
      rboRT.destroy(true);
      rboTex.destroy(true);
      mipRT.destroy(true);
      mipTex.destroy(true);
    });
  });
});
