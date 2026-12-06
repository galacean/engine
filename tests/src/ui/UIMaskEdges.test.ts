import { Camera, MSAASamples, Sprite, Texture2D } from "@galacean/engine-core";
import { CanvasRenderMode, UICanvas, UITransform } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  pixel,
  render,
  setSpriteMask,
  usesUIStencil
} from "./uiMaskFixture";

for (const mode of [CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.WorldSpace]) {
  it.each([0, 90, 180, 45])("partitions a shared edge rotated by %i degrees in canvas mode " + mode, async (angle) => {
    const f = await createFixture(mode);
    f.root.findByName("camera")!.getComponent(Camera)!.msaaSamples = MSAASamples.None;
    const canvas = f.ui.getComponent(UICanvas)!;
    const parent = addMask(f.ui, 512, 512);
    parent.entity.transform.setPosition(0.5, 0.5, 0);
    parent.entity.transform.setRotation(0, 0, angle);
    const full = addMask(parent.entity, 512, 512);
    setSpriteMask(parent, f.sprite);
    setSpriteMask(full, f.sprite);
    const tiles = [-16, 16].map((x, index) => {
      const mask = addMask(full.entity, 32, 80);
      mask.entity.transform.setPosition(x, 0, 0);
      mask.entity.transform.setScale(index ? -1 : 1, 1, 1);
      const image = addImage(f, mask.entity, 120, 120);
      image.color.set(1 - index, index, 0, 1);
      return image;
    });
    const materials = tiles.map((tile) => tile.getMaterial()!.clone());
    const secondTexture = new Texture2D(f.engine, 1, 1);
    secondTexture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
    const sprites = [f.sprite, new Sprite(f.engine, secondTexture)];
    const owner = angle === 180 || (angle === 90 && mode === CanvasRenderMode.WorldSpace) ? 0 : 1;
    for (const stencil of [true, false]) {
      parent.enabled = full.enabled = stencil;
      for (const ids of ["material", "texture"]) {
        for (const reverse of [false, true]) {
          tiles.forEach((tile, i) => {
            const order = reverse ? 1 - i : i;
            tile.setMaterial(materials[ids === "material" ? order : 0]);
            tile.sprite = sprites[ids === "texture" ? order : 0];
          });
          // Exercise unequal spans with the same shared edge when sorting by texture.
          const farMask = tiles[1].entity.parent!;
          (farMask.transform as UITransform).size.x = ids === "texture" ? 48 : 32;
          farMask.transform.position.x = (farMask.transform as UITransform).size.x / 2;
          // Isolate each tile so a gap or double coverage cannot hide behind draw order.
          const covered = tiles.map((tile, i) => {
            tiles[1 - i].enabled = false;
            tile.enabled = true;
            render(f);
            return pixel(f, 64, 64)[i] === 255;
          });
          expect(covered.filter(Boolean), `stencil=${stencil}, ids=${ids}, reverse=${reverse}`).toHaveLength(1);
          expect(covered.indexOf(true)).toBe(owner);
          for (const tile of tiles) tile.enabled = true;
          render(f);
          expect(canvas._renderElements.every((element) => usesUIStencil(element) === stencil)).toBe(true);
          expect(canvas._batchedRenderElements).toHaveLength(2);
          if (angle === 0) {
            expect(canvas._renderElements.map((e) => e.component)).toEqual(reverse ? [tiles[1], tiles[0]] : tiles);
          }
          expect(pixel(f, 64, 64)[owner]).toBe(255);
          expectClick(f, tiles[owner], 64.5, 64.5, true);
        }
      }
    }
  });
}

it("preserves a subpixel edge and pointer coverage across a wide overlay", async () => {
  const f = await createFixture();
  const canvas = f.ui.getComponent(UICanvas)!;
  const width = 6016;
  f.engine.canvas.setResolution(width, 128);
  f.canvas.style.width = width + "px";
  canvas.referenceResolution.set(width, 128);
  const outer = addMask(f.ui, 256, 128);
  const inner = addMask(outer.entity, 256, 128);
  setSpriteMask(outer, f.sprite);
  setSpriteMask(inner, f.sprite);
  const rect = addMask(inner.entity, 128, 96);
  const image = addImage(f, rect.entity, 192, 120);
  for (const x of [300, 5800]) {
    outer.entity.transform.position.x = x + 0.5 + 5 / 2048 - 64 - width / 2;
    for (const stencil of [false, true]) {
      outer.enabled = inner.enabled = stencil;
      render(f);
      expect(usesUIStencil(canvas._renderElements[0])).toBe(stencil);
      expect.soft(pixel(f, x, 64)[0], `x=${x}, stencil=${stencil}`).toBe(255);
      expect(pixel(f, x + 1, 64)[0]).toBe(0);
      expectClick(f, image, x + 0.5, 64.5, true);
      expectClick(f, image, x + 1.5, 64.5, false);
    }
  }
});
