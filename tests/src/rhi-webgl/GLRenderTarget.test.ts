import { RenderTarget, Texture2D, TextureFormat } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { Vector4 } from "@galacean/engine-math";
import { describe, beforeAll, expect, it } from "vitest";

describe("GLRenderTarget", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    engine = await WebGLEngine.create({ canvas });
  });

  it("preserves integer viewport edges after normalization", () => {
    const texture = new Texture2D(engine, 100, 100);
    const target = new RenderTarget(engine, 100, 100, texture, null);
    const viewport = new Vector4(29 / 100, 0, 0.5, 1);
    const device = engine._hardwareRenderer;
    device.activeRenderTarget(target, viewport, false);
    const pixels = Array.from(device.gl.getParameter(device.gl.VIEWPORT));
    const { x, y, z, w } = device.currentViewport;
    device.activeRenderTarget(null, new Vector4(0, 0, 1, 1), false);
    target.destroy();
    texture.destroy();

    expect(pixels).toEqual([29, 0, 50, 100]);
    expect([x, y, z, w]).toEqual(pixels);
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
  });
});
