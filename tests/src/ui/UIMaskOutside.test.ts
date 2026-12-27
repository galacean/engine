import {
  Blitter,
  Camera,
  DepthTextureMode,
  Layer,
  Material,
  PostProcessPass,
  RenderTarget,
  Shader,
  Sprite,
  Texture2D,
  TextureFormat
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, UIMaskMode, UITransform, UICanvas } from "@galacean/engine-ui";
import { describe, expect, it } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  expectVisible,
  pixel,
  render,
  setSpriteMask,
  type Fixture
} from "./uiMaskFixture";

function makeHalfAlphaSprite(f: Fixture): Sprite {
  const tex = new Texture2D(f.engine, 2, 1);
  tex.setPixelBuffer(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 0]));
  return new Sprite(f.engine, tex);
}

describe("UIMask VisibleOutside", () => {
  it.each([
    [CanvasRenderMode.ScreenSpaceOverlay, false],
    [CanvasRenderMode.ScreenSpaceCamera, false],
    [CanvasRenderMode.WorldSpace, false],
    [CanvasRenderMode.ScreenSpaceOverlay, true],
    [CanvasRenderMode.WorldSpace, true]
  ])("clips Rect and Sprite Outside masks (mode=%i, nested=%s)", async (mode, nested) => {
    const f = await createFixture(mode);
    let parent = f.ui;
    if (nested) {
      const a = addMask(parent, 128, 128);
      const b = addMask(a.entity, 128, 128);
      setSpriteMask(a, f.sprite);
      setSpriteMask(b, f.sprite);
      parent = b.entity;
    }
    const mask = addMask(parent, 40, 40);
    mask.mode = UIMaskMode.VisibleOutside;
    const image = addImage(f, mask.entity, 120, 120);

    render(f);
    expect(mask._canUseScissor).toBe(false);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 20, 64, true);

    // Sprite Outside: opaque left half punched out; transparent right half remains visible.
    setSpriteMask(mask, makeHalfAlphaSprite(f));
    render(f);
    expect(pixel(f, 54, 64)[0]).toBe(0);
    expect(pixel(f, 74, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 20, 64)[0]).toBeGreaterThan(220);
    // Picking uses trimmed rect, so outside trimmed rect hits while inside trimmed rect is punched out.
    expectClick(f, image, 20, 64, true);
    expectClick(f, image, 54, 64, false);
  });

  it("combines Inside outer mask with Outside cutout and skips degenerate Outside masks", async () => {
    const f = await createFixture();
    const outer = addMask(f.ui, 80, 80);
    const cutout = addMask(outer.entity, 24, 24);
    cutout.mode = UIMaskMode.VisibleOutside;
    const emptyOut = addMask(cutout.entity, 0, 20);
    emptyOut.mode = UIMaskMode.VisibleOutside;
    const image = addImage(f, emptyOut.entity, 128, 128);

    // Center punched out by cutout, ring visible, outside outer clipped; emptyOut skipped.
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 40, 64, true);
    expectVisible(f, image, 10, 64, false);

    // Disjoint Inside masks cull entire subtree.
    const inner = addMask(outer.entity, 20, 20);
    inner.entity.transform.setPosition(100, 0, 0);
    const culled = addImage(f, inner.entity, 128, 128);
    render(f);
    expect(f.ui.getComponent(UICanvas)!._renderElements.some((e) => e.component === culled)).toBe(false);
  });

  it("keeps the depth texture depth-only when only the Forward pass uses an Outside mask", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { stencil: false });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const mask = addMask(f.ui, 40, 40);
    mask.mode = UIMaskMode.VisibleOutside;
    addImage(f, mask.entity, 120, 120);
    render(f);
    const depth = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
    expect(depth.format).toBe(TextureFormat.Depth24);
    expect(pixel(f, 64, 64)[0]).toBe(0);
    expect(pixel(f, 20, 64)[0]).toBe(255);
  });

  it.each([true, false])("clips a custom DepthOnly pass with the required attachment (outside=%s)", async (outside) => {
    class PreviewDepth extends PostProcessPass {
      onRender(camera: Camera, _source: Texture2D, target: RenderTarget | null): void {
        Blitter.blitTexture(camera.engine, camera.shaderData.getTexture("camera_DepthTexture") as Texture2D, target);
      }
    }
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    camera.nearClipPlane = 2;
    camera.farClipPlane = 18;
    camera.cullingMask = Layer.Everything;
    f.engine.addPostProcessPass(new PreviewDepth(f.engine));
    camera.enablePostProcess = true;

    const shader = Shader.create(`Shader "Test/DepthOnlyUIMask_${outside}" {
        SubShader "Default" {
          Pass "Depth" {
            Tags { pipelineStage = "DepthOnly" }
            DepthState = { Enabled = true; WriteEnabled = true; }
            RasterState = { CullMode = CullMode.Off; }
            RenderQueueType = Opaque;
            VertexShader = v;
            FragmentShader = f;
            mat4 renderer_MVPMat;
            struct A { vec3 POSITION; };
            void v(A a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
            void f() {}
          }
          UsePass "2D/UIDefault/Default/Default"
        }
      }`)!;
    const mask = addMask(f.ui, 40, 40);
    if (outside) mask.mode = UIMaskMode.VisibleOutside;
    const image = addImage(f, mask.entity, 120, 120);
    (image.entity.transform as UITransform).size.set(120, 120);
    image.setMaterial(new Material(f.engine, shader));

    render(f);
    // Previewing the depth texture gives 255 for untouched pixels and ~188 for the UI plane.
    const depth = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
    expect(depth.format).toBe(outside ? TextureFormat.Depth24Stencil8 : TextureFormat.Depth24);
    expect(pixel(f, 64, 64)[0] < 220).toBe(!outside);
    expect(pixel(f, 20, 64)[0] < 220).toBe(outside);
  });
});
