import type { UIMaskHandler } from "@galacean/engine-ui/src/component/advanced/mask/UIMaskHandler";
import { UIHitResult } from "@galacean/engine-ui/src/input/UIHitResult";
import {
  Camera,
  Font,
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
import {
  CanvasRenderMode,
  Image,
  Text,
  UICanvas,
  UIMask,
  UIMaskInteraction,
  UIMaskShape,
  UITransform
} from "@galacean/engine-ui";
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
  type Fixture
} from "./uiMaskFixture";

function makeHalfAlphaSprite(f: Fixture, alphaLeft = 255, alphaRight = 0): Sprite {
  const tex = new Texture2D(f.engine, 2, 1);
  tex.setPixelBuffer(new Uint8Array([255, 255, 255, alphaLeft, 255, 255, 255, alphaRight]));
  return new Sprite(f.engine, tex);
}

describe("UIMask core", () => {
  it("matches Image at point-filtered texel boundaries with or without a covering ancestor", async () => {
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
    const image = addImage(f, mask.entity, 82, 82);
    mask.entity.transform.setPosition(0.001, 0.001, 0);
    const samples = () => {
      render(f);
      return [40, 43, 60, 84, 90].map((i) => pixel(f, i, 64)[0]);
    };

    cover.enabled = mask.enabled = false;
    image.sprite = pattern;
    const expected = samples();
    // Use Image as the reference at the two texel boundaries (x = 43 and 84).
    expect(expected[0]).toBe(0);
    expect(expected[2]).toBe(255);
    mask.enabled = true;
    image.sprite = f.sprite;
    expect(samples()).toEqual(expected);
    cover.enabled = true;
    expect(samples()).toEqual(expected);
  });

  it("samples the lower mip level when a Sprite mask is drawn at half size", async () => {
    const f = await createFixture();
    const texture = new Texture2D(f.engine, 16, 16);
    // Transparent at full resolution, opaque at half resolution.
    texture.setPixelBuffer(new Uint8Array(16 * 16 * 4));
    texture.setPixelBuffer(new Uint8Array(8 * 8 * 4).fill(255), 1);
    const mask = setSpriteMask(addMask(f.ui, 16, 16), new Sprite(f.engine, texture));
    addImage(f, mask.entity, 16, 16);
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(0);

    (mask.entity.transform as UITransform).size.set(8, 8);
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(255);
  });

  it("samples the same fractional Sprite region as Image for Inside and Outside masks", async () => {
    const f = await createFixture();
    const sprite = makeHalfAlphaSprite(f, 0, 255);
    sprite.texture!.filterMode = TextureFilterMode.Point;
    // The region spans one texel, with its first quarter on the transparent side of u = 0.5.
    sprite.region.set(0.375, 0, 0.5, 1);
    const mask = setSpriteMask(addMask(f.ui, 80, 80), sprite);
    const image = addImage(f, mask.entity, 80, 80);
    const samples = () => {
      render(f);
      return [34, 43, 44, 84].map((x) => pixel(f, x, 64)[0]);
    };

    mask.enabled = false;
    image.sprite = sprite;
    const expected = samples();
    expect(expected).toEqual([0, 0, 255, 255]);
    mask.enabled = true;
    image.sprite = f.sprite;
    expect(samples()).toEqual(expected);
    mask.maskInteraction = UIMaskInteraction.VisibleOutside;
    expect(samples()).toEqual(expected.map((value) => 255 - value));
  });

  it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
    "switches Rect and Sprite descendants between Scissor and Stencil in mode %i",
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
      expect(mask._scissorRect).not.toBeNull();

      // Switch to Sprite mask with half-alpha texture: left visible, right transparent.
      setSpriteMask(mask, makeHalfAlphaSprite(f, 200, 50));
      mask.alphaThreshold = 0.5;
      render(f);
      expect(mask._scissorRect).toBeNull();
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

  it("intersects more than eight Inside rectangles without reserving stencil bits", async () => {
    const f = await createFixture();
    let parent = f.ui;
    for (let i = 0; i < 9; i++) {
      parent = addMask(parent, 120 - i * 8, 120 - i * 8).entity;
    }
    const image = addImage(f, parent, 128, 128);
    // The eighth rectangle starts at 32, the ninth at 36.
    expectVisible(f, image, 34, 64, false);
    expectVisible(f, image, 38, 64, true);
    expect(image._mask!._stencilChain).toHaveLength(0);
  });

  it("limits only stencil shapes and keeps intersecting rectangles after overflow", async () => {
    const f = await createFixture();
    const outer = addMask(f.ui, 48, 96);
    let parent = outer.entity;
    for (let i = 0; i < 8; i++) {
      parent = setSpriteMask(addMask(parent, 96, 96), f.sprite).entity;
    }
    const ninth = setSpriteMask(addMask(parent, 8, 8), f.sprite);
    const inner = addMask(ninth.entity, 96, 32);
    const image = addImage(f, inner.entity, 128, 128);
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    try {
      expectVisible(f, image, 48, 64, true);
      expectVisible(f, image, 32, 64, false);
      expectVisible(f, image, 64, 40, false);
      expect(inner._stencilChain).toHaveLength(8);
      expect(warn).toHaveBeenCalledTimes(1);
      // Changing the shape in place makes the ninth mask contribute immediately.
      ninth.shape = UIMaskShape.Rect;
      expectVisible(f, image, 48, 64, false);
      expectVisible(f, image, 64, 64, true);
    } finally {
      warn.mockRestore();
    }
  });

  it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
    "combines a scissor and an Outside stencil with one mask draw (mode=%i)",
    async (mode) => {
      const f = await createFixture(mode);
      f.root.findByName("camera")!.getComponent(Camera)!.msaaSamples = MSAASamples.None;
      const outer = addMask(f.ui, 64, 96);
      const hole = addMask(outer.entity, 16, 16);
      hole.maskInteraction = UIMaskInteraction.VisibleOutside;
      const inner = addMask(hole.entity, 96, 48);
      const image = addImage(f, inner.entity, 128, 128);
      const handler = f.root.scene!._maskManager.getMaskHandler(MaskType.UI) as UIMaskHandler;
      const draw = vi.spyOn(f.engine._hardwareRenderer, "drawPrimitive");
      render(f);
      const writes = draw.mock.calls.filter(([primitive]) => primitive === handler.quadMesh._primitive);
      draw.mockRestore();
      expect(writes).toHaveLength(1);
      expect(inner._stencilReference).toBe(0);
      expectVisible(f, image, 64, 64, false);
      expectVisible(f, image, 44, 64, true);
      expectVisible(f, image, 24, 64, false);
      expectVisible(f, image, 64, 34, false);
    }
  );

  it("switches two custom materials between a shared scissor and a rotated stencil mask", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    const mask = addMask(f.ui, 64, 64);
    const image = addImage(f, mask.entity, 128, 128);
    const other = addImage(f, mask.entity, 128, 128);
    image.setMaterial(new Material(f.engine, createCustomShader("Test/SharedMaskBounds")));
    other.setMaterial(image.getMaterial()!.clone());
    for (const angle of [0, 45, 90]) {
      mask.entity.transform.setRotation(0, 0, angle);
      render(f);
      expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(2);
      expect(pixel(f, 64, 64)[0]).toBe(255);
      expect(pixel(f, 90, 90)[0]).toBe(angle === 45 ? 0 : 255);
    }
  });

  it("reserves stencil bits only for rotated rectangles and Sprite masks", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    let parent = f.ui;
    const masks: UIMask[] = [];
    for (const angle of [10, 25, 40, 55]) {
      const m = addMask(parent, 60, 60);
      m.entity.transform.setRotation(0, 0, angle);
      masks.push(m);
      parent = m.entity;
    }
    const image = addImage(f, parent, 128, 128);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);
    expect(masks[3]._stencilChain).toHaveLength(4);
    for (const m of masks) m.entity.transform.setRotation(0, 0, 0);
    render(f);
    expect(masks[3]._stencilChain).toHaveLength(0);
    setSpriteMask(masks[1], makeHalfAlphaSprite(f));
    render(f);
    expect(masks[3]._stencilChain).toHaveLength(1);
    expect(pixel(f, 74, 64)[0]).toBe(0);
    setSpriteMask(masks[0], f.sprite);
    render(f);
    expect(pixel(f, 54, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 74, 64)[0]).toBe(0);
    masks[1].shape = UIMaskShape.Rect;
    render(f);
    expect(pixel(f, 74, 64)[0]).toBeGreaterThan(220);
    expect(masks[3]._stencilChain).toHaveLength(1);
    masks[0].shape = UIMaskShape.Rect;
    render(f);
    expect(masks[3]._stencilChain).toHaveLength(0);
  });

  it("uses the same handler for independent Scissor and Stencil masks in one camera view", async () => {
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

  it("extends a stencil chain on a cleared target without a fullscreen reset", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const outer = setSpriteMask(addMask(f.ui, 96, 96), f.sprite);
    addImage(f, outer.entity, 128, 128);
    const inner = setSpriteMask(addMask(outer.entity, 48, 48), f.sprite);
    addImage(f, inner.entity, 128, 128).color.set(0, 1, 0, 1);

    const write = vi.spyOn(f.root.scene!._maskManager, "applyStencilWrite");
    render(f);
    const writes = write.mock.calls.map(([, , bits, ref]) => [bits, ref]);
    write.mockRestore();
    expect(writes).toEqual([
      [1, 1],
      [2, 2]
    ]);
    expect(pixel(f, 64, 64)[1]).toBe(255);
    expect(pixel(f, 28, 64)[0]).toBe(255);
    expect(pixel(f, 8, 64)[0]).toBe(0);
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
    unrelated.setFloat("renderElement_MaskAlphaThreshold", 0);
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
    expect(mask.maskInteraction).toBe(UIMaskInteraction.VisibleInside);
    expect(pixel(f, 74, 64)[0]).toBe(0);

    // Switching to a rectangle drops the mask sampler and clips the glyphs to the 40x40 scissor.
    mask.shape = UIMaskShape.Rect;
    render(f);
    expect(mask.sprite).toBe(sprite);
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

    // A rotated Rect still uses stencil, but must ignore the retained Sprite's transparent half.
    mask.entity.transform.setRotation(0, 0, 15);
    expectVisible(f, image, 74, 64, true);
    mask.entity.transform.setRotation(0, 0, 0);

    // Switch to empty Sprite -> degenerate Inside mask culls subtree.
    setSpriteMask(mask, null);
    render(f);
    expect(f.ui.getComponent(UICanvas)!._renderElements).toHaveLength(0);
    expectClick(f, image, 64, 64, false);

    // Clone retains sprite reference; reparenting out of mask unclips immediately.
    setSpriteMask(mask, sprite);
    render(f);
    expect(pixel(f, 74, 64)[0]).toBe(0);
    mask.maskInteraction = UIMaskInteraction.VisibleOutside;
    const cloned = mask.entity.clone().getComponent(UIMask)!;
    expect(cloned.maskInteraction).toBe(UIMaskInteraction.VisibleOutside);
    expect(cloned.sprite).toBe(sprite);
    expect(cloned._stencilChain).toHaveLength(0);
    expect(cloned._scissorRect).toBeNull();
    const clonedImage = cloned.entity.findByName("image")!.getComponent(Image)!;
    expect(clonedImage._maskType).toBe(MaskType.None);
    cloned.entity.destroy();
    image.entity.parent = f.ui;
    expectVisible(f, image, 10, 64, true);
    expect(image._mask).toBeNull();
    expect(image._maskType).toBe(MaskType.None);
  });

  it("reuses stencil data and refreshes Sprite sampling after a Rect interval", async () => {
    const f = await createFixture();
    const sprite = makeHalfAlphaSprite(f);
    const mask = setSpriteMask(addMask(f.ui, 48, 48), sprite);
    addImage(f, mask.entity, 64, 64);
    render(f);
    const data = mask._getOrCreateShaderData();
    const mvp = data.getMatrix(UIMask._mvpProperty);
    const uv = data.getVector4("renderElement_MaskUV");

    mask.shape = UIMaskShape.Rect;
    expect(data.getTexture("renderElement_MaskTexture")).toBeNull();
    sprite.texture = makeHalfAlphaSprite(f, 0, 128).texture;
    sprite.texture!.filterMode = TextureFilterMode.Point;
    sprite.region.set(0.5, 0, 0.5, 1);
    mask.alphaThreshold = 0.75;

    mask.shape = UIMaskShape.Sprite;
    render(f);
    expect(mask._getOrCreateShaderData()).toBe(data);
    expect(data.getMatrix(UIMask._mvpProperty)).toBe(mvp);
    expect(data.getVector4("renderElement_MaskUV")).toBe(uv);
    expect(pixel(f, 52, 64)[0]).toBe(0);
    mask.alphaThreshold = 0.25;
    render(f);
    expect(data.getMatrix(UIMask._mvpProperty)).toBe(mvp);
    expect(pixel(f, 52, 64)[0]).toBe(255);
  });

  it("keeps Sprite UVs and alpha thresholds independent after cloning a rendered mask", async () => {
    const f = await createFixture();
    const sprite = makeHalfAlphaSprite(f, 255, 128);
    sprite.texture!.filterMode = TextureFilterMode.Point;
    const mask = setSpriteMask(addMask(f.ui, 48, 48), sprite);
    mask.entity.transform.setPosition(-32, 0, 0);
    mask.alphaThreshold = 0.75;
    addImage(f, mask.entity, 48, 48);
    render(f);

    const clone = mask.entity.clone().getComponent(UIMask)!;
    clone.entity.parent = f.ui;
    clone.entity.transform.setPosition(32, 0, 0);
    clone.sprite = sprite.clone();
    render(f);
    clone.sprite.region.set(0.5, 0, 0.5, 1);
    render(f);
    expect(pixel(f, 20, 64)[0]).toBe(255);
    expect(pixel(f, 84, 64)[0]).toBe(0);

    clone.alphaThreshold = 0.25;
    render(f);
    expect(pixel(f, 44, 64)[0]).toBe(0);
    expect(pixel(f, 84, 64)[0]).toBe(255);
  });

  it("writes a shared rotated stencil mask once across texture changes", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 80, 80);
    mask.entity.transform.setRotation(0, 0, 30);
    const image = addImage(f, mask.entity, 32, 32, -16);
    const other = addImage(f, mask.entity, 32, 32, 16);
    other.sprite = makeHalfAlphaSprite(f, 255, 255);
    const handler = f.root.scene!._maskManager.getMaskHandler(MaskType.UI) as UIMaskHandler;
    const draw = vi.spyOn(f.engine._hardwareRenderer, "drawPrimitive");
    try {
      for (const batches of [2, 1]) {
        draw.mockClear();
        render(f);
        expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(batches);
        expect(draw.mock.calls.filter(([primitive]) => primitive === handler.quadMesh._primitive)).toHaveLength(1);
        other.sprite = image.sprite;
      }
    } finally {
      draw.mockRestore();
    }
  });

  it("refreshes a nested mask when only its ancestor's sampling, size or mask interaction changes", async () => {
    const f = await createFixture();
    const sprite = makeHalfAlphaSprite(f, 255, 153);
    sprite.texture!.filterMode = TextureFilterMode.Point;
    const outer = setSpriteMask(addMask(f.ui, 80, 80), sprite);
    const inner = addMask(outer.entity, 64, 64);
    const image = addImage(f, inner.entity, 128, 128);
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(255);

    const positions = vi.spyOn(sprite, "_getPositions");
    const uvs = vi.spyOn(sprite, "_getUVs");
    render(f);
    outer.alphaThreshold = 0.8;
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(0);
    expect(uvs).not.toHaveBeenCalled();
    sprite.atlasRegion = new Rect(0, 0, 0.5, 1);
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(255);
    sprite.atlasRegion = new Rect(0, 0, 1, 1);
    render(f);
    expect(pixel(f, 84, 64)[0]).toBe(0);
    sprite.texture = f.sprite.texture;
    expectVisible(f, image, 84, 64, true);
    expect(uvs).toHaveBeenCalledTimes(2);
    uvs.mockRestore();
    expect(positions).not.toHaveBeenCalled();
    positions.mockRestore();

    sprite.texture = null;
    expectVisible(f, image, 84, 64, false);
    sprite.texture = f.sprite.texture;
    expectVisible(f, image, 84, 64, true);
    (outer.entity.transform as UITransform).size.x = 24;
    expectVisible(f, image, 84, 64, false);
    outer.maskInteraction = UIMaskInteraction.VisibleOutside;
    expectVisible(f, image, 84, 64, true);
  });

  it("refreshes clipping and picking when the mask's UITransform is replaced", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 20, 20);
    const image = addImage(f, mask.entity, 128, 128);
    expectVisible(f, image, 94, 64, false);

    // The replacement has the same pose but its default size is 100 × 100.
    mask.entity.addComponent(UITransform);
    expectVisible(f, image, 94, 64, true);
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

    // A pick can also see the new projection first. The next draw only needs to update pixel bounds.
    const canvas = f.ui.getComponent(UICanvas)!;
    const resolve = vi.spyOn(mask, "_resolve");
    camera.orthographicSize = 64;
    const ray = camera.screenPointToRay(new Vector2(88, 64), new Ray());
    expect(canvas._raycastCamera(ray, new UIHitResult(), camera)).toBe(false);
    camera.render();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(mask._renderBounds.z).toBeCloseTo(0.25, 6);
    expect(pixel(f, 88, 64)[0]).toBe(0);
    expectVisible(f, image, 88, 64, false);
  });

  it("switches between camera and Overlay clipping without reusing the previous projection", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const canvas = f.ui.getComponent(UICanvas)!;
    canvas.camera.orthographicSize = 32;
    const mask = addMask(f.ui, 32, 32);
    const image = addImage(f, mask.entity, 128, 128);

    // The same mask spans 64 screen pixels in this camera and 32 in Overlay.
    expectVisible(f, image, 88, 64, true);
    canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
    expectVisible(f, image, 88, 64, false);
    canvas.renderMode = CanvasRenderMode.WorldSpace;
    expectVisible(f, image, 88, 64, true);
  });

  it.each([false, true])(
    "moves a mask to another canvas before adding its first graphic (detach=%s)",
    async (detach) => {
      const f = await createFixture(CanvasRenderMode.WorldSpace);
      const camera = f.ui.getComponent(UICanvas)!.camera;
      const overlay = f.root.createChild("overlay").addComponent(UICanvas);
      overlay.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
      overlay.referenceResolution.set(128, 128);
      const mask = addMask(f.ui, 64, 64);
      render(f);

      if (detach) f.ui.removeChild(mask.entity);
      overlay.entity.addChild(mask.entity);
      const image = addImage(f, mask.entity, 120, 120);
      expectVisible(f, image, 64, 64, true);

      // The previous canvas must no longer project this mask into its own view.
      camera.orthographicSize = 128;
      expectVisible(f, image, 64, 64, true);
      expectVisible(f, image, 16, 64, false);
    }
  );

  it("sets the subtree end only on the last enabled mask and detaches all masks on an empty branch", async () => {
    const f = await createFixture();
    const parent = addMask(f.ui, 128, 128);
    const first = addMask(parent.entity, 32, 32);
    const last = first.entity.addComponent(UIMask);
    const child = addImage(f, first.entity, 32, 32);
    addImage(f, parent.entity, 16, 16, 40);

    render(f);
    expect(child._parentMask).toBe(last);
    expect(first._depthEnd).toBe(0);
    expect(last._depthEnd).toBe(1);
    expect(parent._depthEnd).toBe(2);

    child.enabled = false;
    render(f);
    expect(first._parentMask).toBeNull();
    expect(last._parentMask).toBeNull();

    last.enabled = false;
    child.enabled = true;
    render(f);
    expect(child._parentMask).toBe(first);
    expect(first._depthEnd).toBe(1);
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
    expect(branch._parentMask).toBe(vertical);
    branch.entity.parent = horizontal.entity;
    expectVisible(f, image, 44, 64, true);
    expectVisible(f, image, 64, 44, false);
    expect(branch._parentMask).toBe(horizontal);
  });

  it.each([0, 90, 180, 45])(
    "partitions a shared edge rotated by %i degrees with and without covering ancestors",
    async (angle) => {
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
    }
  );

  it("resnaps the render bounds when the viewport changes without changing the projection", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    const mask = addMask(f.ui, 6.5, 20);
    addImage(f, mask.entity, 128, 128);
    render(f);
    expect(mask._maskBounds.z).toBeCloseTo(3.25 / 64, 6);
    expect(mask._renderBounds.z).toBeCloseTo(3 / 64, 6);

    camera.viewport.set(0, 0, 0.5, 0.5);
    render(f);
    expect(mask._maskBounds.z).toBeCloseTo(3.25 / 64, 6);
    expect(mask._renderBounds.z).toBeCloseTo(4 / 64, 6);
  });

  it("picks both sides of the Overlay plane using canvas pixels on a translated canvas", async () => {
    const f = await createFixture();
    f.ui.transform.setPosition(96, 80, 0);
    const mask = addMask(f.ui, 20, 20);
    const image = addImage(f, mask.entity, 128, 128);
    const canvas = f.ui.getComponent(UICanvas)!;
    const ray = new Ray();
    ray.origin.set(64, 64, 0);
    ray.direction.set(0, 0, -1);
    const hit = new UIHitResult();
    for (const z of [-5, 5]) {
      image.entity.transform.position.z = z;
      expect(canvas._raycastOverlay(ray, hit)).toBe(true);
      expect(hit.component).toBe(image);
      expect(hit.distance).toBe(5);
      expect([hit.point.x, hit.point.y, hit.point.z]).toEqual([96, 80, z]);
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
      canvas._raycastOverlay(ray, hit);
      return hit.component;
    };

    const resolve = vi.spyOn(mask, "_resolve");
    expect(pick(90)).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    parent.transform.setPosition(32, 0, 0);
    expect(pick(90)).toBe(image);
    expect(pick(64)).toBeNull();
    render(f);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(mask._renderBounds.x).toBe(86);
    expect(pixel(f, 90, 64)[0]).toBe(255);
    expect(pixel(f, 64, 64)[0]).toBe(0);

    (mask.entity.transform as UITransform).size.x = 8;
    expect(pick(90)).toBeNull();
    mask.maskInteraction = UIMaskInteraction.VisibleOutside;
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

  it("culls off-frustum masks, clips perspective picking by VP depth, and skips collapsed chains", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.nearClipPlane = 1;
    camera.farClipPlane = 20;

    // 1. Beyond-far-plane Outside Sprite mask must not participate in the stencil comparison.
    const insideSprite = addMask(f.ui, 40, 40);
    setSpriteMask(insideSprite, f.sprite);
    const farOutside = addMask(insideSprite.entity, 40, 40);
    farOutside.maskInteraction = UIMaskInteraction.VisibleOutside;
    setSpriteMask(farOutside, f.sprite);
    farOutside.entity.transform.setPosition(0, 0, -25);
    const image = addImage(f, farOutside.entity, 60, 60);
    image.entity.transform.setPosition(0, 0, 16); // world z = -9 (axial depth 19 < far 20)
    render(f);
    expect(image._mask!._stencilChain).toHaveLength(1);
    expect(image._parentMask).toBe(farOutside);
    expect(image._mask).toBe(insideSprite);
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

    // 3. A collapsed descendant must cull the previously visible chain in both picking and rendering.
    camera.nearClipPlane = 1;
    insideSprite.enabled = true;
    const child = addMask(insideSprite.entity, 32, 32);
    image.entity.parent = child.entity;
    image.entity.transform.setPosition(0, 0, 0);
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(255);
    (child.entity.transform as UITransform).size.set(0, 0);
    const ray = new Ray();
    camera.screenPointToRay(new Vector2(64, 64), ray);
    expect(f.ui.getComponent(UICanvas)!._raycastCamera(ray, new UIHitResult(), camera)).toBe(false);
    render(f);
    expect(image._parentMask).toBe(child);
    expect(image._mask).toBeNull();
    expect(f.ui.getComponent(UICanvas)!._renderElements).toHaveLength(0);
    expect(pixel(f, 64, 64)[0]).toBe(0);
  });
});
