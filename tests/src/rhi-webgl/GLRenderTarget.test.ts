import { RenderTarget, Texture2D, TextureFormat } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { describe, beforeAll, expect, it, vi } from "vitest";

describe("GLRenderTarget", () => {
  let engine: WebGLEngine;
  let gl: WebGL2RenderingContext;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    engine = await WebGLEngine.create({ canvas });
    gl = (engine._hardwareRenderer as any).gl as WebGL2RenderingContext;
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
      colorTexture.destroy();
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
      colorTexture.destroy();
    });
  });

  describe("static per-mip framebuffer caching", () => {
    it("caches FBOs per mip level without re-attaching and supports depth-less render targets", () => {
      const colorTexture = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, true, false);
      const renderTarget = new RenderTarget(engine, 16, 16, colorTexture);
      const glRenderTarget = (renderTarget as any)._platformRenderTarget;

      const attachSpy = vi.spyOn(gl, "framebufferTexture2D");
      const deleteFbSpy = vi.spyOn(gl, "deleteFramebuffer");
      try {
        // First cycle: mip 0 already built in constructor; mip 1 and mip 2 lazily created once.
        glRenderTarget.activeRenderTarget(0);
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
        expect(attachSpy).toHaveBeenCalledTimes(0);

        glRenderTarget.activeRenderTarget(1);
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
        expect(attachSpy).toHaveBeenCalledTimes(1);

        glRenderTarget.activeRenderTarget(2);
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
        expect(attachSpy).toHaveBeenCalledTimes(2);

        // Second cycle: pure FBO bind, zero re-attachments.
        attachSpy.mockClear();
        glRenderTarget.activeRenderTarget(0);
        glRenderTarget.activeRenderTarget(1);
        glRenderTarget.activeRenderTarget(2);
        expect(attachSpy).toHaveBeenCalledTimes(0);

        // Destroy cleans up all 3 cached FBOs (mip 0, 1, 2).
        renderTarget.destroy();
        expect(deleteFbSpy).toHaveBeenCalledTimes(3);
      } finally {
        attachSpy.mockRestore();
        deleteFbSpy.mockRestore();
        colorTexture.destroy();
      }
    });

    it("caches per-mip depth renderbuffers without reallocating on mip switch", () => {
      const colorTexture = new Texture2D(engine, 16, 8, TextureFormat.R8G8B8A8_UNorm, true, false);
      const renderTarget = new RenderTarget(engine, 16, 8, colorTexture, TextureFormat.Depth16, 1);
      const glRenderTarget = (renderTarget as any)._platformRenderTarget;

      const storageSpy = vi.spyOn(gl, "renderbufferStorage");
      const deleteRboSpy = vi.spyOn(gl, "deleteRenderbuffer");
      try {
        // First visit to mip 1 allocates its 8x4 depth RBO once.
        glRenderTarget.activeRenderTarget(1);
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
        expect(storageSpy).toHaveBeenCalledTimes(1);

        // Switching back and forth never reallocates depth RBOs.
        storageSpy.mockClear();
        glRenderTarget.activeRenderTarget(0);
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
        glRenderTarget.activeRenderTarget(1);
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);
        expect(storageSpy).toHaveBeenCalledTimes(0);

        renderTarget.destroy();
        expect(deleteRboSpy).toHaveBeenCalledTimes(2);
      } finally {
        storageSpy.mockRestore();
        deleteRboSpy.mockRestore();
        colorTexture.destroy();
      }
    });

    it("attaches all MRT color textures to the requested mip level", () => {
      const texA = new Texture2D(engine, 8, 4, TextureFormat.R8G8B8A8_UNorm, true, false);
      const texB = new Texture2D(engine, 8, 4, TextureFormat.R8G8B8A8_UNorm, true, false);
      const fill = (w: number, h: number, r: number, g: number, b: number) => {
        const buf = new Uint8Array(w * h * 4);
        for (let i = 0; i < buf.length; i += 4) {
          buf[i] = r;
          buf[i + 1] = g;
          buf[i + 2] = b;
          buf[i + 3] = 255;
        }
        return buf;
      };
      texA.setPixelBuffer(fill(8, 4, 0, 0, 255), 0);
      texB.setPixelBuffer(fill(8, 4, 255, 255, 0), 0);

      const rt = new RenderTarget(engine, 8, 4, [texA, texB]);
      const glRT = (rt as any)._platformRenderTarget;

      glRT.activeRenderTarget(2); // 2x1
      expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE);

      gl.disable(gl.SCISSOR_TEST);
      gl.clearBufferfv(gl.COLOR, 0, new Float32Array([1, 0, 0, 1]));
      gl.clearBufferfv(gl.COLOR, 1, new Float32Array([0, 1, 0, 1]));

      const aMip0 = new Uint8Array(4);
      const bMip0 = new Uint8Array(4);
      const aMip2 = new Uint8Array(4);
      const bMip2 = new Uint8Array(4);
      texA.getPixelBuffer(0, 0, 1, 1, 0, aMip0);
      texB.getPixelBuffer(0, 0, 1, 1, 0, bMip0);
      texA.getPixelBuffer(0, 0, 1, 1, 2, aMip2);
      texB.getPixelBuffer(0, 0, 1, 1, 2, bMip2);

      expect(Array.from(aMip0)).toEqual([0, 0, 255, 255]);
      expect(Array.from(bMip0)).toEqual([255, 255, 0, 255]);
      expect(Array.from(aMip2)).toEqual([255, 0, 0, 255]);
      expect(Array.from(bMip2)).toEqual([0, 255, 0, 255]);

      rt.destroy();
      texA.destroy();
      texB.destroy();
    });
  });
});
