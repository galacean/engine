import {
  AssetType,
  Camera,
  Sprite,
  SpriteAtlas,
  SpriteDrawMode,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer,
  Texture2D,
  TextureFilterMode,
  WebGLEngine
} from "@galacean/engine";
import { CanvasRenderMode, Image, UICanvas, UITransform } from "@galacean/engine-ui";
import { afterEach, expect, it } from "vitest";

let engine: WebGLEngine;
afterEach(() => engine.destroy());

async function setup(width: number, height: number, shaded = false) {
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  engine.canvas.setResolution(128, 128);
  const scene = engine.sceneManager.activeScene;
  scene.background.solidColor.set(0, 0, 0, 1);
  const root = scene.createRootEntity("root");
  const camera = root.createChild().addComponent(Camera);
  camera.entity.transform.setPosition(64, 64, 10);
  camera.isOrthographic = true;
  camera.orthographicSize = 64;
  const renderer = root.createChild().addComponent(SpriteRenderer);
  renderer.entity.transform.setPosition(64, 64, 0);
  renderer.width = width;
  renderer.height = height;
  const canvas = root.createChild().addComponent(UICanvas);
  canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  canvas.referenceResolution.set(128, 128);
  canvas.referenceResolutionPerUnit = 1;
  const image = canvas.entity.createChild().addComponent(Image);
  (image.entity.transform as UITransform).size.set(width, height);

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
    const atlas = await engine.resourceManager.load<SpriteAtlas>({ url, type: AssetType.SpriteAtlas });
    return { root, renderer, image, upright: atlas.getSprite("upright")!, rotated: atlas.getSprite("rotated")! };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function corners(): number[] {
  engine.update();
  const gl = engine._hardwareRenderer.gl;
  const pixel = new Uint8Array(4);
  return [
    [48, 80],
    [80, 80],
    [48, 48],
    [80, 48]
  ].map(([x, y]) => {
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return pixel[0];
  });
}

it("restores clockwise atlas sprites for SpriteRenderer, Image and SpriteMask", async () => {
  const { root, renderer, image, rotated: sprite, upright } = await setup(64, 64);
  expect(sprite.width).toBe(upright.width);
  expect(sprite.height).toBe(upright.height);
  expect(sprite.width).toBe(2 * sprite.height);
  sprite.atlasRotated = false;
  expect(sprite.width).toBe(upright.height);
  expect(sprite.height).toBe(upright.width);
  sprite.atlasRotated = true;

  sprite.width = sprite.height = 64;
  sprite.border.set(0.125, 0.125, 0.125, 0.125);
  renderer.sprite = sprite;
  image.sprite = sprite;
  const expected = [255, 0, 0, 0];
  for (const mode of [SpriteDrawMode.Simple, SpriteDrawMode.Sliced, SpriteDrawMode.Tiled]) {
    image.enabled = false;
    renderer.enabled = true;
    renderer.drawMode = mode;
    expect(corners()).toEqual(expected);
    renderer.enabled = false;
    image.enabled = true;
    image.drawMode = mode;
    expect(corners()).toEqual(expected);
  }

  // Both source dimensions are overridden. Tiled divisions must still refresh when only UV orientation changes.
  sprite.atlasRotated = false;
  expect(corners()).toEqual([0, 255, 0, 0]);
  sprite.atlasRotated = true;
  expect(corners()).toEqual(expected);

  image.drawMode = SpriteDrawMode.Simple;
  sprite.region.set(0, 0, 0.5, 1);
  expect(corners()).toEqual([255, 255, 0, 0]);
  sprite.region.set(0, 0, 1, 1);
  image.enabled = false;
  renderer.enabled = true;
  renderer.drawMode = SpriteDrawMode.Simple;
  const white = new Texture2D(engine, 1, 1);
  white.setPixelBuffer(new Uint8Array(4).fill(255));
  renderer.sprite = new Sprite(engine, white);
  renderer.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  const mask = root.createChild("mask").addComponent(SpriteMask);
  mask.entity.transform.setPosition(64, 64, 0);
  mask.width = mask.height = 64;
  mask.sprite = sprite;
  expect(corners()).toEqual(expected);
  sprite.atlasRotated = false;
  expect(corners()).toEqual([0, 255, 0, 0]);
});

it("keeps asymmetric slice borders and partial repeat tiles aligned across atlas orientation changes", async () => {
  // Keep pixel centers off nearest-filter texel boundaries when comparing opposite sampling directions.
  const { renderer, image, upright, rotated } = await setup(70, 48, true);
  for (const sprite of [upright, rotated]) {
    sprite.width = 32;
    sprite.height = 16;
    sprite.border.set(2 / 16, 1 / 8, 3 / 16, 2 / 8);
  }
  const gl = engine._hardwareRenderer.gl;
  const capture = () => {
    engine.update();
    const rgba = new Uint8Array(70 * 48 * 4);
    gl.readPixels(29, 40, 70, 48, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return rgba.filter((_, i) => i % 4 === 0);
  };
  for (const draw of [renderer, image]) {
    renderer.enabled = draw === renderer;
    image.enabled = draw === image;
    for (const mode of [SpriteDrawMode.Simple, SpriteDrawMode.Sliced, SpriteDrawMode.Tiled]) {
      draw.drawMode = mode;
      draw.sprite = upright;
      const expected = capture();
      expect(new Set(expected).size).toBeGreaterThan(60);
      // Tiled draws a 60x42 center with 22x10 repeat cells and a partial tile on each axis.
      draw.sprite = rotated;
      expect(capture()).toEqual(expected);
      rotated.atlasRotated = false;
      expect(capture()).not.toEqual(expected);
      rotated.atlasRotated = true;
      expect(capture()).toEqual(expected);
    }
  }
});
