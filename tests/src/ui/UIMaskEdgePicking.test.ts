import {
  Camera,
  DepthTextureMode,
  MSAASamples,
  RenderTarget,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFormat
} from "@galacean/engine-core";
import { CanvasRenderMode, UIMaskInteraction, UITransform } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import { addImage, addMask, createFixture, expectClick, pixel, render, setSpriteMask } from "./uiMaskFixture";

async function createEdge() {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.msaaSamples = MSAASamples.None;
  // CSS integer positions address framebuffer pixel centers.
  f.canvas.style.width = f.canvas.style.height = "256px";
  const cover = setSpriteMask(addMask(f.ui, 200, 200), f.sprite);
  const edge = addMask(cover.entity, 40, 40);
  const image = addImage(f, edge.entity, 128, 128);
  return {
    f,
    camera,
    cover,
    edge,
    image,
    transform: edge.entity.transform as UITransform
  };
}

it.each([false, true])(
  "matches WorldSpace pixels and clicks at a moving rectangle edge (outside=%s)",
  async (outside) => {
    const { f, camera, cover, edge, image, transform } = await createEdge();
    if (outside) {
      camera.viewport.set(0.125, 0.25, 0.5, 0.5);
      edge.maskInteraction = UIMaskInteraction.VisibleOutside;
      // Mirroring makes the local bottom edge the upper edge on screen.
      transform.pivot.set(0.5, 0);
      transform.setScale(1, -1, 1);
    } else {
      transform.pivot.set(0, 0.5);
    }
    const x = outside ? 48 : 64;
    for (const nested of [false, true]) {
      cover.enabled = nested;
      for (const offset of [-0.125, -0.0015, 0, 0.0015, 0.125]) {
        if (outside) transform.setPosition(0, 1 + offset * 2, 0);
        else transform.setPosition(0.5 + offset, 0, 0);
        render(f);
        // The left edge and (flipped camera target) top edge both belong to the rectangle.
        const visible = outside ? offset < 0 : offset <= 0;
        expect(pixel(f, x, 64)[0], `pixel at offset ${offset}, nested=${nested}`).toBe(visible ? 255 : 0);
        // Dispatch at the exact center; the browser runner may scale its iframe when forwarding a native click.
        expectClick(f, image, x + 0.5, 64.5, visible);
      }
    }
  }
);

it.each([
  [CanvasRenderMode.ScreenSpaceOverlay, false],
  [CanvasRenderMode.ScreenSpaceOverlay, true],
  [CanvasRenderMode.ScreenSpaceCamera, false],
  [CanvasRenderMode.WorldSpace, false]
])(
  "keeps Inside and Outside edges complementary with MSAA (mode=%i, screen stencil=%s)",
  async (mode, existingStencil) => {
    const f = await createFixture(mode, { antialias: mode === CanvasRenderMode.ScreenSpaceOverlay, existingStencil });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.msaaSamples = MSAASamples.FourX;
    const mask = addMask(f.ui, 40, 40);
    addImage(f, mask.entity, 120, 120);

    // Move the left edge across the center of pixel 64.
    for (const offset of [-0.25, 0, 0.0015, 0.25]) {
      mask.entity.transform.position.x = 20.5 + offset;
      mask.maskInteraction = UIMaskInteraction.VisibleInside;
      render(f);
      const inside = pixel(f, 64, 64)[0];
      mask.maskInteraction = UIMaskInteraction.VisibleOutside;
      render(f);
      const outside = pixel(f, 64, 64)[0];
      expect([inside, outside], `offset=${offset}`).toEqual(offset <= 0 ? [255, 0] : [0, 255]);
    }
  }
);

it("keeps the center pixel on the inclusive edge of an offset viewport in both mask paths", async () => {
  const { f, camera, cover, transform } = await createEdge();
  const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
  const target = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  camera.renderTarget = target;
  // The mask's left edge passes through the center of pixel 107 (95 + 25 / 2).
  camera.viewport.set(95 / 128, 0, 25 / 128, 1);
  transform.pivot.set(0, 0.5);
  const rgba = new Uint8Array(12);
  try {
    for (const stencil of [false, true]) {
      cover.enabled = stencil;
      camera.render();
      color.getPixelBuffer(106, 64, 3, 1, 0, rgba);
      expect([rgba[0], rgba[4], rgba[8]]).toEqual([0, 255, 255]);
    }
  } finally {
    camera.renderTarget = null;
    target.destroy(true);
    color.destroy(true);
  }
});

it("keeps the same WorldSpace edge tolerance when switching between Scissor and Stencil", async () => {
  const { f, camera, cover, transform } = await createEdge();
  const color = new Texture2D(f.engine, 25, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
  const target = new RenderTarget(f.engine, 25, 16, color, TextureFormat.Depth24Stencil8);
  camera.renderTarget = target;
  camera.entity.transform.setPosition(0, 0, 10);
  camera.orthographicSize = 8;
  camera.aspectRatio = 25 / 16;
  f.ui.transform.setPosition(0, 0, 0);
  transform.size.set(8, 10);
  // Pixel 2 is centered at x = -10. This offset is just within the edge tolerance at NDC x = -0.8.
  transform.setPosition(-10 + 0.0000102, 0, 0);
  const rgba = new Uint8Array(12);
  try {
    for (const right of [false, true]) {
      transform.pivot.set(right ? 1 : 0, 0.5);
      for (const stencil of [false, true]) {
        cover.enabled = stencil;
        camera.render();
        color.getPixelBuffer(1, 8, 3, 1, 0, rgba);
        expect([rgba[0], rgba[4], rgba[8]], `right=${right}, stencil=${stencil}`).toEqual(
          right ? [255, 0, 0] : [0, 255, 255]
        );
      }
    }
  } finally {
    camera.renderTarget = null;
    target.destroy(true);
    color.destroy(true);
  }
});

it.each([DepthTextureMode.None, DepthTextureMode.PrePass])("clips cube face edges with depth mode %i", async (mode) => {
  const { f, camera, cover, transform, image } = await createEdge();
  const color = new TextureCube(f.engine, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
  const target = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  camera.renderTarget = target;
  camera.depthTextureMode = mode;
  camera.viewport.set(0.125, 0.25, 0.5, 0.5);
  // Only row 64 can cover this image. Culling with the depth texture's flipped Y would discard it.
  (image.entity.transform as UITransform).size.y = 1;
  const rgba = new Uint8Array(4);
  try {
    for (const stencil of [false, true]) {
      cover.enabled = stencil;
      for (const top of [false, true]) {
        transform.pivot.set(0.5, top ? 1 : 0);
        for (const offset of [-0.0015, 0, 0.0015]) {
          transform.setPosition(0, 1 + offset * 2, 0);
          camera.render(TextureCubeFace.PositiveX);
          color.getPixelBuffer(TextureCubeFace.PositiveX, 48, 64, 1, 1, 0, rgba);
          const inside = top ? offset > 0 : offset <= 0;
          expect(rgba[0], `cube pixel at offset ${offset}, top=${top}, stencil=${stencil}`).toBe(inside ? 255 : 0);
        }
      }
    }
  } finally {
    camera.renderTarget = null;
    target.destroy(true);
    color.destroy(true);
  }
});
