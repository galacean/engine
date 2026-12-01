import { Blitter, Camera, RenderTarget, Texture2D, TextureFormat, WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("Blitter", () => {
  let engine: WebGLEngine;
  let color: Texture2D;
  let target: RenderTarget;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    engine._renderContext.camera = engine.sceneManager.activeScene!.createRootEntity().addComponent(Camera);
    color = new Texture2D(engine, 4, 2, TextureFormat.R8G8B8A8_UNorm, true, false);
    target = new RenderTarget(engine, 4, 2, color, null);
  });

  afterAll(() => engine.destroy());

  it("selects the source and destination mip levels independently", () => {
    const source = new Texture2D(engine, 2, 1, TextureFormat.R8G8B8A8_UNorm, true, false);
    source.setPixelBuffer(new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255]));
    source.setPixelBuffer(new Uint8Array([0, 255, 0, 255]), 1);

    Blitter.blitTexture(engine, source, target, 1);
    Blitter.blitTexture(engine, source, target, 0, undefined, undefined, undefined, undefined, 1);

    const pixel = new Uint8Array(4);
    color.getPixelBuffer(0, 0, 1, 1, 0, pixel);
    expect(Array.from(pixel)).toEqual([0, 255, 0, 255]);
    color.getPixelBuffer(0, 0, 1, 1, 1, pixel);
    expect(Array.from(pixel)).toEqual([255, 0, 0, 255]);
  });

  it.each([false, true, null])("restores flipProjection %s and clears the source texture binding", (previousFlip) => {
    const context = engine._renderContext;
    context.flipProjection = previousFlip;
    Blitter.blitTexture(engine, engine._basicResources.whiteTexture2D, previousFlip ? null : target);

    expect(context.flipProjection).toBe(previousFlip);
    expect(Blitter["_rendererShaderData"].getTexture("renderer_BlitTexture")).toBeNull();
  });
});
