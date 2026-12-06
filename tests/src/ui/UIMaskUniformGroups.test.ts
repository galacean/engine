import { Sprite, Texture2D } from "@galacean/engine-core";
import { Matrix, Vector4 } from "@galacean/engine-math";
import { CanvasRenderMode, UICanvas } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import { addImage, addMask, createFixture, pixel, render, setSpriteMask, usesUIStencil } from "./uiMaskFixture";

it("uploads stencil sprite uniforms shared with an unrelated material", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const outer = addMask(f.ui, 64, 96);
  setSpriteMask(outer, f.sprite);
  const inner = addMask(outer.entity, 96, 64);
  const texture = new Texture2D(f.engine, 2, 1);
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 0]));
  setSpriteMask(inner, new Sprite(f.engine, texture));
  const image = addImage(f, inner.entity, 128, 128);
  const unrelated = image.getMaterial()!.clone().shaderData;
  unrelated.setMatrix("renderElement_MaskMVP", new Matrix());
  unrelated.setVector4("renderElement_MaskUV", new Vector4());
  unrelated.setVector4("renderElement_MaskSampling", new Vector4());
  unrelated.setTexture("renderElement_MaskTexture", f.sprite.texture);
  render(f);
  expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(true);
  expect([24, 44, 84].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, 0]);
});
