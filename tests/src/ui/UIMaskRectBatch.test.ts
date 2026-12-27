import { Camera, Material, RenderTarget, ShaderMacro, Texture2D, TextureFormat } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Text, UICanvas, UIMaskMode, UITransform } from "@galacean/engine-ui";
import { expect, it, vi } from "vitest";
import { addImage, addMask, createCustomShader, createFixture, pixel, render } from "./uiMaskFixture";

it("batches Overlay images across rectangles and updates only the affected clip", async () => {
  const f = await createFixture();
  const canvas = f.ui.getComponent(UICanvas)!;
  const left = addMask(f.ui, 17, 17);
  const right = addMask(f.ui, 24, 24);
  left.entity.transform.setPosition(-32, 0, 0);
  right.entity.transform.setPosition(32, 0, 0);
  addImage(f, left.entity, 56, 56);
  addImage(f, right.entity, 56, 56);
  const samples = () => {
    render(f);
    return [23, 40, 90, 101, 109].map((x) => pixel(f, x, 64)[0]);
  };

  // Pixel centers on the left and bottom edges belong to the rectangle. The other edges are exclusive.
  expect(samples()).toEqual([255, 0, 255, 255, 0]);
  expect(canvas._batchedRenderElements).toHaveLength(1);
  expect(pixel(f, 32, 55)[0]).toBe(255);
  expect(pixel(f, 32, 72)[0]).toBe(0);

  const buffer = canvas._batchedRenderElements[0].primitive.vertexBufferBindings[1]!.buffer;
  const upload = vi.spyOn(buffer, "setData");
  render(f);
  expect(upload).not.toHaveBeenCalled();
  const transform = right.entity.transform as UITransform;
  transform.size.x = 12;
  transform.position.x = 40;
  expect(samples()).toEqual([255, 0, 0, 255, 255]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][3]).toBe(4 * 4);
  upload.mockRestore();
  right.mode = UIMaskMode.VisibleOutside;
  expect(samples()).toEqual([255, 0, 255, 0, 0]);
  expect(canvas._batchedRenderElements).toHaveLength(2);
  right.mode = UIMaskMode.VisibleInside;
  expect(samples()).toEqual([255, 0, 0, 255, 255]);
  expect(canvas._batchedRenderElements).toHaveLength(1);
  right.destroy();
  expect(samples()).toEqual([255, 0, 255, 255, 255]);
});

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

it("rejects an empty snapped rectangle until it covers a pixel center", async () => {
  const f = await createFixture();
  const mask = addMask(f.ui, 0.25, 16);
  const image = addImage(f, mask.entity, 32, 32);
  const sample = () => {
    render(f);
    expect(image._globalShaderMacro.isEnable(ShaderMacro.getByName("RENDERER_UI_RECT_MASK"))).toBe(true);
    return [63, 64, 65].map((x) => pixel(f, x, 64)[0]);
  };

  expect(sample()).toEqual([0, 0, 0]);
  mask.entity.transform.setPosition(0.5, 0, 0);
  expect(sample()).toEqual([0, 255, 0]);
});

it.each([CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
  "matches uniform clipping for tilted images in an offset perspective viewport (mode=%i)",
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
      expect(canvas._batchedRenderElements).toHaveLength(1);
      const macro = ShaderMacro.getByName("RENDERER_UI_RECT_MASK");
      for (const image of images) expect(image._globalShaderMacro.isEnable(macro)).toBe(true);

      const custom = createCustomShader(`Test/PerspectiveRect_${mode}`, true);
      camera.setReplacementShader(custom);
      expect(draw()).toEqual(clipped);
      expect(canvas._batchedRenderElements).toHaveLength(2);
      for (const image of images) expect(image._globalShaderMacro.isEnable(macro)).toBe(false);
      camera.resetReplacementShader();
      expect(draw()).toEqual(clipped);
      expect(canvas._batchedRenderElements).toHaveLength(1);

      const material = new Material(f.engine, custom);
      for (const image of images) image.setMaterial(material);
      expect(draw()).toEqual(clipped);
      expect(canvas._batchedRenderElements).toHaveLength(2);
    } finally {
      camera.renderTarget = null;
      target.destroy(true);
      color.destroy(true);
    }
  }
);

it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
  "clips labels independently in one text batch (mode=%i)",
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
    expect(canvas._batchedRenderElements).toHaveLength(1);
    const gl = f.engine._hardwareRenderer.gl;
    const hasInk = (x: number, width: number) => {
      const data = new Uint8Array(width * 64 * 4);
      gl.readPixels(x, 32, width, 64, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data.some((v, i) => i % 4 === 0 && v > 0);
    };
    expect(hasInk(24, 16)).toBe(true);
    expect(hasInk(88, 16)).toBe(true);
    expect(hasInk(40, 48)).toBe(false);

    // Reuse both vertex ranges for one longer label. The second range had a different clip.
    const [first, second] = f.ui.children;
    const label = first.children[0].getComponent(Text)!;
    second.destroy();
    label.text = "WWWW";
    render(f);
    expect(hasInk(32, 8)).toBe(true);
    expect(hasInk(40, 48)).toBe(false);
  }
);
