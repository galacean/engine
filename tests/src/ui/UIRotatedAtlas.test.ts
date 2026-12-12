import {
  AssetType,
  Camera,
  MSAASamples,
  Sprite,
  SpriteAtlas,
  SpriteDrawMode,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer,
  Texture2D,
  TextureFilterMode,
  Vector4
} from "@galacean/engine";
import { CanvasRenderMode } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import { addImage, addMask, createFixture, pixel, render, setSpriteMask, type Fixture } from "./uiMaskFixture";

async function loadAtlas(f: Fixture, shaded = false): Promise<SpriteAtlas> {
  const page = document.createElement("canvas");
  page.width = 32;
  page.height = 16;
  const ctx = page.getContext("2d")!;
  // Draw an upright 16x8 sprite and a second copy rotated clockwise into its 8x16 packed rectangle.
  if (shaded) {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 16; x++) {
        ctx.fillStyle = `rgb(${2 * (y * 16 + x) + 1}, 0, 0)`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  } else {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 8, 4);
  }
  ctx.setTransform(0, 1, -1, 0, 24, 0);
  ctx.drawImage(page, 0, 0, 16, 8, 0, 0, 16, 8);
  const sprites = [
    { name: "upright", atlasRegion: { x: 0, y: 0, w: 16, h: 8 } },
    { name: "rotated", atlasRotated: true, atlasRegion: { x: 16, y: 0, w: 8, h: 16 } }
  ];
  const json = JSON.stringify({
    filterMode: TextureFilterMode.Point,
    mipmap: false,
    atlasItems: [{ img: page.toDataURL(), sprites }]
  });
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  try {
    return await f.engine.resourceManager.load<SpriteAtlas>({ url, type: AssetType.SpriteAtlas });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function corners(f: Fixture): number[] {
  render(f);
  return [pixel(f, 48, 80)[0], pixel(f, 80, 80)[0], pixel(f, 48, 48)[0], pixel(f, 80, 48)[0]];
}

it("restores clockwise atlas sprites for sprite assemblers, Image and SpriteMask", async () => {
  const f = await createFixture();
  const atlas = await loadAtlas(f);
  const sprite = atlas.getSprite("rotated")!;
  const upright = atlas.getSprite("upright")!;
  expect(sprite.width).toBe(upright.width);
  expect(sprite.height).toBe(upright.height);
  expect(sprite.width).toBe(2 * sprite.height);

  const renderer = f.root.createChild("sprite").addComponent(SpriteRenderer);
  renderer.entity.transform.setPosition(64, 64, 0);
  renderer.width = renderer.height = 64;
  sprite.width = sprite.height = 64;
  sprite.border.set(0.125, 0.125, 0.125, 0.125);
  renderer.sprite = sprite;
  const image = addImage(f, f.ui, 64, 64);
  image.sprite = sprite;
  const expected = [255, 0, 0, 0];
  for (const mode of [SpriteDrawMode.Simple, SpriteDrawMode.Sliced, SpriteDrawMode.Tiled]) {
    image.enabled = false;
    renderer.enabled = true;
    renderer.drawMode = mode;
    expect(corners(f)).toEqual(expected);
    renderer.enabled = false;
    image.enabled = true;
    image.drawMode = mode;
    expect(corners(f)).toEqual(expected);
  }

  // Both source dimensions are overridden. Tiled divisions must still refresh when only UV orientation changes.
  sprite.atlasRotated = false;
  expect(corners(f)).toEqual([0, 255, 0, 0]);
  sprite.atlasRotated = true;
  expect(corners(f)).toEqual(expected);

  image.enabled = false;
  renderer.enabled = true;
  renderer.drawMode = SpriteDrawMode.Simple;
  renderer.sprite = f.sprite;
  renderer.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  const mask = f.root.createChild("mask").addComponent(SpriteMask);
  mask.entity.transform.setPosition(64, 64, 0);
  mask.width = mask.height = 64;
  mask.sprite = sprite;
  expect(corners(f)).toEqual(expected);
  sprite.atlasRotated = false;
  expect(corners(f)).toEqual([0, 255, 0, 0]);
});

it.each([false, true])(
  "restores cropped atlas pixels in compact and deep masks (screen stencil=%s)",
  async (existingStencil) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingStencil });
    const atlas = await loadAtlas(f);
    const sprite = atlas.getSprite("rotated")!;
    // The source's left half contains a white top half and a transparent bottom half.
    sprite.region.set(0, 0, 0.5, 1);
    const outer = setSpriteMask(addMask(f.ui, 100, 100), f.sprite);
    const inner = setSpriteMask(addMask(outer.entity, 64, 64), sprite);
    addImage(f, inner.entity, 80, 80);
    outer.enabled = false;
    expect(corners(f)).toEqual([255, 255, 0, 0]);
    // Two sprite planes use stencil on the private overlay target, or extended shader clipping when main stencil is reserved.
    outer.enabled = true;
    expect(corners(f)).toEqual([255, 255, 0, 0]);

    sprite.region.set(0, 0, 1, 1);
    sprite.atlasRegionOffset = new Vector4(0.25, 0.25, 0, 0);
    render(f);
    expect(pixel(f, 50, 70)[0]).toBe(255);
    expect(pixel(f, 40, 70)[0]).toBe(0); // left trim
    expect(pixel(f, 50, 86)[0]).toBe(0); // top trim
    expect(pixel(f, 82, 70)[0]).toBe(0); // transparent part of the packed page
  }
);

it("keeps point-filtered alpha texel boundaries in place when a covering ancestor selects Stencil", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { existingStencil: true, existingDepth: true });
  f.root.findByName("camera")!.getComponent(Camera)!.msaaSamples = MSAASamples.None;
  const texture = new Texture2D(f.engine, 4, 1);
  texture.filterMode = TextureFilterMode.Point;
  const texels = new Uint8Array(16).fill(255);
  texels[3] = texels[11] = 0;
  texture.setPixelBuffer(texels);
  const pattern = new Sprite(f.engine, texture);
  const cover = setSpriteMask(addMask(f.ui, 2000, 2000), f.sprite);
  const mask = setSpriteMask(addMask(cover.entity, 82, 82), pattern);
  addImage(f, mask.entity, 2400, 2400);
  for (const rotated of [false, true]) {
    pattern.atlasRotated = rotated;
    const offset = rotated ? 0 : 0.001;
    mask.entity.transform.setPosition(offset, offset, 0);
    const samples = (stencil: boolean) => {
      cover.enabled = stencil;
      render(f);
      // Cross both alpha transitions at pixel centers, with opaque and transparent controls between them.
      return [40, 43, 60, 84, 90].map((i) => (rotated ? pixel(f, 64, i) : pixel(f, i, 64))[0]);
    };
    const shader = samples(false);
    expect(new Set(shader).size).toBe(2);
    expect(samples(true)).toEqual(shader);
  }
});

it("keeps asymmetric slice borders and partial repeat tiles aligned across atlas orientation changes", async () => {
  const f = await createFixture();
  const atlas = await loadAtlas(f, true);
  const upright = atlas.getSprite("upright")!;
  const rotated = atlas.getSprite("rotated")!;
  for (const sprite of [upright, rotated]) {
    sprite.width = 32;
    sprite.height = 16;
    sprite.border.set(2 / 16, 1 / 8, 3 / 16, 2 / 8);
  }
  const renderer = f.root.createChild("world").addComponent(SpriteRenderer);
  renderer.entity.transform.setPosition(64, 64, 0);
  renderer.width = 70;
  renderer.height = 42;
  const image = addImage(f, f.ui, 70, 42);
  const gl = f.engine._hardwareRenderer.gl;
  const capture = () => {
    render(f);
    const rgba = new Uint8Array(70 * 42 * 4);
    gl.readPixels(29, 43, 70, 42, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return rgba.filter((_, i) => i % 4 === 0);
  };
  for (const draw of [renderer, image]) {
    renderer.enabled = draw === renderer;
    image.enabled = draw === image;
    for (const mode of [SpriteDrawMode.Sliced, SpriteDrawMode.Tiled]) {
      draw.drawMode = mode;
      draw.sprite = upright;
      const expected = capture();
      expect(new Set(expected).size).toBeGreaterThan(60);
      // Tiled draws a 60x36 center with 22x10 repeat cells and a partial tile on each axis.
      draw.sprite = rotated;
      expect(capture()).toEqual(expected);
      rotated.atlasRotated = false;
      expect(capture()).not.toEqual(expected);
      rotated.atlasRotated = true;
      expect(capture()).toEqual(expected);
    }
  }
});
