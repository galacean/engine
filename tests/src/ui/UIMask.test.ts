import type { UIMaskHandler } from "@galacean/engine-ui/src/component/advanced/mask/UIMaskHandler";
import { UIHitResult } from "@galacean/engine-ui/src/input/UIHitResult";
import {
  Camera,
  Font,
  Layer,
  Logger,
  MaskType,
  Material,
  MSAASamples,
  Sprite,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteMaskLayer,
  SpriteRenderer,
  Texture2D,
  TextureFilterMode
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { Matrix, Ray, Rect, Vector2, Vector4 } from "@galacean/engine-math";
import { CanvasRenderMode, Image, Text, UICanvas, UIMask, UIMaskMode, UIMaskShape, UITransform } from "@galacean/engine-ui";
import { describe, expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createCustomShader,
  createFixture,
  expectClick,
  expectVisible,
  pixel,
  render,
  setSpriteMask,
  requestsUIStencil,
  type Fixture
} from "./uiMaskFixture";

function makeHalfAlphaSprite(f: Fixture, alphaLeft = 255, alphaRight = 0): Sprite {
  const tex = new Texture2D(f.engine, 2, 1);
  tex.setPixelBuffer(new Uint8Array([255, 255, 255, alphaLeft, 255, 255, 255, alphaRight]));
  return new Sprite(f.engine, tex);
}

describe("UIMask core", () => {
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
    mask.entity.transform.setPosition(0.001, 0.001, 0);
    const samples = (stencil: boolean) => {
      cover.enabled = stencil;
      render(f);
      // Cross both alpha transitions at pixel centers, with opaque and transparent controls between them.
      return [40, 43, 60, 84, 90].map((i) => pixel(f, i, 64)[0]);
    };
    const shader = samples(false);
    expect(new Set(shader).size).toBe(2);
    expect(samples(true)).toEqual(shader);
  });

  it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
    "clips Rect and Sprite descendants via Shader fast path in mode %i",
    async (mode) => {
      const f = await createFixture(mode);
      const mask = addMask(f.ui, 40, 60);
      const selfImage = mask.entity.addComponent(Image);
      selfImage.sprite = f.sprite;
      selfImage.color.set(0, 1, 0, 1);
      const child = addImage(f, mask.entity, 120, 120);

      expectVisible(f, child, 64, 64, true);
      expectVisible(f, child, 20, 64, false);
      // Mask never clips graphics on its own entity.
      expect(pixel(f, 64, 64)[0]).toBeGreaterThan(220);
      const canvas = f.ui.getComponent(UICanvas)!;
      const childEl = canvas._renderElements.find((e) => e.component === child)!;
      expect(requestsUIStencil(childEl)).toBe(false);

      // Switch to Sprite mask with half-alpha texture: left visible, right transparent.
      setSpriteMask(mask, makeHalfAlphaSprite(f, 200, 50));
      mask.alphaThreshold = 0.5;
      render(f);
      expect(requestsUIStencil(canvas._renderElements.find((e) => e.component === child)!)).toBe(false);
      expect(pixel(f, 54, 64)[0]).toBeGreaterThan(220);
      expect(pixel(f, 74, 64)[0]).toBe(0);
      // Mask never clips graphics on its own entity (green selfImage stays visible on transparent right half).
      expect(pixel(f, 74, 64)[1]).toBeGreaterThan(220);
      // Pointer picking tests the Sprite's trimmed rectangle (not GPU alpha).
      expectClick(f, child, 54, 64, true);
      expectClick(f, child, 74, 64, true);
      expectClick(f, child, 20, 64, false);
    }
  );

  it("folds up to 8 axis-aligned Inside rects into 1 Shader slot and ignores the 9th ancestor", async () => {
    const f = await createFixture();
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    try {
      let parent = f.ui;
      for (let i = 0; i < 8; i++) {
        parent = addMask(parent, 120 - i * 8, 120 - i * 8).entity;
      }
      const ninth = addMask(parent, 8, 8);
      const image = addImage(f, ninth.entity, 128, 128);
      render(f);
      const el = f.ui.getComponent(UICanvas)!._renderElements[0];
      expect(requestsUIStencil(el)).toBe(false);
      // 8th mask size is 64x64 ([32, 96]); 9th (8x8) is ignored.
      expectVisible(f, image, 50, 64, true);
      expectVisible(f, image, 20, 64, false);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("shares mask uniforms across custom materials and switches between bounds and a rotated matrix", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    const mask = addMask(f.ui, 64, 64);
    const image = addImage(f, mask.entity, 128, 128);
    const other = addImage(f, mask.entity, 128, 128);
    image.setMaterial(new Material(f.engine, createCustomShader("Test/SharedMaskBounds", true)));
    other.setMaterial(image.getMaterial()!.clone());
    const vectors = vi.spyOn(f.engine._hardwareRenderer.gl, "uniform4f");
    render(f);
    const boundsUploads = vectors.mock.calls.filter(([, x, y, z, w]) => x === 32 && y === 32 && z === 96 && w === 96);
    vectors.mockRestore();
    expect(boundsUploads).toHaveLength(1);
    expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(2);
    const data = image.shaderData;
    expect(data).not.toBe(other.shaderData);
    expect(data.getVector4("renderer_UIMaskBounds")).toBe(other.shaderData.getVector4("renderer_UIMaskBounds"));
    expect(data.getVector4("renderer_UIMaskBounds")).toEqual(new Vector4(32, 32, 96, 96));
    expect(pixel(f, 90, 90)[0]).toBe(255);

    const upload = vi.spyOn(f.engine._hardwareRenderer.gl, "uniformMatrix4fv");
    try {
      mask.entity.transform.setRotation(0, 0, 45);
      render(f);
      expect(data.getVector4("renderer_UIMaskBounds")).toBeNull();
      const matrix = data.getMatrix("renderer_UIMaskRect0").elements;
      expect(other.shaderData.getMatrix("renderer_UIMaskRect0").elements).toBe(matrix);
      expect(upload.mock.calls.filter((call) => call[2] === matrix)).toHaveLength(2);
      expect(pixel(f, 90, 90)[0]).toBe(0);

      mask.entity.transform.setRotation(0, 0, 0);
      upload.mockClear();
      render(f);
      expect(data.getMatrix("renderer_UIMaskRect0")).toBeNull();
      expect(data.getVector4("renderer_UIMaskBounds")).toEqual(new Vector4(32, 32, 96, 96));
      expect(upload.mock.calls.some((call) => call[2] === matrix)).toBe(false);
      expect(pixel(f, 90, 90)[0]).toBe(255);
    } finally {
      upload.mockRestore();
    }
  });

  it("handles up to 3 rotated Rects in Shader and falls back to Stencil on the 4th or 2nd Sprite", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const angles = [10, 25, 40, 55];
    let parent = f.ui;
    const masks: UIMask[] = [];
    for (const a of angles) {
      const m = addMask(parent, 60, 60);
      m.entity.transform.setRotation(0, 0, a);
      masks.push(m);
      parent = m.entity;
    }
    const image = addImage(f, parent, 128, 128);
    masks[3].enabled = false;
    render(f);
    expect(requestsUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(false);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);

    // 4th rotated rect exceeds 3 Shader rect slots -> Stencil fallback.
    masks[3].enabled = true;
    render(f);
    expect(requestsUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(true);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);

    // Switch the active Sprite slot from the inner to the outer mask through Stencil.
    masks[2].enabled = masks[3].enabled = false;
    setSpriteMask(masks[1], makeHalfAlphaSprite(f));
    render(f);
    const uniforms = image.shaderData;
    expect(uniforms.getTexture("renderer_UIMaskTexture")).toBe(masks[1].sprite!.texture);

    setSpriteMask(masks[0], f.sprite);
    render(f);
    expect(requestsUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(true);
    expect(masks[1]._canUseShader).toBe(false);
    expect(uniforms.getTexture("renderer_UIMaskTexture")).toBeNull();
    expect(pixel(f, 54, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 74, 64)[0]).toBe(0);

    masks[1].shape = UIMaskShape.Rect;
    render(f);
    expect(masks[1]._canUseShader).toBe(true);
    expect(uniforms.getTexture("renderer_UIMaskTexture")).toBe(f.sprite.texture);
    expect(pixel(f, 74, 64)[0]).toBeGreaterThan(220);
  });

  it("uses the same handler for independent Shader and Stencil masks in one camera view", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const rect = addMask(f.ui, 24, 24);
    rect.entity.transform.setPosition(-32, 0, 0);
    addImage(f, rect.entity, 52, 52);
    const outer = setSpriteMask(addMask(f.ui, 32, 32), f.sprite);
    outer.entity.transform.setPosition(32, 0, 0);
    const inner = setSpriteMask(addMask(outer.entity, 24, 24), f.sprite);
    addImage(f, inner.entity, 52, 52);

    const masks = f.root.scene!._maskManager;
    const handler = masks.getMaskHandler(MaskType.UI) as UIMaskHandler;
    const stencil = vi.spyOn(handler, "drawMask");
    render(f);
    expect(stencil).toHaveBeenCalledTimes(1);
    expect(pixel(f, 32, 64)[0]).toBe(255);
    expect(pixel(f, 48, 64)[0]).toBe(0);
    expect(pixel(f, 96, 64)[0]).toBe(255);
    expect(pixel(f, 112, 64)[0]).toBe(0);
  });

  it("reuses Stencil ancestor prefix across siblings and isolates SpriteMask & cross-group uniforms", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const outer = addMask(f.ui, 96, 96);
    setSpriteMask(outer, f.sprite);
    const leftMask = addMask(outer.entity, 40, 80);
    leftMask.entity.transform.setPosition(-20, 0, 0);
    setSpriteMask(leftMask, f.sprite);
    const rightMask = addMask(outer.entity, 40, 80);
    rightMask.entity.transform.setPosition(20, 0, 0);
    setSpriteMask(rightMask, makeHalfAlphaSprite(f));

    const leftImg = addImage(f, leftMask.entity, 120, 120);
    const rightImg = addImage(f, rightMask.entity, 120, 120);
    rightImg.color.set(0, 1, 0, 1);

    // Force multi-group uniform conflict on unrelated material to verify uniform isolation.
    const unrelated = rightImg.getMaterial()!.clone().shaderData;
    unrelated.setMatrix("renderElement_MaskMVP", new Matrix());
    unrelated.setVector4("renderElement_MaskUV", new Vector4());
    unrelated.setVector4("renderElement_MaskSampling", new Vector4());
    unrelated.setTexture("renderElement_MaskTexture", f.sprite.texture);

    // Add a 2D SpriteMask + SpriteRenderer in the same scene.
    const smEntity = f.root.createChild("spriteMask");
    smEntity.transform.setPosition(10, 35, -2);
    const sm = smEntity.addComponent(SpriteMask);
    sm.sprite = f.sprite;
    sm.width = sm.height = 16;
    sm.influenceLayers = SpriteMaskLayer.Layer0;
    const srEntity = f.root.createChild("spriteRenderer");
    srEntity.transform.setPosition(10, 35, -1);
    const sr = srEntity.addComponent(SpriteRenderer);
    sr.sprite = f.sprite;
    sr.width = sr.height = 32;
    sr.color.set(0, 0, 1, 1);
    sr.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
    sr.maskLayer = SpriteMaskLayer.Layer0;

    const stencil = f.root.scene!._maskManager.getMaskHandler(MaskType.UI) as UIMaskHandler;
    render(f);
    const els = f.ui.getComponent(UICanvas)!._renderElements;
    expect(els.every((e) => requestsUIStencil(e))).toBe(true);
    const drawSpy = vi.spyOn(f.engine._hardwareRenderer, "drawPrimitive");
    for (const priority of [-1, 1]) {
      sr.priority = priority;
      drawSpy.mockClear();
      render(f);
      const quadDraws = drawSpy.mock.calls.filter(([prim]) => prim === stencil.quadMesh._primitive).length;
      // Outer (1) + left (1) + right (1) = 3 quad draws (outer prefix reused!).
      expect(quadDraws).toBe(3);
      expect(pixel(f, 44, 64)[0]).toBeGreaterThan(220);
      expect(pixel(f, 74, 64)[1]).toBeGreaterThan(220);
      expect(pixel(f, 94, 64)[1]).toBe(0);
      expect(pixel(f, 10, 35)[2]).toBeGreaterThan(220);
      // The sample is inside the UI mask but outside the SpriteMask.
      const overlap = pixel(f, 24, 35);
      expect(overlap[0]).toBeGreaterThan(220);
      expect(overlap[2]).toBe(0);
    }
  });

  it("handles Sprite -> Rect -> empty Sprite transitions, clone, reparent, and Text masking", async () => {
    const f = await createFixture();
    f.ui.getComponent(UICanvas)!.referenceResolutionPerUnit = 100;
    const mask = addMask(f.ui, 40, 40);
    const sprite = makeHalfAlphaSprite(f);
    setSpriteMask(mask, sprite);
    const image = addImage(f, mask.entity, 128, 128);
    const textEntity = mask.entity.createChild("label");
    (textEntity.transform as UITransform).size.set(120, 40);
    const text = textEntity.addComponent(Text);
    text.font = Font.createFromOS(f.engine, "sans-serif");
    text.text = "MASK";
    text.fontSize = 24;
    text.color.set(0, 1, 0, 1);

    render(f);
    expect(image._mask).toBe(mask);
    expect(text._mask).toBe(mask);
    expect(image._maskType).toBe(MaskType.UI);
    const spriteMatrix = image.shaderData.getMatrix("renderer_UIMaskSprite");
    expect(image.shaderData.getTexture("renderer_UIMaskTexture")).toBe(sprite.texture);
    expect(text.shaderData.getMatrix("renderer_UIMaskSprite")).toBe(spriteMatrix);
    expect(text.shaderData.getTexture("renderer_UIMaskTexture")).toBe(sprite.texture);

    // Switch back to Rect -> stale texture reference cleared on both mask and shaderData,
    // and Text glyphs render strictly inside the 40x40 mask ([44..84]).
    mask.shape = UIMaskShape.Rect;
    render(f);
    expect(image.shaderData.getTexture("renderer_UIMaskTexture")).toBeNull();
    expect(image.shaderData.getMatrix("renderer_UIMaskSprite")).toBeNull();
    expect(mask._maskTexture).toBeNull();
    expect(text.shaderData.getTexture("renderer_UIMaskTexture")).toBeNull();
    const frame = new Uint8Array(128 * 128 * 4);
    const gl = f.engine._hardwareRenderer.gl;
    gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    let insideGreen = 0,
      outsideGreen = 0;
    for (let y = 46; y <= 82; y++) {
      for (let x = 2; x <= 125; x++) {
        if (frame[(y * 128 + x) * 4 + 1] > 100) {
          if (x >= 44 && x <= 84) insideGreen++;
          else outsideGreen++;
        }
      }
    }
    expect(insideGreen).toBeGreaterThan(0);
    expect(outsideGreen).toBe(0);
    text.enabled = false;
    expect(text._maskType).toBe(MaskType.None);
    expectVisible(f, image, 74, 64, true);

    // Switch to empty Sprite -> degenerate Inside mask culls subtree.
    setSpriteMask(mask, null);
    render(f);
    expect(f.ui.getComponent(UICanvas)!._renderElements).toHaveLength(0);
    expectClick(f, image, 64, 64, false);

    // Clone retains sprite reference; reparenting out of mask unclips immediately.
    setSpriteMask(mask, sprite);
    render(f);
    expect(image.shaderData.getMatrix("renderer_UIMaskSprite")).toBe(spriteMatrix);
    mask.mode = UIMaskMode.VisibleOutside;
    const cloned = mask.entity.clone().getComponent(UIMask)!;
    expect(cloned.mode).toBe(UIMaskMode.VisibleOutside);
    expect(cloned.sprite).toBe(sprite);
    expect(cloned._masks).toHaveLength(0);
    expect(cloned._canUseShader).toBe(false);
    const clonedImage = cloned.entity.findByName("image")!.getComponent(Image)!;
    expect(clonedImage._maskType).toBe(MaskType.None);
    expect(clonedImage.shaderData.getTexture("renderer_UIMaskTexture")).toBeNull();
    expect(image.shaderData.getTexture("renderer_UIMaskTexture")).toBe(sprite.texture);
    cloned.entity.destroy();
    image.entity.parent = f.ui;
    expectVisible(f, image, 10, 64, true);
    expect(image._mask).toBeNull();
    expect(image.shaderData.getTexture("renderer_UIMaskTexture")).toBeNull();
    expect(image._maskType).toBe(MaskType.None);
  });

  it("reuses one projected matrix across renderers and uploads it per image batch", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 80, 80);
    mask.entity.transform.setRotation(0, 0, 30);
    const image = addImage(f, mask.entity, 32, 32, -16);
    const other = addImage(f, mask.entity, 32, 32, 16);
    other.sprite = makeHalfAlphaSprite(f, 255, 255);
    render(f);
    expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(2);

    const matrix = image.shaderData.getMatrix("renderer_UIMaskRect0");
    expect(other.shaderData.getMatrix("renderer_UIMaskRect0")).toBe(matrix);
    expect(matrix).toBe(mask._inverse);
    const writes = vi.spyOn(image.shaderData, "setMatrix");
    const uploads = vi.spyOn(f.engine._hardwareRenderer.gl, "uniformMatrix4fv");
    const count = () => uploads.mock.calls.filter(([, , data]) => data === matrix.elements).length;
    try {
      render(f);
      expect(count()).toBe(2);
      expect(writes.mock.calls.some(([, value]) => value === matrix)).toBe(false);
      other.sprite = image.sprite;
      uploads.mockClear();
      render(f);
      expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(1);
      expect(count()).toBe(1);
    } finally {
      writes.mockRestore();
      uploads.mockRestore();
    }
  });

  it("refreshes a nested mask when only its ancestor's sampling, size or mode changes", async () => {
    const f = await createFixture();
    const sprite = makeHalfAlphaSprite(f, 255, 153);
    sprite.texture!.filterMode = TextureFilterMode.Point;
    const outer = setSpriteMask(addMask(f.ui, 80, 80), sprite);
    const inner = addMask(outer.entity, 64, 64);
    const image = addImage(f, inner.entity, 128, 128);
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(255);

    const positions = vi.spyOn(sprite, "_getPositions");
    const matrices = vi.spyOn(image.shaderData, "setMatrix");
    render(f);
    outer.alphaThreshold = 0.8;
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(0);
    sprite.atlasRegion = new Rect(0, 0, 0.5, 1);
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(255);
    expect(positions).not.toHaveBeenCalled();
    expect(matrices.mock.calls.some(([key]) => typeof key !== "string" && key.name === "renderer_UIMaskSprite")).toBe(
      false
    );
    positions.mockRestore();
    matrices.mockRestore();

    sprite.atlasRegion = new Rect(0, 0, 1, 1);
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(0);
    sprite.texture = f.sprite.texture;
    expectVisible(f, image, 84, 64, true);
    (outer.entity.transform as UITransform).size.x = 24;
    expectVisible(f, image, 84, 64, false);
    outer.mode = UIMaskMode.VisibleOutside;
    expectVisible(f, image, 84, 64, true);
  });

  it("refreshes geometry on re-enable and listens to subsequent transform changes", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 64, 64);
    const image = addImage(f, mask.entity, 128, 128);
    expectVisible(f, image, 84, 64, true);
    mask.enabled = false;
    (mask.entity.transform as UITransform).size.x = 16;
    mask.enabled = true;
    expectVisible(f, image, 84, 64, false);
    mask.entity.transform.setPosition(20, 0, 0);
    expectVisible(f, image, 84, 64, true);
  });

  it("reprojects a static WorldSpace mask when the camera projection changes", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    const mask = addMask(f.ui, 32, 32);
    const image = addImage(f, mask.entity, 128, 128);
    expectVisible(f, image, 88, 64, false);
    // A second render in the same frame still needs the new projection.
    camera.orthographicSize = 32;
    camera.render();
    expect(pixel(f, 88, 64)[0]).toBe(255);
    expectVisible(f, image, 88, 64, true);
    camera.orthographicSize = 64;
    expectVisible(f, image, 88, 64, false);
  });

  it("updates descendant clipping and picking when a nested mask changes parents", async () => {
    const f = await createFixture();
    const vertical = addMask(f.ui, 24, 96);
    const outer = addMask(f.ui, 100, 100);
    const horizontal = addMask(outer.entity, 96, 24);
    const branch = addMask(vertical.entity, 80, 80);
    const inner = addMask(branch.entity, 60, 60);
    const image = addImage(f, inner.entity, 128, 128);

    expectVisible(f, image, 44, 64, false);
    expectVisible(f, image, 64, 44, true);
    expect(inner._depth).toBe(3);
    branch.entity.parent = horizontal.entity;
    expectVisible(f, image, 44, 64, true);
    expectVisible(f, image, 64, 44, false);
    expect(inner._depth).toBe(4);
  });

  it.each([0, 90, 180, 45])("partitions a shared edge rotated by %i degrees identically in Shader and Stencil", async (angle) => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay);
    f.root.findByName("camera")!.getComponent(Camera)!.msaaSamples = MSAASamples.None;
    // Keep the shared framebuffer sample center addressable using integer client coordinates.
    f.canvas.style.width = f.canvas.style.height = "256px";
    const parent = addMask(f.ui, 512, 512);
    parent.entity.transform.setPosition(0.5, 0.5, 0);
    parent.entity.transform.setRotation(0, 0, angle);
    const full = addMask(parent.entity, 512, 512);
    setSpriteMask(parent, f.sprite);
    setSpriteMask(full, f.sprite);
    const tiles = [-16, 16].map((x, index) => {
      const m = addMask(full.entity, 32, 80);
      m.entity.transform.setPosition(x, 0, 0);
      m.entity.transform.setScale(index ? -1 : 1, 1, 1);
      const img = addImage(f, m.entity, 120, 120);
      img.color.set(1 - index, index, 0, 1);
      return img;
    });
    const owner = angle === 180 ? 0 : 1;
    for (const stencil of [false, true]) {
      parent.enabled = full.enabled = stencil;
      const covered = tiles.map((tile, i) => {
        tiles[1 - i].enabled = false;
        tile.enabled = true;
        render(f);
        const visible = pixel(f, 64, 64)[i] === 255;
        expectClick(f, tile, 64.5, 64.5, visible);
        return visible;
      });
      expect(covered.filter(Boolean)).toHaveLength(1);
      expect(covered.indexOf(true)).toBe(owner);
      for (const tile of tiles) tile.enabled = true;
    }
  });

  it("refreshes an Overlay mask between raycasts in the same frame", async () => {
    const f = await createFixture();
    const parent = f.ui.createChild("parent");
    const mask = addMask(parent, 20, 20);
    const image = addImage(f, mask.entity, 128, 128);
    render(f);

    const canvas = f.ui.getComponent(UICanvas)!;
    const ray = new Ray();
    const hit = new UIHitResult();
    ray.direction.set(0, 0, -1);
    const pick = (x: number) => {
      ray.origin.set(x, 64, 0);
      canvas._raycast(ray, hit, Infinity, Layer.Everything);
      return hit.component;
    };

    expect(pick(90)).toBeNull();
    parent.transform.setPosition(32, 0, 0);
    expect(pick(90)).toBe(image);
    expect(pick(64)).toBeNull();
    (mask.entity.transform as UITransform).size.x = 8;
    expect(pick(90)).toBeNull();
    mask.mode = UIMaskMode.VisibleOutside;
    expect(pick(90)).toBe(image);
    expect(pick(96)).toBeNull();
    setSpriteMask(mask, null);
    expect(pick(96)).toBe(image);
  });

  it("picks the rendered horizontal edge of a tilted mask under perspective", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    f.canvas.style.width = f.canvas.style.height = "256px";
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.entity.transform.setPosition(64, 64, 64);
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.msaaSamples = MSAASamples.None;

    const outer = setSpriteMask(addMask(f.ui, 128, 128), f.sprite);
    const inner = setSpriteMask(addMask(outer.entity, 128, 128), f.sprite);
    const mask = addMask(inner.entity, 40, 40);
    const transform = mask.entity.transform as UITransform;
    transform.pivot.set(0.5, 0);
    transform.setPosition(0.5, 0.5, 0);
    transform.setRotation(25, 0, 0);
    const image = addImage(f, mask.entity, 120, 120);

    for (const stencil of [false, true]) {
      outer.enabled = inner.enabled = stencil;
      render(f);
      expect(pixel(f, 64, 63)[0]).toBe(0);
      expect(pixel(f, 64, 65)[0]).toBeGreaterThan(220);
      expectClick(f, image, 64.5, 64.5, pixel(f, 64, 64)[0] > 220);
    }
  });

  it("culls off-frustum masks, clips perspective picking by VP depth, and unbinds a culled chain's mask texture", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.nearClipPlane = 1;
    camera.farClipPlane = 20;

    // 1. Beyond-far-plane Outside Sprite mask must not consume the single Shader Sprite slot.
    const insideSprite = addMask(f.ui, 40, 40);
    setSpriteMask(insideSprite, f.sprite);
    const farOutside = addMask(insideSprite.entity, 40, 40);
    farOutside.mode = UIMaskMode.VisibleOutside;
    setSpriteMask(farOutside, f.sprite);
    farOutside.entity.transform.setPosition(0, 0, -25);
    const image = addImage(f, farOutside.entity, 60, 60);
    image.entity.transform.setPosition(0, 0, 16); // world z = -9 (axial depth 19 < far 20)
    render(f);
    expect(farOutside._masks).toHaveLength(1);
    expect(requestsUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(false);
    expect(pixel(f, 64, 64)[0]).toBeGreaterThan(220);

    // 2. Oblique visible pixel at depth 19 (ray distance 22.5 > far 20) must remain clickable;
    //    center pixel beyond far plane (depth 23, ray distance 18 <= far 20 with near 5) must not hit.
    insideSprite.enabled = farOutside.enabled = false;
    expect(pixel(f, 112, 64)[0]).toBeGreaterThan(220);
    expectClick(f, image, 112, 64, true);
    camera.nearClipPlane = 5;
    image.entity.transform.setPosition(0, 0, 12); // world z = -13 (axial depth 23 > far 20)
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(0);
    expectClick(f, image, 64, 64, false);

    // 3. A previously visible sprite chain must release its sampler when a descendant mask collapses.
    camera.nearClipPlane = 1;
    insideSprite.enabled = true;
    const child = addMask(insideSprite.entity, 32, 32);
    image.entity.parent = child.entity;
    image.entity.transform.setPosition(0, 0, 0);
    render(f);
    const uniforms = image.shaderData;
    expect(uniforms.getTexture("renderer_UIMaskTexture")).toBe(f.sprite.texture);
    (child.entity.transform as UITransform).size.set(0, 0);
    const ray = new Ray();
    camera.screenPointToRay(new Vector2(64, 64), ray);
    expect(f.ui.getComponent(UICanvas)!._raycast(ray, new UIHitResult(), Infinity, Layer.Everything, camera)).toBe(false);
    expect(uniforms.getTexture("renderer_UIMaskTexture")).toBe(f.sprite.texture);
    render(f);
    expect(image._mask).toBe(child);
    expect(child._canUseShader).toBe(false);
    expect(uniforms.getTexture("renderer_UIMaskTexture")).toBeNull();
  });
});
