import {
  Camera,
  DepthTextureMode,
  Logger,
  Loader,
  MSAASamples,
  RenderTarget,
  UnlitMaterial,
  Sprite,
  Texture2D,
  TextureFormat
} from "@galacean/engine-core";
import { PrefabResource } from "@galacean/engine-loader";
import { Vector3 } from "@galacean/engine-math";
import {
  CanvasRenderMode,
  Image,
  RectMaskShape,
  SpriteMaskShape,
  UICanvas,
  UIMask,
  UIMaskMode,
  UIMaskShape,
  Text,
  registerGUI,
  UITransform
} from "@galacean/engine-ui";
import { describe, expect, it, vi } from "vitest";

import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  expectVisible,
  pixel,
  render,
  spriteShape
} from "./uiMaskFixture";

describe("UIMask", () => {
  for (const mode of [
    CanvasRenderMode.ScreenSpaceOverlay,
    CanvasRenderMode.ScreenSpaceCamera,
    CanvasRenderMode.WorldSpace
  ]) {
    it(`intersects directional shapes and preserves coverage when switching backends in canvas mode ${mode}`, async () => {
      const f = await createFixture(mode);
      const outer = addMask(f.ui, 96, 88);
      outer.entity.transform.setScale(1, 1, 0);
      const inner = addMask(outer.entity, 32, 64);
      const image = addImage(f, inner.entity, 128, 100);
      const overlayTargets = () =>
        f.engine.resourceManager
          .findResourcesByType(RenderTarget)
          .filter((rt) => rt._depthFormat === TextureFormat.Stencil);
      const needsStencil = () => f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil;
      for (const shape of [new RectMaskShape(), spriteShape(f.sprite)]) {
        inner.shape = shape;
        for (const direction of [UIMaskMode.VisibleInside, UIMaskMode.VisibleOutside]) {
          inner.mode = direction;
          expectVisible(f, image, 64, 64, direction === UIMaskMode.VisibleInside);
          expectVisible(f, image, 34, 64, direction === UIMaskMode.VisibleOutside);
          expectVisible(f, image, 8, 64, false);
          expect(needsStencil()).toBe(false);
        }
      }
      if (mode === CanvasRenderMode.ScreenSpaceOverlay) {
        expect(overlayTargets()).toHaveLength(0);
      }
      outer.shape = spriteShape(f.sprite);
      expectVisible(f, image, 64, 64, false);
      expectVisible(f, image, 34, 64, true);
      expectVisible(f, image, 8, 64, false);
      expect(needsStencil()).toBe(true);
      if (mode === CanvasRenderMode.ScreenSpaceOverlay) {
        expect(overlayTargets()).toHaveLength(1);
      }
    });
  }

  it.each([MSAASamples.None, MSAASamples.FourX])(
    "matches a rotated rectangle and a white sprite through a tilted perspective camera with %i sample(s)",
    async (samples) => {
      const f = await createFixture(CanvasRenderMode.WorldSpace);
      const camera = f.root.findByName("camera")!.getComponent(Camera)!;
      camera.isOrthographic = false;
      camera.fieldOfView = 60;
      camera.farClipPlane = 512;
      camera.entity.transform.setPosition(100, 90, 110);
      camera.entity.transform.lookAt(new Vector3(64, 64, 0));
      camera.msaaSamples = samples;
      const mask = addMask(f.ui, 66, 40);
      mask.entity.transform.setRotation(10, 15, 32);
      const image = addImage(f, mask.entity, 200, 160);
      const project = (x: number, y: number) => {
        const point = new Vector3(x, y, 0);
        Vector3.transformCoordinate(point, mask.entity.transform.worldMatrix, point);
        camera.worldToScreenPoint(point, point);
        point.y = 128 - point.y;
        return point;
      };
      const corners = [project(-33, -20), project(33, -20), project(33, 20), project(-33, 20)];
      const allocations = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
      for (const shape of [new RectMaskShape(), spriteShape(f.sprite)]) {
        mask.shape = shape;
        render(f);
        expect(allocations.mock.calls.some((call) => call[2] !== null && call[7] === samples)).toBe(true);
        const pixels = new Uint8Array(128 * 128 * 4);
        const gl = f.engine._hardwareRenderer.gl;
        gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        // Compare with the independently projected quad. Only edge pixels may have partial MSAA coverage.
        let mismatches = 0;
        for (let y = 0; y < 128; y++) {
          for (let x = 0; x < 128; x++) {
            const distance = Math.min(
              ...corners.map((a, i) => {
                const b = corners[(i + 1) % 4];
                const dx = b.x - a.x,
                  dy = b.y - a.y;
                return (dx * (y + 0.5 - a.y) - dy * (x + 0.5 - a.x)) / Math.hypot(dx, dy);
              })
            );
            if (Math.abs(distance) <= (samples > 1 ? Math.SQRT1_2 : 1e-4)) continue;
            if (pixels[(y * 128 + x) * 4] !== (distance > 0 ? 255 : 0)) mismatches++;
          }
        }
        expect(mismatches).toBe(0);
        for (const [x, y, hit] of [
          [0, 0, true],
          [29, 0, true],
          [37, 0, false],
          [0, 17, true],
          [0, 24, false]
        ] as const) {
          const point = project(x, y);
          expectClick(f, image, point.x, point.y, hit);
        }
      }
      allocations.mockRestore();
    }
  );

  it("clips tilted rect and sprite planes at the far plane on both backends", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.farClipPlane = 20;
    const outer = addMask(f.ui, 128, 128);
    const mask = addMask(outer.entity, 80, 80);
    mask.entity.transform.setPosition(0, 0, -10);
    mask.entity.transform.setRotation(0, 45, 0);
    const image = addImage(f, mask.entity, 100, 100);
    image.entity.transform.setRotation(0, -45, 0);
    image.entity.transform.setPosition(-Math.SQRT1_2 * 10, 0, Math.SQRT1_2 * 10);
    for (const ortho of [true, false]) {
      camera.isOrthographic = ortho;
      camera.fieldOfView = 90;
      for (let i = 0; i < 3; i++) {
        mask.shape = i === 0 ? new RectMaskShape() : spriteShape(f.sprite);
        outer.shape = i === 2 ? spriteShape(f.sprite) : new RectMaskShape();
        expectVisible(f, image, 56, 64, true);
        expectVisible(f, image, 72, 64, false);
        expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(i === 2);
      }
    }
  });

  it("clips only children regardless of component order", async () => {
    const f = await createFixture();
    for (const firstMask of [true, false]) {
      const entity = f.ui.createChild();
      const mask = firstMask ? entity.addComponent(UIMask) : null;
      const graphic = entity.addComponent(Image);
      const owner = mask ?? entity.addComponent(UIMask);
      (entity.transform as UITransform).size.set(80, 80);
      graphic.sprite = f.sprite;
      graphic.color.set(1, 0, 0, 1);
      owner.shape = new SpriteMaskShape();
      const child = addImage(f, entity, 40, 40);
      expectVisible(f, graphic, 64, 64, true);
      expectClick(f, child, 64, 64, false);
      entity.destroy();
    }
  });

  it("folds parallel inside rectangles and keeps oblique rectangles in separate slots", async () => {
    const f = await createFixture();
    let entity = f.ui;
    const masks: UIMask[] = [];
    for (let i = 0; i < 4; i++) {
      const mask = addMask(entity, 64, 80);
      masks.push(mask);
      entity = mask.entity;
    }
    const image = addImage(f, entity, 120, 120);
    expectVisible(f, image, 64, 64, true);
    expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(false);
    for (const mask of masks) mask.entity.transform.setRotation(0, 0, 15);
    expectVisible(f, image, 64, 64, true);
    expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(true);
  });

  it("uses three directional rectangle slots together with a sprite, and batches across receiver planes", async () => {
    const f = await createFixture();
    const window = addMask(f.ui, 100, 100);
    const hole = addMask(window.entity, 12, 100);
    hole.mode = UIMaskMode.VisibleOutside;
    hole.entity.transform.setPosition(-24, 0, 0);
    const secondHole = addMask(hole.entity, 12, 100);
    secondHole.mode = UIMaskMode.VisibleOutside;
    secondHole.entity.transform.setPosition(48, 0, 0);
    const sprite = addMask(secondHole.entity, 128, 128);
    sprite.entity.transform.setPosition(-24, 0, 0);
    sprite.shape = spriteShape(f.sprite);
    const a = addImage(f, sprite.entity, 128, 120);
    const b = addImage(f, sprite.entity, 128, 120);
    b.entity.transform.setPosition(0, 0, 8);
    b.entity.transform.setRotation(0, 10, 0);
    for (const [x, visible] of [
      [64, true],
      [40, false],
      [88, false],
      [8, false]
    ] as const) {
      expectVisible(f, b, x, 64, visible);
    }
    const canvas = f.ui.getComponent(UICanvas)!;
    expect(canvas._renderElements.map((e) => e._usesUIStencil)).toEqual([false, false]);
    expect(canvas._batchedRenderElements).toHaveLength(1);
    expect(a._clipScope).toBe(b._clipScope);
  });

  it("matches trimmed bounds and alpha sampling on both backends while picking the full trimmed area", async () => {
    const f = await createFixture();
    const texture = new Texture2D(f.engine, 1, 2, undefined, false);
    texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 0]));
    const sprite = new Sprite(f.engine, texture);
    sprite.atlasRegionOffset = sprite.atlasRegionOffset.set(0.25, 0, 0.25, 0);
    const outer = addMask(f.ui, 128, 128);
    const inner = addMask(outer.entity, 96, 96);
    const shape = spriteShape(sprite);
    inner.shape = shape;
    const image = addImage(f, inner.entity, 128, 128);
    for (const parentShape of [new RectMaskShape(), spriteShape(f.sprite)]) {
      outer.shape = parentShape;
      shape.alphaThreshold = 0.5;
      expectVisible(f, image, 64, 96, true);
      expectVisible(f, image, 32, 96, false);
      expect(pixel(f, 64, 32)[0]).toBe(0);
      expectClick(f, image, 64, 32, true);
      shape.alphaThreshold = 0;
      expectVisible(f, image, 64, 32, true);
    }
  });

  it("uses the bound pixel viewport on a stencil-less external target and diagnoses only fallback draws", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    const color = new Texture2D(f.engine, 160, 96, TextureFormat.R8G8B8A8_UNorm, false);
    camera.renderTarget = new RenderTarget(f.engine, 160, 96, color);
    camera.viewport = camera.viewport.set(0.125, 0.25, 0.625, 0.5);
    const outer = addMask(f.ui, 128, 128);
    const inner = addMask(outer.entity, 44, 36);
    inner.entity.transform.setPosition(7, 16, 0);
    inner.shape = spriteShape(f.sprite);
    const image = addImage(f, inner.entity, 44, 36);
    const pixels = () => {
      render(f);
      const bytes = new Uint8Array(160 * 96 * 4);
      color.getPixelBuffer(0, 0, 160, 96, 0, bytes);
      return bytes;
    };
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    try {
      inner.enabled = false;
      const reference = pixels();
      expect(reference.some((v, i) => i % 4 === 0 && v === 255)).toBe(true);
      inner.enabled = true;
      (image.entity.transform as UITransform).size.set(128, 128);
      expect(pixels().every((byte, i) => byte === reference[i])).toBe(true);
      expect(warn).not.toHaveBeenCalled();
      outer.shape = spriteShape(f.sprite);
      expect(pixels().some((v, i) => i % 4 === 0 && v === 255)).toBe(false);
      render(f);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("stencil attachment"));
    } finally {
      warn.mockRestore();
    }
  });

  it("allocates depth-stencil only for a masked depth writer", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const mask = addMask(f.ui, 32, 80);
    mask.mode = UIMaskMode.VisibleOutside;
    const image = addImage(f, mask.entity, 120, 100);
    const depthFormat = () => (camera.shaderData.getTexture("camera_DepthTexture") as Texture2D).format;
    expectVisible(f, image, 32, 64, true);
    expect(depthFormat()).toBe(TextureFormat.Depth24);
    const custom = new UnlitMaterial(f.engine);
    custom.baseColor.set(1, 0, 0, 1);
    image.setMaterial(custom);
    expectVisible(f, image, 32, 64, true);
    expectVisible(f, image, 64, 64, false);
    expect(depthFormat()).toBe(TextureFormat.Depth24Stencil8);
    mask.enabled = false;
    expectVisible(f, image, 64, 64, true);
    expect(depthFormat()).toBe(TextureFormat.Depth24);
  });

  it("culls the zero-width intersection of touching Inside masks", async () => {
    const f = await createFixture();
    const left = addMask(f.ui, 32, 80);
    left.entity.transform.setPosition(-15.5, 0, 0);
    const right = addMask(left.entity, 32, 80);
    right.entity.transform.setPosition(32, 0, 0);
    const image = addImage(f, right.entity, 128, 100);
    render(f);
    expect(pixel(f, 63, 64)[0]).toBe(0);
    expect(f.ui.getComponent(UICanvas)!._renderElements).toHaveLength(0);
    expect(pixel(f, 64, 64)[0]).toBe(0);
    expect(pixel(f, 65, 64)[0]).toBe(0);
    expectClick(f, image, 64.5, 64, false);
  });

  it("solves sheared mask coordinates with a flattened ancestor", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const holder = f.ui.createChild();
    holder.transform.setScale(2, 1, 0);
    const mask = addMask(holder, 20, 60);
    mask.entity.transform.setRotation(0, 0, 45);
    const image = addImage(f, mask.entity, 120, 120);
    for (const shape of [new RectMaskShape(), spriteShape(f.sprite)]) {
      mask.shape = shape;
      expectVisible(f, image, 88, 52, true);
      expectVisible(f, image, 98, 76, false);
    }
  });

  it.each(["mask", "ancestor"])("keeps mask projection and picking finite with a flattened %s", async (node) => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const ancestor = f.ui.createChild();
    const mask = addMask(ancestor, 40, 80);
    (node === "mask" ? mask.entity : ancestor).transform.setScale(1, 1, 0);
    const image = addImage(f, mask.entity, 128, 100);
    for (const shape of [new RectMaskShape(), spriteShape(f.sprite)]) {
      mask.shape = shape;
      expectVisible(f, image, 64, 64, true);
      expectVisible(f, image, 32, 64, false);
      const [plane] = image._clipScope.planes;
      expect(Array.from(plane.inverse.elements).every(Number.isFinite)).toBe(true);
      expect([plane.bounds.x, plane.bounds.y, plane.bounds.z, plane.bounds.w].every(Number.isFinite)).toBe(true);
    }
  });

  it("keeps perspective trapezoids out of rectangle folding", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.farClipPlane = 256;
    camera.entity.transform.setPosition(64, 64, 100);
    let parent = f.ui;
    for (let i = 0; i < 4; i++) {
      const mask = addMask(parent, 80, 80);
      if (i === 0) mask.entity.transform.setRotation(0, 30, 0);
      parent = mask.entity;
    }
    const image = addImage(f, parent, 128, 100);
    expectVisible(f, image, 64, 64, true);
    expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(true);
  });

  it("registers the component and polymorphic shapes for prefab loading", () => {
    registerGUI();
    for (const type of [UIMask, UIMaskShape, RectMaskShape, SpriteMaskShape]) {
      expect(Loader.getClass(type.name)).toBe(type);
    }
  });

  it("reuses the common stencil prefix between sibling scopes", async () => {
    const f = await createFixture();
    const outer = addMask(f.ui, 96, 96);
    outer.shape = spriteShape(f.sprite);
    for (const x of [-24, 24]) {
      const inner = addMask(outer.entity, 32, 64);
      inner.shape = spriteShape(f.sprite);
      inner.entity.transform.setPosition(x, 0, 0);
      addImage(f, inner.entity, 48, 80);
    }
    const draw = vi.spyOn(f.engine._hardwareRenderer, "drawPrimitive");
    render(f);
    const quad = f.engine._basicResources.uiMaskQuad._primitive;
    expect(draw.mock.calls.filter((call) => call[0] === quad)).toHaveLength(3);
    draw.mockRestore();
  });

  it("writes at most eight stencil planes and warns once", async () => {
    const f = await createFixture();
    let parent = f.ui;
    for (let i = 0; i < 9; i++) {
      const mask = addMask(parent, 96, 96);
      mask.shape = spriteShape(f.sprite);
      parent = mask.entity;
    }
    addImage(f, parent, 96, 96);
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    const draw = vi.spyOn(f.engine._hardwareRenderer, "drawPrimitive");
    try {
      for (let frame = 0; frame < 2; frame++) {
        draw.mockClear();
        render(f);
        const quad = f.engine._basicResources.uiMaskQuad._primitive;
        expect(draw.mock.calls.filter((call) => call[0] === quad)).toHaveLength(8);
        expect(pixel(f, 64, 64)[0]).toBe(255);
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("8"));
    } finally {
      warn.mockRestore();
      draw.mockRestore();
    }
  });

  it("clips text with its glyph atlas and the scope's sprite bound together", async () => {
    const f = await createFixture();
    f.ui.getComponent(UICanvas)!.referenceResolutionPerUnit = 100;
    const mask = addMask(f.ui, 20, 100);
    mask.shape = spriteShape(f.sprite);
    const text = mask.entity.createChild("text").addComponent(Text);
    (text.entity.transform as UITransform).size.set(120, 100);
    text.text = "MMMM";
    text.fontSize = 40;
    text.color.set(1, 0, 0, 1);
    render(f);
    const rgba = new Uint8Array(128 * 128 * 4);
    const gl = f.engine._hardwareRenderer.gl;
    gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    let glyphPixels = 0;
    for (let i = 0; i < 128 * 128; i++) {
      if (rgba[i * 4] > 100) {
        expect(i % 128).toBeGreaterThanOrEqual(54);
        expect(i % 128).toBeLessThan(74);
        glyphPixels++;
      }
    }
    expect(glyphPixels).toBeGreaterThan(10);
    expect(f.ui.getComponent(UICanvas)!._renderElements[0]._usesUIStencil).toBe(false);
  });

  it("treats a sprite whose texture was removed as empty for rendering and picking", async () => {
    const f = await createFixture();
    const mask = addMask(f.ui, 64, 64);
    const sprite = new Sprite(f.engine, f.sprite.texture);
    mask.shape = spriteShape(sprite);
    const image = addImage(f, mask.entity, 100, 100);
    expectVisible(f, image, 64, 64, true);
    sprite.texture = null;
    expectVisible(f, image, 64, 64, false);
    mask.mode = UIMaskMode.VisibleOutside;
    expectVisible(f, image, 64, 64, true);
  });

  it("owns one sprite reference per component and gives clones independent shapes", async () => {
    const f = await createFixture();
    const initial = f.sprite.refCount;
    const mask = addMask(f.ui, 64, 64);
    const shape = spriteShape(f.sprite);
    mask.shape = shape;
    expect(f.sprite.refCount).toBe(initial + 1);
    const cloned = mask.entity.clone().getComponent(UIMask)!;
    expect(cloned.shape).toBeInstanceOf(SpriteMaskShape);
    expect(cloned.shape).not.toBe(shape);
    expect((cloned.shape as SpriteMaskShape).sprite).toBe(f.sprite);
    expect(f.sprite.refCount).toBe(initial + 2);
    expect(() => {
      cloned.shape = shape;
    }).toThrow();
    expect(() => {
      cloned.shape = null!;
    }).toThrow();
    shape.alphaThreshold = -1;
    expect(shape.alphaThreshold).toBe(0);
    shape.alphaThreshold = 2;
    expect(shape.alphaThreshold).toBe(1);
    expect((cloned.shape as SpriteMaskShape).alphaThreshold).toBe(0.5);
    mask.shape = new RectMaskShape();
    expect(f.sprite.refCount).toBe(initial + 1);
    cloned.entity.destroy();
    expect(f.sprite.refCount).toBe(initial);
  });

  it("keeps template sprites through GC and releases mask resources after rendering both paths", async () => {
    const f = await createFixture();
    const maskSprite = new Sprite(f.engine, f.sprite.texture);
    const mask = addMask(f.ui, 64, 64);
    mask.shape = spriteShape(maskSprite);
    addImage(f, mask.entity, 96, 96);
    const counts = () => [maskSprite.refCount, f.sprite.refCount];

    const clone = mask.entity.clone();
    expect(counts()).toEqual([2, 2]);
    const prefab = new PrefabResource(f.engine, "ui-mask.prefab");
    prefab.isGCIgnored = true;
    prefab._root = clone._clone(prefab);
    expect(counts()).toEqual([2, 2]);
    clone.destroy();
    mask.entity.destroy();
    expect(counts()).toEqual([0, 0]);
    f.engine.resourceManager.gc();
    expect(maskSprite.destroyed).toBe(false);
    expect(f.sprite.destroyed).toBe(false);
    expect(counts()).toEqual([0, 0]);

    const outer = addMask(f.ui, 96, 96);
    const instance = prefab.instantiate();
    outer.entity.addChild(instance);
    expect(counts()).toEqual([1, 1]);
    const canvas = f.ui.getComponent(UICanvas)!;
    render(f);
    expect(canvas._renderElements[0]._usesUIStencil).toBe(false);
    expect(pixel(f, 64, 64)[0]).toBe(255);
    outer.shape = spriteShape(maskSprite);
    render(f);
    expect(canvas._renderElements[0]._usesUIStencil).toBe(true);
    const { uiMaskQuad, uiMaskStencilMaterial } = f.engine._basicResources;
    f.engine.resourceManager.gc();
    expect(uiMaskQuad.destroyed).toBe(false);
    expect(uiMaskStencilMaterial.destroyed).toBe(false);
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(255);
    expect(pixel(f, 24, 64)[0]).toBe(0);

    outer.entity.destroy();
    expect(counts()).toEqual([0, 0]);
    expect(prefab.destroy()).toBe(true);
    f.engine.resourceManager.gc();
    expect(maskSprite.destroyed).toBe(true);
    expect(f.sprite.destroyed).toBe(true);
    f.engine.destroy();
    expect(uiMaskQuad.destroyed).toBe(true);
    expect(uiMaskStencilMaterial.destroyed).toBe(true);
  });
});
