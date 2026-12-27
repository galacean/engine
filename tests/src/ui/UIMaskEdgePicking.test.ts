import {
  Camera,
  MSAASamples,
  RenderTarget,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFormat
} from "@galacean/engine-core";
import { CanvasRenderMode, UICanvas, UIMaskMode, UITransform } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  pixel,
  render,
  requestsUIStencil,
  setSpriteMask
} from "./uiMaskFixture";

async function createEdge() {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.msaaSamples = MSAASamples.None;
  // CSS integer positions address framebuffer pixel centers.
  f.canvas.style.width = f.canvas.style.height = "256px";
  const outer = setSpriteMask(addMask(f.ui, 200, 200), f.sprite);
  const inner = setSpriteMask(addMask(outer.entity, 200, 200), f.sprite);
  const edge = addMask(inner.entity, 40, 40);
  const image = addImage(f, edge.entity, 128, 128);
  return {
    f,
    camera,
    canvas: f.ui.getComponent(UICanvas)!,
    outer,
    inner,
    edge,
    image,
    transform: edge.entity.transform as UITransform
  };
}

it.each([false, true])(
  "matches WorldSpace stencil pixels and clicks at a moving rectangle edge (outside=%s)",
  async (outside) => {
    const { f, camera, canvas, outer, inner, edge, image, transform } = await createEdge();
    if (outside) {
      camera.viewport.set(0.125, 0.25, 0.5, 0.5);
      edge.mode = UIMaskMode.VisibleOutside;
      // Mirroring makes the local bottom edge the upper edge on screen.
      transform.pivot.set(0.5, 0);
      transform.setScale(1, -1, 1);
    } else {
      transform.pivot.set(0, 0.5);
    }
    const x = outside ? 48 : 64;
    for (const stencil of [false, true]) {
      outer.enabled = inner.enabled = stencil;
      for (const offset of [-0.125, -0.0015, 0, 0.0015, 0.125]) {
        if (outside) transform.setPosition(0, 1 + offset * 2, 0);
        else transform.setPosition(0.5 + offset, 0, 0);
        render(f);
        expect(requestsUIStencil(canvas._renderElements[0])).toBe(stencil);
        // The left edge and (flipped camera target) top edge both belong to the rectangle.
        const visible = outside ? offset < 0 : offset <= 0;
        expect(pixel(f, x, 64)[0], `pixel at offset ${offset}, stencil=${stencil}`).toBe(visible ? 255 : 0);
        // Dispatch at the exact center; the browser runner may scale its iframe when forwarding a native click.
        expectClick(f, image, x + 0.5, 64.5, visible);
      }
    }
  }
);

it("keeps the center pixel on the inclusive edge of an offset viewport in both mask paths", async () => {
  const { f, camera, canvas, outer, inner, transform } = await createEdge();
  const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
  const target = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  camera.renderTarget = target;
  // The mask's left edge passes through the center of pixel 107 (95 + 25 / 2).
  camera.viewport.set(95 / 128, 0, 25 / 128, 1);
  transform.pivot.set(0, 0.5);
  const rgba = new Uint8Array(12);
  try {
    for (const stencil of [false, true]) {
      outer.enabled = inner.enabled = stencil;
      camera.render();
      expect(requestsUIStencil(canvas._renderElements[0])).toBe(stencil);
      color.getPixelBuffer(106, 64, 3, 1, 0, rgba);
      expect([rgba[0], rgba[4], rgba[8]]).toEqual([0, 255, 255]);
    }
  } finally {
    camera.renderTarget = null;
    target.destroy(true);
    color.destroy(true);
  }
});

it("keeps the same WorldSpace edge tolerance when switching between Shader and Stencil", async () => {
  const { f, camera, canvas, outer, inner, transform } = await createEdge();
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
        outer.enabled = inner.enabled = stencil;
        camera.render();
        expect(requestsUIStencil(canvas._renderElements[0])).toBe(stencil);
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

it("matches camera Shader clipping on an unflipped single-sample cube face", async () => {
  const { f, camera, outer, inner, transform } = await createEdge();
  const color = new TextureCube(f.engine, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
  const target = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  camera.renderTarget = target;
  camera.viewport.set(0.125, 0.25, 0.5, 0.5);
  const rgba = new Uint8Array(4);
  try {
    for (const stencil of [false, true]) {
      outer.enabled = inner.enabled = stencil;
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
