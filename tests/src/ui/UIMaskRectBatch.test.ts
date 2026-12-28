import { Camera, Material, RenderTarget, Texture2D, TextureFormat } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Text, UICanvas, UIMaskMode, UITransform } from "@galacean/engine-ui";
import { expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createCustomShader,
  createFixture,
  expectClick,
  pixel,
  render,
  setSpriteMask
} from "./uiMaskFixture";

it("batches Overlay images sharing a scissor and splits draws when the rectangle changes", async () => {
  const f = await createFixture();
  const gl = f.engine._hardwareRenderer.gl;
  const left = addMask(f.ui, 17, 17);
  const right = addMask(f.ui, 24, 24);
  left.entity.transform.setPosition(-32, 0, 0);
  right.entity.transform.setPosition(32, 0, 0);
  addImage(f, left.entity, 28, 56, -14);
  addImage(f, left.entity, 28, 56, 14);
  addImage(f, right.entity, 56, 56);
  const samples = () => {
    render(f);
    return [23, 40, 90, 101, 109].map((x) => pixel(f, x, 64)[0]);
  };

  const draw = vi.spyOn(gl, "drawElements");
  const scissor = vi.spyOn(gl, "scissor");
  try {
    // Pixel centers on the left and bottom edges belong to the rectangle. The other edges are exclusive.
    expect(samples()).toEqual([255, 0, 255, 255, 0]);
    expect(pixel(f, 32, 55)[0]).toBe(255);
    expect(pixel(f, 32, 72)[0]).toBe(0);
    expect(scissor).toHaveBeenCalledWith(23, 55, 17, 17);
    expect(scissor).toHaveBeenCalledWith(84, 52, 24, 24);
    expect(draw.mock.calls.map(([, count]) => count).sort((a, b) => a - b)).toEqual([6, 12]);
  } finally {
    draw.mockRestore();
    scissor.mockRestore();
  }

  const transform = right.entity.transform as UITransform;
  transform.size.x = 12;
  transform.position.x = 40;
  expect(samples()).toEqual([255, 0, 0, 255, 255]);
  right.mode = UIMaskMode.VisibleOutside;
  expect(samples()).toEqual([255, 0, 255, 0, 0]);
  right.mode = UIMaskMode.VisibleInside;
  expect(samples()).toEqual([255, 0, 0, 255, 255]);
  right.destroy();
  expect(samples()).toEqual([255, 0, 255, 255, 255]);
});

it.each([false, true])("batches through an empty Outside mask under a shared parent (stencil=%s)", async (stencil) => {
  const f = await createFixture();
  const canvas = f.ui.getComponent(UICanvas)!;
  const parent = addMask(f.ui, 80, 48);
  if (stencil) setSpriteMask(parent, f.sprite);
  addImage(f, parent.entity, 64, 64, -32);
  const hole = addMask(parent.entity, 0, 16);
  hole.mode = UIMaskMode.VisibleOutside;
  hole.entity.transform.setPosition(24, 0, 0);
  const image = addImage(f, hole.entity, 64, 64, 8);

  for (const width of [0, 16, 0]) {
    (hole.entity.transform as UITransform).size.x = width;
    render(f);
    // The parent covers [24, 104). Only the second image can have a hole at [80, 96).
    expect([20, 40, 72, 88, 100, 108].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, 255, width ? 0 : 255, 255, 0]);
    expect(canvas._batchedRenderElements.length).toBe(width ? 2 : 1);
    expectClick(f, image, 88, 64, width === 0);
  }

  hole.mode = UIMaskMode.VisibleInside;
  render(f);
  expect(pixel(f, 88, 64)[0]).toBe(0);
  expectClick(f, image, 88, 64, false);
});

it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
  "intersects nested scissors and restores the viewport for the next unmasked draw (mode=%i)",
  async (mode) => {
    const f = await createFixture(mode, { stencil: false });
    const parent = addMask(f.ui, 48, 48);
    const child = addMask(parent.entity, 48, 48);
    child.entity.transform.setPosition(20, 0, 0);
    const image = addImage(f, child.entity, 128, 128);
    // Overlap the masked image to keep the unmasked draw above it even after sorting.
    addImage(f, f.ui, 32, 8, 34).color.set(0, 1, 0, 1);

    render(f);
    // [40, 88) intersected with [60, 108).
    expect([54, 64, 84, 98].map((x) => pixel(f, x, 52)[0])).toEqual([0, 255, 255, 0]);
    expect(pixel(f, 84, 64)[1]).toBe(255);
    expect(pixel(f, 98, 64)[1]).toBe(255);
    expectClick(f, image, 64, 52, true);
    expectClick(f, image, 54, 52, false);
    expectClick(f, image, 98, 52, false);
    // The child supplies the left edge, the parent supplies the right edge.
    expectClick(f, image, 60, 52, true);
    expectClick(f, image, 88, 52, false);
    expectClick(f, image, 64, 40, mode === CanvasRenderMode.ScreenSpaceOverlay);
    expectClick(f, image, 64, 88, mode !== CanvasRenderMode.ScreenSpaceOverlay);

    (parent.entity.transform as UITransform).size.x = 32;
    render(f);
    expect(pixel(f, 84, 52)[0]).toBe(0);
    expectClick(f, image, 84, 52, false);
  }
);

it("restores static clip rectangles after a manual camera render during device loss", async () => {
  const f = await createFixture();
  const { engine } = f;
  const mask = addMask(f.ui, 16, 16);
  addImage(f, mask.entity, 48, 48);
  addImage(f, f.ui, 16, 16, 32);
  const samples = () => {
    render(f);
    return [64, 80, 96].map((x) => pixel(f, x, 64)[0]);
  };
  expect(samples()).toEqual([255, 0, 255]);

  const lost = new Promise<void>((resolve) => engine.once("devicelost", resolve));
  engine.forceLoseDevice();
  await lost;
  // Manual camera rendering also flushes the Overlay vertex buffers.
  f.ui.getComponent(UICanvas)!.camera.render();

  // WEBGL_lose_context allows restoration on a later browser task.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const restored = new Promise<void>((resolve) => engine.once("devicerestored", resolve));
  engine.forceRestoreDevice();
  await restored;
  f.sprite.texture!.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  expect(samples()).toEqual([255, 0, 255]);
});

it("scales Overlay scissors to the bound drawing buffer independently on each axis", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { stencil: false });
  const mask = addMask(f.ui, 64, 64);
  addImage(f, mask.entity, 128, 128);
  // Keep the UI at 128x128 and resize only the actual WebGL drawing buffer.
  f.canvas.width = 64;
  f.canvas.height = 96;
  render(f);
  expect([15, 16, 47, 48].map((x) => pixel(f, x, 48)[0])).toEqual([0, 255, 255, 0]);
  expect([23, 24, 71, 72].map((y) => pixel(f, 32, y)[0])).toEqual([0, 255, 255, 0]);
});

it("rejects an empty snapped rectangle until it covers a pixel center", async () => {
  const f = await createFixture();
  const mask = addMask(f.ui, 0.25, 16);
  addImage(f, mask.entity, 32, 32);
  const sample = () => {
    render(f);
    return [63, 64, 65].map((x) => pixel(f, x, 64)[0]);
  };

  expect(sample()).toEqual([0, 0, 0]);
  mask.entity.transform.setPosition(0.5, 0, 0);
  expect(sample()).toEqual([0, 255, 0]);
});

it.each([CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
  "scissors tilted images in a flipped offset perspective viewport with built-in and custom passes (mode=%i)",
  async (mode) => {
    const f = await createFixture(mode, { shaderCompiler: new ShaderCompiler() });
    const canvas = f.ui.getComponent(UICanvas)!;
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.entity.transform.setPosition(64, 64, 64);
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    canvas.distance = 64;
    const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const target = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24);
    camera.renderTarget = target;
    camera.viewport.set(0.125, 0.25, 0.5, 0.5);
    const images = [-24, 24].map((x) => {
      const mask = addMask(f.ui, 30, 26);
      mask.entity.transform.setPosition(x, 12, 0);
      const image = addImage(f, mask.entity, 80, 80);
      // Only the receiver tilts. Its clip W varies across the axis-aligned mask.
      image.entity.transform.setRotation(0, 35, 0);
      return image;
    });
    const draw = () => {
      camera.render();
      const rgba = new Uint8Array(64 * 64 * 4);
      color.getPixelBuffer(16, 32, 64, 64, 0, rgba);
      return rgba.filter((_, i) => i % 4 === 0);
    };
    try {
      const clipped = draw();
      expect(clipped.filter(Boolean)).toHaveLength(2 * 15 * 13);

      // The flipped target places the two centers at (20, 26) and (44, 26) relative to the viewport.
      expect([20, 32, 44].map((x) => clipped[26 * 64 + x])).toEqual([255, 0, 255]);
      expect(clipped[38 * 64 + 20]).toBe(0);

      const custom = createCustomShader(`Test/PerspectiveRect_${mode}`);
      camera.setReplacementShader(custom);
      expect(draw()).toEqual(clipped);
      camera.resetReplacementShader();
      expect(draw()).toEqual(clipped);

      const material = new Material(f.engine, custom);
      for (const image of images) image.setMaterial(material);
      expect(draw()).toEqual(clipped);
    } finally {
      camera.renderTarget = null;
      target.destroy(true);
      color.destroy(true);
    }
  }
);

it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
  "clips labels independently under separate scissors (mode=%i)",
  async (mode) => {
    const f = await createFixture(mode);
    const canvas = f.ui.getComponent(UICanvas)!;
    canvas.referenceResolutionPerUnit = 100;
    for (const x of [-32, 32]) {
      const mask = addMask(f.ui, 16, 64);
      mask.entity.transform.setPosition(x, 0, 0);
      const label = mask.entity.createChild("label").addComponent(Text);
      (label.entity.transform as UITransform).size.set(64, 64);
      label.text = "WW";
    }
    render(f);
    const gl = f.engine._hardwareRenderer.gl;
    const hasInk = (x: number, width: number) => {
      const data = new Uint8Array(width * 64 * 4);
      gl.readPixels(x, 32, width, 64, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data.some((v, i) => i % 4 === 0 && v > 0);
    };
    expect(hasInk(24, 16)).toBe(true);
    expect(hasInk(88, 16)).toBe(true);
    expect(hasInk(40, 48)).toBe(false);

    // The surviving label keeps its own clip when it grows and the other label disappears.
    const [first, second] = f.ui.children;
    const label = first.children[0].getComponent(Text)!;
    second.destroy();
    label.text = "WWWW";
    render(f);
    expect(hasInk(32, 8)).toBe(true);
    expect(hasInk(40, 48)).toBe(false);
  }
);
