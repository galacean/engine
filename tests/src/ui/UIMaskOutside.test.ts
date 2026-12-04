import {
  Camera,
  CameraType,
  CameraClearFlags,
  CompareFunction,
  Script,
  DepthTextureMode,
  Logger,
  Material,
  MeshRenderer,
  PrimitiveMesh,
  Shader,
  ShaderMacro,
  UnlitMaterial,
  Entity,
  SpriteMaskInteraction,
  SpriteMask,
  SpriteMaskLayer,
  SpriteRenderer,
  Texture2D,
  RenderTarget,
  Layer,
  TextureFormat
} from "@galacean/engine-core";
import { Ray, Vector3, Vector4 } from "@galacean/engine-math";
import { UIHitResult } from "../../../packages/ui/src/input/UIHitResult";
import { CanvasRenderMode, Image, UIMask, UIMaskMode, Text, UICanvas, UITransform } from "@galacean/engine-ui";
import {
  addMask,
  createFixture,
  expectClick,
  pixel,
  render,
  spriteShape,
  type Fixture,
  addImage as addSizedImage
} from "./uiMaskFixture";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { describe, expect, it, vi } from "vitest";

const inside = UIMaskMode.VisibleInside;
const outside = UIMaskMode.VisibleOutside;

describe("UIMask Outside", () => {
  for (const canvasMode of [
    CanvasRenderMode.ScreenSpaceOverlay,
    CanvasRenderMode.ScreenSpaceCamera,
    CanvasRenderMode.WorldSpace
  ]) {
    for (const [outerMode, innerMode] of [
      [inside, inside],
      [inside, outside],
      [outside, inside],
      [outside, outside]
    ]) {
      it(`intersects modes ${outerMode}/${innerMode} in canvas mode ${canvasMode}`, async () => {
        const f = await createFixture(canvasMode);
        // Outer covers x=16..80; inner covers x=48..112.
        const outer = addRect(f.ui, outerMode, 64, -16);
        const inner = addRect(outer.entity, innerMode, 64, 32);
        const image = addImage(f, inner.entity, -16);
        for (const x of [8, 32, 64, 96, 120]) {
          const inOuter = x >= 16 && x <= 80;
          const inInner = x >= 48 && x <= 112;
          expectVisible(
            f,
            image,
            x,
            64,
            (outerMode === inside ? inOuter : !inOuter) && (innerMode === inside ? inInner : !inInner)
          );
        }
      });
    }
  }

  it("supports multiple holes", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay);
    const outer = addRect(f.ui, inside, 112);
    const left = addRect(outer.entity, outside, 20, -30);
    const right = addRect(left.entity, outside, 20, 60);
    const image = addImage(f, right.entity, -30);
    expectVisible(f, image, 34, 64, false);
    expectVisible(f, image, 94, 64, false);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 4, 64, false);
  });

  it("excludes the union of overlapping and disjoint Outside ancestors", async () => {
    const f = await createFixture();
    const a = addRect(f.ui, outside, 40, -20);
    const b = addRect(a.entity, outside, 40, 30);
    const c = addRect(b.entity, outside, 10, 40);
    const image = addImage(f, c.entity, -50);
    for (const x of [32, 60, 80, 114]) expectVisible(f, image, x, 64, false);
    expectVisible(f, image, 100, 64, true);
    expectVisible(f, image, 10, 64, true);
    // Equal holes do not cancel one another.
    b.entity.transform.setPosition(0, 0, 0);
    c.enabled = false;
    image.entity.transform.setPosition(20, 0, 0);
    expectVisible(f, image, 44, 64, false);
    expectVisible(f, image, 94, 64, true);
  });

  it("does not batch different holes or leak nested holes into siblings", async () => {
    const f = await createFixture();
    const outer = addRect(f.ui, inside, 120);
    const left = addRect(outer.entity, outside, 20, -30);
    const a = addImage(f, left.entity);
    (a.entity.transform as UITransform).size.set(50, 80);
    const right = addRect(outer.entity, outside, 20, 30);
    const b = addImage(f, right.entity);
    (b.entity.transform as UITransform).size.set(50, 80);
    expectVisible(f, a, 34, 64, false);
    expectVisible(f, b, 94, 64, false);
    expectVisible(f, a, 16, 64, true);
    expectVisible(f, b, 112, 64, true);
    a.enabled = b.enabled = false;
    const sibling = addImage(f, outer.entity);
    expectVisible(f, sibling, 34, 64, true);
    expectVisible(f, sibling, 94, 64, true);
    expectVisible(f, sibling, 2, 64, false);
  });

  it("updates modes, transforms, ancestry and enabled state without stale clipping", async () => {
    const f = await createFixture();
    const mask = addRect(f.ui, inside, 40);
    const image = addImage(f, mask.entity);
    expectVisible(f, image, 64, 64, true);
    mask.mode = outside;
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 24, 64, true);
    mask.entity.transform.setPosition(40, 0, 0);
    image.entity.transform.setPosition(-40, 0, 0);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 104, 64, false);
    mask.enabled = false;
    expectVisible(f, image, 104, 64, true);
    mask.enabled = true;
    expectVisible(f, image, 104, 64, false);
    image.entity.parent = f.ui;
    image.entity.transform.setPosition(0, 0, 0);
    expectVisible(f, image, 104, 64, true);
    image.entity.parent = mask.entity;
    image.entity.transform.setPosition(-40, 0, 0);
    expectVisible(f, image, 104, 64, false);
    mask.destroy();
    expectVisible(f, image, 104, 64, true);
  });

  it("treats an empty Outside rectangle as excluding nothing", async () => {
    const f = await createFixture();
    const mask = addRect(f.ui, outside, 0);
    const image = addImage(f, mask.entity);
    expectVisible(f, image, 64, 64, true);
    mask.mode = inside;
    expectVisible(f, image, 64, 64, false);
    mask.mode = outside;
    (mask.entity.transform as UITransform).size.set(40, 80);
    expectVisible(f, image, 64, 64, false);
    (mask.entity.transform as UITransform).size.y = 0;
    expectVisible(f, image, 64, 64, true);
  });

  it("composes with sprite-shaped UI Mask and leaves the mask's own graphic unaffected", async () => {
    const f = await createFixture();
    const spriteMask = f.ui.createChild("spriteMask").addComponent(UIMask);
    spriteMask.shape = spriteShape(f.sprite);
    (spriteMask.entity.transform as UITransform).size.set(100, 100);
    const rect = addRect(spriteMask.entity, outside, 40);
    const image = addImage(f, rect.entity);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 24, 64, true);
    expectVisible(f, image, 4, 64, false);
    image.enabled = false;
    const own = rect.entity.addComponent(Image);
    own.sprite = f.sprite;
    own.color.set(1, 0, 0, 1);
    expectVisible(f, own, 64, 64, true);
  });

  for (const mode of [inside, outside, null]) {
    it(`intersects a rectangle hole with sprite scopes (direction=${mode})`, async () => {
      const f = await createFixture();
      const a = addRect(f.ui, inside, 64, -16);
      a.shape = spriteShape(f.sprite);
      const b = addRect(a.entity, mode ?? inside, 64, 32);
      b.shape = spriteShape(f.sprite);
      const hole = addRect(mode === null ? f.ui : b.entity, outside, 12, mode === null ? 0 : -16);
      const image = addImage(f, hole.entity);
      for (const x of [8, 32, 52, 64, 76, 96, 120]) {
        const inA = x >= 16 && x <= 80;
        const inB = x >= 48 && x <= 112;
        const visible = mode === null || (inA && (mode === inside ? inB : !inB));
        expectVisible(f, image, x, 64, visible && (x < 58 || x > 70));
      }
      hole.entity.transform.position.x -= 32;
      image.entity.transform.setPosition(32, 0, 0);
      expectVisible(f, image, 32, 64, false);
    });
  }

  it("supports eight nonempty Outside ancestors", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay);
    let parent = f.ui;
    for (let i = 0; i < 8; i++) parent = addRect(parent, outside, 40).entity;
    const image = addImage(f, parent);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 24, 64, true);
  });

  it("shares all eight bits between image masks and Outside rectangles", async () => {
    const f = await createFixture();
    let parent = f.ui;
    for (let i = 0; i < 4; i++) {
      const shape = parent.createChild("shape").addComponent(UIMask);
      shape.shape = spriteShape(f.sprite);
      (shape.entity.transform as UITransform).size.set(100, 100);
      parent = addRect(shape.entity, outside, i === 3 ? 80 : 40).entity;
    }
    const image = addImage(f, parent);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 32, 64, false);
    expectVisible(f, image, 20, 64, true);
    expectVisible(f, image, 4, 64, false);
  });

  it("reassigns rectangle bits when sibling branches have different image-mask depths", async () => {
    const f = await createFixture();
    const outer = f.ui.createChild("outer").addComponent(UIMask);
    outer.shape = spriteShape(f.sprite);
    (outer.entity.transform as UITransform).size.set(100, 100);
    const left = addRect(outer.entity, outside, 10, -30);
    const a = addImage(f, left.entity);
    (a.entity.transform as UITransform).size.set(40, 80);
    const inner = outer.entity.createChild("inner").addComponent(UIMask);
    inner.shape = spriteShape(f.sprite);
    (inner.entity.transform as UITransform).size.set(40, 100);
    inner.entity.transform.setPosition(30, 0, 0);
    const right = addRect(inner.entity, outside, 10);
    const b = addImage(f, right.entity);
    (b.entity.transform as UITransform).size.set(40, 80);
    expectVisible(f, a, 34, 64, false);
    expectVisible(f, a, 20, 64, true);
    expectVisible(f, b, 94, 64, false);
    expectVisible(f, b, 108, 64, true);
  });

  it("warns and skips the ninth stencil ancestor without corrupting overlay state, then recovers when disabled", async () => {
    const f = await createFixture();
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    try {
      let parent = f.ui;
      for (let i = 0; i < 8; i++) parent = addRect(parent, outside, 40).entity;
      const ninth = parent.createChild("ninth").addComponent(UIMask);
      ninth.shape = spriteShape(f.sprite);
      (ninth.entity.transform as UITransform).size.set(100, 100);
      const image = addImage(f, ninth.entity);

      expect(() => render(f)).not.toThrow();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("8 active mask planes"));
      expectVisible(f, image, 32, 64, true);
      expectVisible(f, image, 64, 64, false);
      // Overlay pass must finish cleanly without leaking macro or camera state.
      expect(f.engine._macroCollection.isEnable(ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT"))).toBe(false);
      // @ts-ignore
      expect(f.engine._renderContext.camera).toBeNull();

      ninth.enabled = false;
      expectVisible(f, image, 32, 64, true);
      expectVisible(f, image, 64, 64, false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("keeps a sibling outside the sprite-mask subtree under its eight rectangle ancestors", async () => {
    const f = await createFixture();
    let parent = f.ui;
    for (let i = 0; i < 8; i++) parent = addRect(parent, outside, 20).entity;
    const maskA = parent.createChild("maskA").addComponent(UIMask);
    maskA.shape = spriteShape(f.sprite);
    (maskA.entity.transform as UITransform).size.set(100, 100);
    const maskB = maskA.entity.createChild("maskB").addComponent(UIMask);
    maskB.shape = spriteShape(f.sprite);
    (maskB.entity.transform as UITransform).size.set(100, 100);
    const image = addImage(f, parent);
    expectVisible(f, image, 20, 64, true);
    expectVisible(f, image, 64, 64, false);
  });

  it("limits render bounds and live picking to the first eight active stencil planes", async () => {
    const f = await createFixture();
    let parent = f.ui;
    // An empty Outside ancestor must not consume a plane.
    const skipped = addRect(parent, outside, 0);
    parent = skipped.entity;
    for (let i = 0; i < 8; i++) {
      const mask = addRect(parent, inside, 96);
      mask.shape = spriteShape(f.sprite);
      parent = mask.entity;
    }
    const ninth = addRect(parent, outside, 20);
    ninth.shape = spriteShape(f.sprite);
    const image = addImage(f, ninth.entity);
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    try {
      for (const kind of ["outside", "disjoint", "empty"]) {
        ninth.mode = kind === "outside" ? outside : inside;
        (ninth.entity.transform as UITransform).size.x = kind === "empty" ? 0 : 20;
        const x = kind === "disjoint" ? 75 : 0;
        ninth.entity.transform.position.x = x;
        image.entity.transform.position.x = -x;
        expectVisible(f, image, 64, 64, true);
        expectVisible(f, image, 8, 64, false);
        expect(image._clipScope.shaderData).toBeNull();
        const rect = new Vector4(-128, -128, 128, 128);
        expect(image._clipScope.clipCanvasRect(f.ui, rect)).toBe(true);
        expect([rect.x, rect.y, rect.z, rect.w]).toEqual([-48, -50, 48, 50]);
      }
      expect(warn.mock.calls).toEqual([
        ["UI stencil supports 8 active mask planes. Additional ancestors are ignored."]
      ]);
      const ray = new Ray(new Vector3(64, 64, 10), new Vector3(0, 0, -1));
      parent.transform.position.x = 80;
      expect(image._clipScope.contains(ray, true, Infinity)).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps a stencil descendant reachable below an empty ninth shader mask", async () => {
    const f = await createFixture();
    let parent = f.ui;
    for (let i = 0; i < 8; i++) parent = addRect(parent, inside, 100).entity;
    const empty = addRect(parent, inside, 0);
    const clipped = addImage(f, empty.entity);
    const restored = addImage(f, addStencilHole(f, empty.entity, 40).entity);
    expectVisible(f, restored, 64, 64, true);
    expect(clipped._clipScope.shaderData).not.toBeNull();
    expect(restored._clipScope.shaderData).toBeNull();
    expect(f.ui.getComponent(UICanvas)!._renderElements.map((e) => e.component)).toEqual([restored]);
  });

  it("does not consume stencil for hundreds of Inside rectangles", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera, { stencil: false });
    let parent = f.ui;
    for (let i = 0; i < 513; i++) parent = addRect(parent, inside, 40).entity;
    const image = addImage(f, parent);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 24, 64, false);
  });

  for (const useSprite of [false, true]) {
    it(`warns and skips when camera target lacks stencil, then recovers (sprite=${useSprite})`, async () => {
      const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera);
      const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
      try {
        const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
        const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false);
        camera.renderTarget = new RenderTarget(f.engine, 128, 128, color);
        let parent: Entity;
        if (useSprite) {
          const mask = f.ui.createChild("shape").addComponent(UIMask);
          mask.shape = spriteShape(f.sprite);
          (mask.entity.transform as UITransform).size.set(40, 100);
          parent = mask.entity;
        } else {
          parent = addRect(f.ui, outside, 40).entity;
        }
        // Two opaque sprite ancestors force the stencil fallback on both fixtures.
        for (let i = 0; i < 2; i++) {
          const full = addRect(parent, inside, 256);
          full.shape = spriteShape(f.sprite);
          parent = full.entity;
        }
        addImage(f, parent);
        expect(() => render(f)).not.toThrow();
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("stencil attachment"));
        const center = new Uint8Array(4),
          exterior = new Uint8Array(4);
        color.getPixelBuffer(64, 64, 1, 1, 0, center);
        color.getPixelBuffer(24, 64, 1, 1, 0, exterior);
        expect(center[0]).toBe(0);
        expect(exterior[0]).toBe(0);

        camera.renderTarget = new RenderTarget(f.engine, 128, 128, color, TextureFormat.DepthStencil);
        render(f);
        color.getPixelBuffer(64, 64, 1, 1, 0, center);
        color.getPixelBuffer(24, 64, 1, 1, 0, exterior);
        expect(center[0] > 220).toBe(useSprite);
        expect(exterior[0] > 220).toBe(!useSprite);
      } finally {
        warnSpy.mockRestore();
      }
    });
  }

  it(`keeps Inside clipping on depth-only targets`, async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera);
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false);
    camera.renderTarget = new RenderTarget(f.engine, 128, 128, color);
    const mask = addRect(f.ui, inside, 40);
    addImage(f, mask.entity);
    render(f);
    const center = new Uint8Array(4),
      exterior = new Uint8Array(4);
    color.getPixelBuffer(64, 64, 1, 1, 0, center);
    color.getPixelBuffer(24, 64, 1, 1, 0, exterior);
    expect(center[0]).toBeGreaterThan(220);
    expect(exterior[0]).toBe(0);
  });

  for (const depth of [true, false]) {
    it(`requests screen stencil only while visible Forward draws need it (depth=${depth})`, async () => {
      const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera, { stencil: false, depth });
      const mask = addStencilHole(f, f.ui, 40);
      mask.enabled = false;
      const image = addImage(f, mask.entity);
      const allocate = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
      function expectAttachment(format: TextureFormat | null): void {
        const colorTargets = allocate.mock.calls.filter(([, , color]) => color !== null);
        expect(colorTargets.map(([, , , attachment]) => attachment)).toEqual([format]);
        allocate.mockClear();
      }
      try {
        render(f);
        expectAttachment(depth ? TextureFormat.Depth24 : null);
        mask.enabled = true;
        render(f);
        expectAttachment(depth ? TextureFormat.Depth24Stencil8 : TextureFormat.Stencil);
        expectVisible(f, image, 24, 64, true);
        expectVisible(f, image, 64, 64, false);
        allocate.mockClear();
        image.enabled = false;
        render(f);
        expectAttachment(depth ? TextureFormat.Depth24 : null);
      } finally {
        allocate.mockRestore();
      }
    });
  }

  it("keeps a depth-only UI pass from requesting Forward stencil", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, {
      stencil: false,
      shaderCompiler: new ShaderCompiler()
    });
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const shader =
      Shader.find("Test/UIDepthOnly") ??
      Shader.create(`Shader "Test/UIDepthOnly" {
      SubShader "Default" { UsePass "Pipeline/DepthOnly/Default/DepthOnly" }
    }`)!;
    const mask = addRect(f.ui, outside, 20);
    addImage(f, mask.entity).setMaterial(new Material(f.engine, shader));
    const allocate = vi.spyOn(f.engine._renderTargetPool, "allocateRenderTarget");
    try {
      render(f);
      expect((camera.shaderData.getTexture("camera_DepthTexture") as Texture2D).format).toBe(
        TextureFormat.Depth24Stencil8
      );
      const colorTargets = allocate.mock.calls.filter(([, , color]) => color !== null);
      expect(colorTargets.map(([, , , attachment]) => attachment)).toEqual([TextureFormat.Depth24]);
    } finally {
      allocate.mockRestore();
    }
  });

  for (const alpha of [false, true]) {
    it(`preserves screen RGBA when switching to masked Overlay (alpha=${alpha})`, async () => {
      const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { stencil: false, alpha });
      f.engine.sceneManager.activeScene.background.solidColor.set(0.2, 0.4, 0.6, 0.5);
      const hole = addStencilHole(f, f.ui, 20);
      const image = addImage(f, hole.entity);
      image.color.a = 0.5;
      hole.enabled = false;
      render(f);
      const background = pixel(f, 64, 2);
      const blended = pixel(f, 30, 64);
      expect(background[0]).toBeGreaterThan(0);
      expect(background[3]).toBe(alpha ? 128 : 255);
      hole.enabled = true;
      render(f);
      expect(getGL(f).getError()).toBe(getGL(f).NO_ERROR);
      expect(pixel(f, 64, 64)).toEqual(background);
      // The transparent RGBA8 layer rounds premultiplied RGB and alpha before the screen blend.
      const masked = pixel(f, 30, 64);
      for (let channel = 0; channel < 4; channel++) {
        expect(Math.abs(masked[channel] - blended[channel])).toBeLessThanOrEqual(1);
      }
    });
  }

  it.each([false, true])(
    "preserves existing screen depth results when a sibling starts using stencil (existing depth=%s)",
    async (existingDepth) => {
      const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { existingDepth });
      expect(getGL(f).getContextAttributes()!.depth).toBe(existingDepth);
      const blue = new UnlitMaterial(f.engine);
      blue.isTransparent = true;
      blue.shaderData.setInt("depthWriteEnabled", 1);
      blue.baseColor.set(0, 0, 1, 1);
      addImage(f, f.ui).setMaterial(blue);
      const top = addImage(f, f.ui);
      const hole = addStencilHole(f, f.ui, 8, 50);
      const masked = addImage(f, hole.entity);
      (masked.entity.transform as UITransform).size.set(18, 18);
      for (const enabled of [false, true]) {
        hole.enabled = enabled;
        f.engine._hardwareRenderer.clearRenderTarget(f.engine, CameraClearFlags.Depth, null);
        render(f);
        expect(Array.from(pixel(f, 64, 64))).toEqual(existingDepth ? [0, 0, 255, 255] : [255, 0, 0, 255]);
        expectClick(f, top, 64, 64, true);
      }
    }
  );

  it.each([true, false])(
    "composites without copying the background across masked Overlay canvases (alpha=%s)",
    async (alpha) => {
      const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { stencil: false, alpha });
      f.root.findByName("camera")!.getComponent(Camera)!.enabled = false;
      const background = addImage(f, f.ui);
      background.color.set(0, 0, 1, 0.5);

      for (const order of [1, 2]) {
        const canvas = f.root.createChild("overlay").addComponent(UICanvas);
        canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
        canvas.referenceResolution.set(128, 128);
        canvas.sortOrder = order;
        const group = canvas.entity.createChild("group");
        group.transform.setPosition(order === 1 ? -32 : 32, 0, 0);
        const hole = addStencilHole(f, group, 8);
        addSizedImage(f, hole.entity, 24, 24);
      }

      const gl = getGL(f);
      const copy = vi.spyOn(f.engine._hardwareRenderer, "copyRenderTargetToSubTexture");
      const blit = vi.spyOn(gl, "blitFramebuffer");
      const copyTex = vi.spyOn(gl, "copyTexSubImage2D");
      try {
        for (let i = 0; i < 2; i++) {
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          render(f);
          expect(copy).not.toHaveBeenCalled();
          expect(blit).not.toHaveBeenCalled();
          expect(copyTex).not.toHaveBeenCalled();
          for (const x of [32, 96]) {
            expect(Array.from(pixel(f, x, 64))).toEqual([0, 0, 127, alpha ? 128 : 255]);
            expect(Array.from(pixel(f, x + 8, 64))).toEqual([255, 0, 0, 255]);
          }
          expect(gl.getError()).toBe(gl.NO_ERROR);
        }
      } finally {
        copy.mockRestore();
        blit.mockRestore();
        copyTex.mockRestore();
      }
    }
  );

  it("maps UI fragment coordinates using an eye camera's framebuffer dimensions", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    // Right eye of a 302 × 181 framebuffer on the fixture's 128 × 128 canvas.
    camera._cameraType = CameraType.XRRightCamera;
    camera.viewport.set(0.5, 0, 0.5, 1);
    camera.pixelViewport.set(151, 0, 151, 181);
    const context = f.engine._renderContext;
    context.camera = camera;
    context.setRenderTarget(null, new Vector4(0.25, 0.1, 0.5, 0.5));

    const { x, y, z, w } = camera.shaderData.getVector4("camera_UIFragCoordToNDC");
    // GL truncates the pass viewport to (75, 72, 151, 90).
    expect(75 * x + z).toBeCloseTo(-1);
    expect(72 * y + w).toBeCloseTo(-1);
    expect(226 * x + z).toBeCloseTo(1);
    expect(162 * y + w).toBeCloseTo(1);
  });

  it("uses the surviving XY plane of a rotated canvas under a flattened parent", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const root = f.ui.parent!;
    const camera = root.findByName("camera")!.getComponent(Camera)!;
    camera.entity.transform.setPosition(64, 64, 85);
    camera.farClipPlane = 1000;
    const holder = root.createChild("flat parent");
    holder.transform.setPosition(64, 64, 0);
    holder.transform.setScale(1, 1, 0);
    holder.transform.setRotation(21, 27, 6);
    holder.addChild(f.ui);
    f.ui.transform.setPosition(0, 0, 0);
    f.ui.transform.setRotation(14, 32, 15);
    const mask = addRect(f.ui, inside, 24);
    const image = addImage(f, mask.entity);
    for (const mode of [inside, outside]) {
      mask.mode = mode;
      expectVisible(f, image, 64, 64, mode === inside);
      expectVisible(f, image, 92, 64, mode === outside);
    }
  });

  it("resolves sibling clipping once per traversal and refreshes it for same-frame input", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const mask = addRect(f.ui, inside, 40);
    const first = addImage(f, mask.entity);
    const top = addImage(f, mask.entity);
    const canvas = f.ui.getComponent(UICanvas)!;
    const ray = new Ray(new Vector3(64, 64, 10), new Vector3(0, 0, -1));
    const hit = new UIHitResult();
    render(f);
    expect(first._clipScope).toBe(top._clipScope);
    const geometry = vi.spyOn(top._clipScope.planes[0], "resolve");
    render(f);
    expect(geometry).toHaveBeenCalledTimes(1);
    expect(canvas._raycast(ray, hit, 100, Layer.Everything)).toBe(true);
    expect(hit.entity).toBe(top.entity);
    mask.mode = outside;
    geometry.mockClear();
    expect(canvas._raycast(ray, hit, 100, Layer.Everything)).toBe(false);
    expect(geometry).not.toHaveBeenCalled();
    geometry.mockRestore();
    mask.entity.transform.setPosition(32, 0, 0);
    expect(canvas._raycast(ray, hit, 100, Layer.Everything)).toBe(true);
    expect(hit.entity).toBe(top.entity);
    f.ui.addChild(first.entity);
    mask.entity.transform.setPosition(0, 0, 0);
    expect(canvas._raycast(ray, hit, 100, Layer.Everything)).toBe(true);
    expect(hit.entity).toBe(first.entity);
  });

  it("binds Overlay stencil only for a masked Transparent Forward pass", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, {
      stencil: false,
      shaderCompiler: new ShaderCompiler()
    });
    const image = addImage(f, addStencilHole(f, f.ui, 20).entity);
    const uiMaterial = image.getMaterial()!;
    const depthShader =
      Shader.find("Test/UIDepthOnly") ??
      Shader.create(`Shader "Test/UIDepthOnly" {
        SubShader "Default" { UsePass "Pipeline/DepthOnly/Default/DepthOnly" }
      }`)!;
    const opaque = new UnlitMaterial(f.engine);
    const bind = vi.spyOn(f.engine._hardwareRenderer, "activeRenderTarget");
    try {
      for (const material of [new Material(f.engine, depthShader), opaque, uiMaterial, opaque]) {
        image.setMaterial(material);
        bind.mockClear();
        render(f);
        const draws = material === uiMaterial;
        expect(bind.mock.calls.filter(([target]) => target?._depthFormat === TextureFormat.Stencil)).toHaveLength(
          draws ? 1 : 0
        );
        expect(pixel(f, 30, 64)[0]).toBe(draws ? 255 : 0);
        expect(pixel(f, 64, 64)[0]).toBe(0);
      }
    } finally {
      bind.mockRestore();
    }
  });

  for (const mode of [inside, outside]) {
    it(`intersects the sheared mask plane when the receiver moves in Z (mode=${mode})`, async () => {
      const f = await createFixture(CanvasRenderMode.WorldSpace);
      const root = f.ui.parent!;
      const camera = root.findByName("camera")!.getComponent(Camera)!;
      camera.entity.transform.setPosition(64, 64, 128);
      camera.farClipPlane = 512;
      const holder = root.createChild("scaled holder");
      holder.transform.setPosition(64, 64, 0);
      holder.transform.setScale(2, 1, 1);
      holder.addChild(f.ui);
      f.ui.transform.setPosition(0, 0, 0);
      f.ui.transform.setRotation(0, 45, 0);
      const image = addImage(f, addRect(f.ui, mode, 10).entity);
      image.entity.transform.setPosition(0, 0, 20);
      // The receiver moves to x=92.3, while the projected mask stays centered at x=64.
      expectVisible(f, image, 64, 64, mode === inside);
      expectVisible(f, image, 92, 64, mode === outside);
      expectVisible(f, image, 104, 64, mode === outside);
      // Flattening Z moves the image center back to x=64 and leaves its XY plane valid.
      f.ui.transform.setScale(1, 1, 0);
      expectVisible(f, image, 64, 64, mode === inside);
      expectVisible(f, image, 76, 64, mode === outside);
    });
  }

  it("draws overlapping Outside sprite masks only once per pixel", async () => {
    const f = await createFixture();
    const a = f.ui.createChild("a").addComponent(UIMask);
    a.shape = spriteShape(f.sprite);
    (a.entity.transform as UITransform).size.set(64, 100);
    a.entity.transform.setPosition(-16, 0, 0);
    const b = a.entity.createChild("b").addComponent(UIMask);
    b.shape = spriteShape(f.sprite);
    (b.entity.transform as UITransform).size.set(64, 100);
    b.entity.transform.setPosition(32, 0, 0);
    const hole = addRect(b.entity, outside, 8, 16);
    const image = addImage(f, hole.entity, -32);
    a.mode = b.mode = outside;
    image.color.a = 0.5;
    render(f);
    const alphaBlendedRed = pixel(f, 8, 64)[0];
    expect(alphaBlendedRed).toBeGreaterThan(0);
    expect(alphaBlendedRed).toBeLessThan(220);
    for (const x of [8, 12, 120]) {
      expect(pixel(f, x, 64)[0]).toBe(alphaBlendedRed);
      expectClick(f, image, x + 0.5, 64.5, true);
    }
    expectVisible(f, image, 64, 64, false, false);
    expectVisible(f, image, 96, 64, false, false);
  });

  it("skips empty Outside ancestors", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay);
    let parent = f.ui;
    for (let i = 0; i < 513; i++) parent = addRect(parent, outside, 0).entity;
    const image = addImage(f, parent);
    expectVisible(f, image, 64, 64, true);
    // No active stencil rectangles are derived from empty constraints.
    expect(image._clipScope.planes.length).toBe(0);
  });

  it("clips perspective rays at the mask plane when the receiver moves forward", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.farClipPlane = 512;
    camera.entity.transform.setPosition(64, 64, 128);
    const outer = addRect(f.ui, inside, 100);
    const hole = addRect(outer.entity, outside, 40);
    const image = addImage(f, hole.entity);
    image.entity.transform.setPosition(0, 0, 64);
    // The ray through x=48 reaches world x=32 on z=0, inside the outer window only.
    // At x=20 it misses both masks, and at x=56 it reaches the hole at world x=48.
    expectVisible(f, image, 48, 64, true);
    expectVisible(f, image, 56, 64, false);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 20, 64, false);
    expectVisible(f, image, 108, 64, false);
    expectVisible(f, image, 4, 64, false);
  });

  for (const [label, rx, ry, rz] of [
    ["yaw=-90", 0, -90, 0],
    ["pitch=-30,yaw=-90", -30, -90, 0],
    ["roll=45", 0, 0, 45]
  ] as const) {
    it(`clips Inside and Outside in root canvas local XY for rotated ScreenSpaceCamera (${label})`, async () => {
      const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera);
      const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
      camera.entity.transform.setPosition(12, -8, 25);
      camera.entity.transform.setRotation(rx, ry, rz);

      // Outer Inside covers canvas local x=-50..50 (screen x=14..114);
      // Inner Outside covers canvas local x=-20..20 (screen x=44..84).
      const outer = addRect(f.ui, inside, 100);
      const hole = addRect(outer.entity, outside, 40);
      const image = addImage(f, hole.entity);

      expectVisible(f, image, 64, 64, false);
      expectVisible(f, image, 28, 64, true);
      expectVisible(f, image, 100, 64, true);
      expectVisible(f, image, 6, 64, false);
      expectVisible(f, image, 122, 64, false);
    });
  }

  it("clips Inside and Outside in root canvas local XY for 3D-rotated WorldSpace canvas", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    camera.entity.transform.setPosition(10, 5, -3);
    camera.entity.transform.setRotation(0, -90, 0);
    f.ui.transform.setPosition(20, 5, -3);
    f.ui.transform.setRotation(0, -90, 0);

    const outer = addRect(f.ui, inside, 100);
    const hole = addRect(outer.entity, outside, 40);
    const image = addImage(f, hole.entity);

    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 28, 64, true);
    expectVisible(f, image, 100, 64, true);
    expectVisible(f, image, 6, 64, false);
    expectVisible(f, image, 122, 64, false);
  });

  it("clips UI Text with UIMask Inside under rotated ScreenSpaceCamera", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera);
    f.ui.getComponent(UICanvas)!.referenceResolutionPerUnit = 100;
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    camera.entity.transform.setRotation(0, -90, 0);

    // Mask covers the right half (canvas local x=0..64, screen x=64..128).
    const mask = addRect(f.ui, inside, 64, 32);
    const textEntity = mask.entity.createChild("text");
    (textEntity.transform as UITransform).size.set(120, 100);
    textEntity.transform.setPosition(-32, 0, 0);
    const text = textEntity.addComponent(Text);
    text.text = "MMMM";
    text.fontSize = 40;
    text.color.set(1, 0, 0, 1);

    render(f);
    const pixels = new Uint8Array(128 * 128 * 4);
    const gl = getGL(f);
    gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let leftLit = 0;
    let rightLit = 0;
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 62; x++) {
        if (pixels[(y * 128 + x) * 4] > 0) leftLit++;
      }
      for (let x = 66; x < 128; x++) {
        if (pixels[(y * 128 + x) * 4] > 100) rightLit++;
      }
    }
    expect(leftLit).toBe(0);
    expect(rightLit).toBeGreaterThan(10);
  });

  it("keeps coplanar graphics with the same holes batchable", async () => {
    const f = await createFixture();
    const hole = addRect(f.ui, outside, 40);
    const left = addImage(f, hole.entity, -32);
    const right = addImage(f, hole.entity, 32);
    (left.entity.transform as UITransform).size.set(64, 100);
    (right.entity.transform as UITransform).size.set(64, 100);
    expectVisible(f, left, 24, 64, true);
    expectVisible(f, right, 104, 64, true);
    expectVisible(f, right, 64, 64, false);
    expect(f.ui.getComponent(UICanvas)!._batchedRenderElements).toHaveLength(1);
  });

  it("does not combine stencil coverage from overlapping graphics on different planes", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace);
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    camera.isOrthographic = false;
    camera.fieldOfView = 90;
    camera.farClipPlane = 512;
    camera.entity.transform.setPosition(64, 64, 128);
    const background = addImage(f, f.ui);
    background.color.set(0, 0, 1, 1);
    const hole = addRect(f.ui, outside, 40);
    const foreground = addImage(f, hole.entity);
    foreground.entity.transform.setPosition(0, 0, 64);
    for (const x of [20, 48, 56, 64]) {
      const throughHole = x >= 54 && x <= 74;
      render(f);
      expect(Array.from(pixel(f, x, 64))).toEqual(throughHole ? [0, 0, 255, 255] : [255, 0, 0, 255]);
      expectClick(f, foreground, x, 64, !throughHole);
      expectClick(f, background, x, 64, throughHole);
    }
  });

  it("renders Outside on Overlay without a scene camera and clears it between canvases", async () => {
    const f = await createFixture();
    f.ui.parent!.findByName("camera")!.destroy();
    const hole = addRect(f.ui, outside, 40);
    const image = addImage(f, hole.entity);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 24, 64, true);
    const second = f.ui.parent!.createChild("secondCanvas");
    const canvas = second.addComponent(UICanvas);
    canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
    canvas.referenceResolution.set(128, 128);
    canvas.referenceResolutionPerUnit = 1;
    canvas.sortOrder = 1;
    const other = addImage(f, second);
    (other.entity.transform as UITransform).size.set(20, 20);
    expectVisible(f, other, 64, 64, true);
    expectVisible(f, image, 24, 64, true);
  });

  it("preserves SpriteMask layer selection before and after Outside UI draws", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceCamera);
    const root = f.ui.parent!;
    const spriteMask = root.createChild("spriteMask").addComponent(SpriteMask);
    spriteMask.entity.transform.setPosition(64, 64, 0);
    spriteMask.sprite = f.sprite;
    spriteMask.width = spriteMask.height = 128;
    spriteMask.influenceLayers = SpriteMaskLayer.Layer1;
    const sprites = [16, 112].map((x, i) => {
      const sprite = root.createChild("sprite").addComponent(SpriteRenderer);
      sprite.entity.transform.setPosition(x, 64, 0);
      sprite.sprite = f.sprite;
      sprite.width = sprite.height = 16;
      sprite.color.set(0, 0, 1, 1);
      sprite.priority = i ? 1 : -1;
      sprite.maskLayer = SpriteMaskLayer.Layer1;
      sprite.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
      return sprite;
    });
    const hole = addRect(f.ui, outside, 20);
    const image = addImage(f, hole.entity);
    (image.entity.transform as UITransform).size.set(60, 80);
    expectVisible(f, image, 64, 64, false);
    expectVisible(f, image, 44, 64, true);
    for (const x of [16, 112]) expect(pixel(f, x, 64)[2]).toBeGreaterThan(220);
    for (const sprite of sprites) sprite.maskLayer = SpriteMaskLayer.Layer0;
    render(f);
    for (const x of [16, 112]) expect(pixel(f, x, 64)[2]).toBe(0);
    for (const sprite of sprites) sprite.maskInteraction = SpriteMaskInteraction.VisibleOutsideMask;
    render(f);
    for (const x of [16, 112]) expect(pixel(f, x, 64)[2]).toBeGreaterThan(220);
  });

  it("clips Text with Outside and clears cloned shader state after reparenting", async () => {
    const f = await createFixture();
    f.ui.getComponent(UICanvas)!.referenceResolutionPerUnit = 100;
    const outer = addRect(f.ui, inside, 100);
    const hole = addRect(outer.entity, outside, 20);
    const text = hole.entity.createChild("text").addComponent(Text);
    (text.entity.transform as UITransform).size.set(120, 100);
    text.text = "MMMM";
    text.fontSize = 40;
    text.color.set(1, 0, 0, 1);
    text.raycastEnabled = true;
    render(f);
    const pixels = new Uint8Array(128 * 128 * 4);
    const gl = getGL(f);
    gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let visibleGlyphs = 0;
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        if (x >= 54 && x < 74) expect(pixels[(y * 128 + x) * 4]).toBe(0);
        else if (pixels[(y * 128 + x) * 4] > 100) visibleGlyphs++;
      }
    }
    expect(visibleGlyphs).toBeGreaterThan(10);
    expectClick(f, text, 64, 64, false);
    expectClick(f, text, 32, 64, true);
    text.enabled = false;
    const source = addImage(f, hole.entity);
    render(f); // Populate ShaderData before cloning.
    const cloneEntity = source.entity.clone();
    outer.entity.addChild(cloneEntity);
    source.enabled = false;
    const clone = cloneEntity.getComponent(Image)!;
    expectVisible(f, clone, 64, 64, true);
    expectVisible(f, clone, 4, 64, false);
  });
});

// Read the camera depth texture through a regular sampler on WebGL2.
function showDepth(f: Fixture, texture: Texture2D): Material {
  const overlay = f.ui.parent!.createChild("depth preview").addComponent(UICanvas);
  overlay.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  overlay.referenceResolution.set(128, 128);
  overlay.referenceResolutionPerUnit = 1;
  const shader =
    Shader.find("Test/UIMaskDepthPreview") ??
    Shader.create(`Shader "Test/UIMaskDepthPreview" {
    SubShader "Default" { Pass "Default" {
      Tags { pipelineStage = "Forward" }
      RenderQueueType = Transparent;
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      mat4 renderer_MVPMat;
      sampler2D material_DepthPreview;
      struct Attributes { vec3 POSITION; vec2 TEXCOORD_0; };
      struct Varyings { vec2 uv; };
      Varyings vert(Attributes attr) {
        Varyings v; v.uv = attr.TEXCOORD_0;
        gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); return v;
      }
      void frag(Varyings v) {
        float d = texture2D(material_DepthPreview, v.uv).r;
        gl_FragColor = vec4(d, d, d, 1.0);
      }
    } }
  }`)!;
  const material = new Material(f.engine, shader);
  material.shaderData.setTexture("material_DepthPreview", texture);
  // Display depth on the lower half; the upper half keeps the Forward color of the same frame.
  const preview = addImage(f, overlay.entity);
  (preview.entity.transform as UITransform).size.set(128, 64);
  preview.entity.transform.setPosition(0, -32, 0);
  preview.setMaterial(material);
  preview.raycastEnabled = false;
  return material;
}

describe("UI masks in the depth prepass", () => {
  it("clears the receiver's upper stencil bit on every depth prepass", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    camera.nearClipPlane = 2;
    camera.farClipPlane = 18;
    camera.clearFlags = CameraClearFlags.ColorDepth;
    const mask = addMask(f.ui, 64, 64);
    const image = addImage(f, mask.entity);
    const shader = Shader.create(`Shader "Test/DepthStencilReset" {
      SubShader "Default" { Pass "DepthOnly" {
        Tags { pipelineStage = "DepthOnly" }
        RenderQueueType = Opaque;
        DepthState = { Enabled = true; WriteEnabled = true; }
        RasterState = { CullMode = CullMode.Off; }
        CompareFunction userCompare; Number userWrite;
        StencilState = {
          Enabled = true; Mask = 128; ReferenceValue = 128; WriteMask = userWrite;
          CompareFunctionFront = userCompare; CompareFunctionBack = userCompare;
          PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
        }
        VertexShader = vert; FragmentShader = frag;
        mat4 renderer_MVPMat;
        struct Attributes { vec3 POSITION; };
        void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
        void frag() { }
      } }
    }`)!;
    const material = new Material(f.engine, shader);
    image.setMaterial(material);
    const preview = showDepth(f, f.sprite.texture!);
    class BindDepth extends Script {
      override onEndRender(camera: Camera) {
        const depth = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
        expect(depth.format).toBe(TextureFormat.Depth24Stencil8);
        preview.shaderData.setTexture("material_DepthPreview", depth);
      }
    }
    camera.entity.addComponent(BindDepth);
    for (const write of [false, true, false]) {
      material.shaderData.setFloat("userCompare", write ? CompareFunction.Always : CompareFunction.Equal);
      material.shaderData.setFloat("userWrite", write ? 128 : 0);
      render(f);
      const depth = pixel(f, 64, 32)[0];
      if (write) expect(depth / 255).toBeCloseTo(0.5, 2);
      else expect(depth).toBe(255);
      const target = f.engine.resourceManager
        .findResourcesByType(RenderTarget)
        .find((rt) => rt.depthTexture === camera.shaderData.getTexture("camera_DepthTexture"));
      expect(target?._hasStencilWritten).toBe(write);
      expect(f.engine._renderContext.stencilAttachment._hasStencilWritten).toBe(false);
    }
  });

  it("keeps a tilted sprite hole and its near/far boundaries in color, depth and input when a second sprite forces stencil", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, {
      stencil: false,
      shaderCompiler: new ShaderCompiler()
    });
    const camera = f.ui.parent!.findByName("camera")!.getComponent(Camera)!;
    camera.nearClipPlane = 2;
    camera.farClipPlane = 18;
    camera.msaaSamples = 1;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const full = addRect(f.ui, inside, 256);
    (full.entity.transform as UITransform).size.set(256, 256);
    full.enabled = false;
    full.shape = spriteShape(f.sprite);
    const hole = addRect(full.entity, outside, 80);
    hole.shape = spriteShape(f.sprite);
    hole.entity.transform.setRotation(0, 45, 0);
    const image = addImage(f, hole.entity);
    image.entity.transform.setRotation(0, -45, 0);

    // A depth-writing UI material opts both passes into the shader clip contract.
    const passes = ["Forward", "DepthOnly"]
      .map(
        (stage) => `
      Pass "${stage}" {
        Tags { pipelineStage = "${stage}", uiMask = "Shader" }
        RenderQueueType = Opaque;
        DepthState = { Enabled = true; WriteEnabled = true; }
        VertexShader = vert; FragmentShader = frag;
        #include "ShaderLibrary/UI/MaskClip.glsl"
        mat4 renderer_MVPMat;
        struct Attributes { vec3 POSITION; };
        void vert(Attributes attr) { gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); }
        void frag() {
          #ifdef RENDERER_UI_MASK
            clipUI();
          #endif
          gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
        }
      }`
      )
      .join("\n");
    const shader =
      Shader.find("Test/UIClipDepth") ??
      Shader.create(`Shader "Test/UIClipDepth" { SubShader "Default" { ${passes} } }`)!;
    image.setMaterial(new Material(f.engine, shader));
    let preview: Material | undefined;
    for (const stencil of [false, true, false]) {
      full.enabled = stencil;
      render(f);
      const element = f.ui.getComponent(UICanvas)!._renderElements[0];
      expect(element._usesUIStencil).toBe(stencil);
      const depth = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
      expect(depth.format).toBe(stencil ? TextureFormat.Depth24Stencil8 : TextureFormat.Depth24);
      if (preview) preview.shaderData.setTexture("material_DepthPreview", depth);
      else preview = showDepth(f, depth);
      render(f);
      // Axis depth on the mask is 10 + (x - 64). Only [56,72] lies between the clip planes.
      for (const x of [54, 56, 64, 71, 73]) {
        const solid = x < 56 || x >= 72;
        expect(pixel(f, x, 80)[0], `Forward at ${x}`).toBe(solid ? 255 : 0);
        expect(pixel(f, x, 40)[0] / 255, `DepthOnly at ${x}`).toBeCloseTo(solid ? 0.5 : 1, 2);
        expectClick(f, image, x + 0.5, 80.5, solid);
      }
    }
  });

  for (const kind of ["opaque", "alpha test", "forward only", "transparent", "3D only"] as const) {
    it(`preserves color and camera depth for ${kind}`, async () => {
      const f = await createFixture(CanvasRenderMode.WorldSpace, {
        stencil: false,
        shaderCompiler: new ShaderCompiler()
      });
      const writesUIDepth = kind === "opaque" || kind === "alpha test";
      const root = f.ui.parent!;
      const camera = root.findByName("camera")!.getComponent(Camera)!;
      camera.depthTextureMode = DepthTextureMode.PrePass;
      // Blue geometry behind the UI lets a hole reveal a real surface in both textures.
      camera.farClipPlane = 50;
      const mesh = root.createChild("background").addComponent(MeshRenderer);
      mesh.entity.transform.setPosition(64, 64, -20);
      mesh.mesh = PrimitiveMesh.createCuboid(f.engine, 128, 120, 2);
      const blue = new UnlitMaterial(f.engine);
      blue.baseColor.set(0, 0, 1, 1);
      mesh.setMaterial(blue);
      let hole: UIMask | undefined;
      if (kind !== "3D only") {
        const shape = f.ui.createChild("image mask").addComponent(UIMask);
        shape.shape = spriteShape(f.sprite);
        (shape.entity.transform as UITransform).size.set(80, 100);
        hole = addRect(shape.entity, outside, 20, -24);
        const image = addImage(f, hole.entity);
        if (writesUIDepth) {
          const red = new UnlitMaterial(f.engine);
          if (kind === "alpha test") red.alphaCutoff = 0.5;
          red.baseColor.set(1, 0, 0, 1);
          image.setMaterial(red);
        } else if (kind === "forward only") {
          const shader =
            Shader.find("Test/UIOpaqueForward") ??
            Shader.create(`Shader "Test/UIOpaqueForward" {
            SubShader "Default" { Pass "Default" {
              Tags { pipelineStage = "Forward" }
              RenderQueueType = Opaque;
              VertexShader = vert; FragmentShader = frag;
              mat4 renderer_MVPMat;
              struct Attributes { vec3 POSITION; };
              void vert(Attributes attr) { gl_Position = renderer_MVPMat * vec4(attr.POSITION, 1.0); }
              void frag() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }
            } }
          }`)!;
          image.setMaterial(new Material(f.engine, shader));
        }
      }
      render(f);
      const depth = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
      expect(depth.format).toBe(writesUIDepth ? TextureFormat.Depth24Stencil8 : TextureFormat.Depth24);
      showDepth(f, depth);
      // Moving the hole swaps the foreground and background samples from the preceding frame.
      hole?.entity.transform.setPosition(0, 0, 0);
      render(f);
      // Both strips sample the same columns: outside the image mask, retained UI, and inside the hole.
      for (const x of [12, 40, 64]) {
        const rgba = pixel(f, x, 80);
        const uiVisible = kind !== "3D only" && x === 40;
        expect([rgba[0], rgba[2]]).toEqual(uiVisible ? [255, 0] : [0, 255]);
        const actual = pixel(f, x, 40)[0] / 255;
        const distance = writesUIDepth && x === 40 ? 10 : 29;
        expect(actual).toBeCloseTo((distance - camera.nearClipPlane) / (50 - camera.nearClipPlane), 2);
      }
    });
  }
});

function addRect(parent: Entity, mode: UIMaskMode, width: number, x = 0): UIMask {
  const mask = addMask(parent, width, 100);
  mask.mode = mode;
  mask.entity.transform.setPosition(x, 0, 0);
  return mask;
}

function addStencilHole(f: Fixture, parent: Entity, width: number, x = 0): UIMask {
  const full = addRect(parent, inside, 256);
  (full.entity.transform as UITransform).size.set(256, 256);
  full.shape = spriteShape(f.sprite);
  const hole = addRect(full.entity, outside, width, x);
  hole.shape = spriteShape(f.sprite);
  return hole;
}

function addImage(f: Fixture, parent: Entity, x = 0): Image {
  return addSizedImage(f, parent, 128, 120, x);
}

function getGL(f: Fixture) {
  return f.engine._hardwareRenderer.gl;
}

function expectVisible(f: Fixture, image: Image, x: number, y: number, visible: boolean, opaque = true): void {
  render(f);
  const color = pixel(f, x, y);
  expect(color[0] > (opaque ? 220 : 0), `render at (${x}, ${y})`).toBe(visible);
  expectClick(f, image, x + 0.5, y + 0.5, visible);
}
