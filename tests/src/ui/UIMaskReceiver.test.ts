import {
  Camera,
  CameraClearFlags,
  ColorWriteMask,
  DepthTextureMode,
  Font,
  Logger,
  Material,
  RenderQueueType,
  RenderTarget,
  ShaderMacro,
  Texture2D,
  TextureFormat
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Text, UICanvas, UIMaskMode, UIMaskShape, UITransform } from "@galacean/engine-ui";
import { describe, expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  createCustomShader,
  expectClick,
  expectVisible,
  pixel,
  render,
  setSpriteMask,
  type Fixture
} from "./uiMaskFixture";

describe("UIMask custom receivers and target fallbacks", () => {
  it("clips Image and every Text atlas using the rectangle vertex attribute", async () => {
    const f = await createFixture();
    const canvas = f.ui.getComponent(UICanvas)!;
    canvas.referenceResolutionPerUnit = 100;
    const mask = addMask(f.ui, 128, 16);
    const image = addImage(f, mask.entity, 128, 128);
    const text = mask.entity.createChild("label").addComponent(Text);
    (text.entity.transform as UITransform).size.set(120, 90);
    text.font = new Font(f.engine, "sans-serif");
    text.fontSize = 46;
    text.color.set(0, 1, 0, 1);
    const readText = () => {
      const gl = f.engine._hardwareRenderer.gl;
      const frame = new Uint8Array(128 * 128 * 4);
      gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      return frame.filter((_, i) => i % 4 === 1);
    };

    // Use the same glyphs on one atlas as the reference, clipped to the central 16 rows.
    mask.enabled = false;
    text.text = "Wi";
    render(f);
    const expected = readText();
    expected.fill(0, 0, 56 * 128).fill(0, 72 * 128);
    expect(expected.some(Boolean)).toBe(true);

    mask.enabled = true;
    text.font = new Font(f.engine, "sans-serif");
    text.text = "W";
    render(f);
    // Simulate a full atlas so the next glyph lands on a second page.
    const full = vi.spyOn(text._getSubFont()["_fontAtlases"][0], "uploadCharTexture").mockReturnValueOnce(false);
    text.text = "Wi";
    render(f);
    full.mockRestore();

    const glyphs = canvas._batchedRenderElements.filter((e) => e.component === text);
    expect(glyphs).toHaveLength(2);
    expect(glyphs[0].texture).not.toBe(glyphs[1].texture);
    for (const { texture, shaderData } of glyphs) {
      expect(shaderData!.getProperties().map((p) => p.name)).toEqual(["renderElement_TextTexture"]);
      expect(shaderData!.getTexture("renderElement_TextTexture")).toBe(texture);
    }
    const rectMask = ShaderMacro.getByName("RENDERER_UI_RECT_MASK");
    for (const renderer of [image, text]) {
      expect(renderer._globalShaderMacro.isEnable(rectMask)).toBe(true);
      expect(renderer.shaderData.getVector4("renderer_UIMaskBounds")).toBeUndefined();
    }
    expect(readText()).toEqual(expected);
  });

  it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.ScreenSpaceCamera, CanvasRenderMode.WorldSpace])(
    "keeps disjoint masks visible when the built-in pass switches between Shader and Stencil (mode=%i)",
    async (mode) => {
      const f = await createFixture(mode, { stencil: false });
      const canvas = f.ui.getComponent(UICanvas)!;
      // Force an internal target so the camera must request its stencil attachment.
      if (mode !== CanvasRenderMode.ScreenSpaceOverlay) canvas.camera.opaqueTextureEnabled = true;
      const images = [-32, 32].map((x) => {
        const mask = addMask(f.ui, 16, 16);
        mask.entity.transform.setPosition(x, 0, 0);
        return addImage(f, mask.entity, 40, 40);
      });
      const pass = images[0].getMaterial()!.shader.subShaders[0].passes[0];
      const tag = pass.getTagValue("uiMask");
      const check = (batches: number) => {
        render(f);
        expect([32, 44, 84, 96].map((x) => pixel(f, x, 64)[0])).toEqual([255, 0, 0, 255]);
        expect(canvas._batchedRenderElements).toHaveLength(batches);
      };
      check(1);
      pass.deleteTag("uiMask");
      try {
        check(2);
      } finally {
        pass.setTag("uiMask", tag);
      }
      check(1);
    }
  );

  it.each([CanvasRenderMode.ScreenSpaceOverlay, CanvasRenderMode.WorldSpace])(
    "requires uiMask = Shader tag for custom passes and skips when untagged or exceeding Shader capacity (mode=%i)",
    async (mode) => {
      const f = await createFixture(mode, { shaderCompiler: new ShaderCompiler() });
      const outer = addMask(f.ui, 64, 64);
      const inner = addMask(outer.entity, 48, 48);
      const image = addImage(f, inner.entity, 120, 120);

      // Untagged custom pass -> skipped in both rendering and picking.
      image.setMaterial(new Material(f.engine, createCustomShader(`Test/Untagged_${mode}`, false)));
      render(f);
      expect(image._globalShaderMacro.isEnable(ShaderMacro.getByName("RENDERER_UI_MASK"))).toBe(false);
      expect(pixel(f, 64, 64)[0]).toBe(0);
      expectClick(f, image, 64, 64, false);

      // An empty Outside mask leaves the untagged draw unclipped. An empty Inside mask culls it.
      outer.enabled = false;
      setSpriteMask(inner, null);
      inner.mode = UIMaskMode.VisibleOutside;
      expectVisible(f, image, 64, 64, true);
      inner.mode = UIMaskMode.VisibleInside;
      expectVisible(f, image, 64, 64, false);
      inner.shape = UIMaskShape.Rect;
      outer.enabled = true;

      // Tagged custom pass -> Shader clipped in both rendering and picking.
      image.setMaterial(new Material(f.engine, createCustomShader(`Test/Tagged_${mode}`, true)));
      expectVisible(f, image, 64, 64, true);
      expectVisible(f, image, 10, 64, false);

      // 2 Sprite masks exceed Shader capacity -> custom pass safely skipped (no Stencil fallback).
      setSpriteMask(outer, f.sprite);
      setSpriteMask(inner, f.sprite);
      render(f);
      expect(pixel(f, 64, 64)[0]).toBe(0);
      expectClick(f, image, 64, 64, false);
    }
  );

  it("enforces shared mode across Overlay transparent Forward passes and supports replacement shaders", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    const extraUntagged = `Pass "Extra" {
      Tags { pipelineStage = "Forward" }
      RenderQueueType = Transparent;
      VertexShader = v;
      FragmentShader = f;
      mat4 renderer_MVPMat;
      struct A { vec3 POSITION; };
      void v(A a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void f() { gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }
    }`;
    const mask = addMask(f.ui, 48, 48);
    const image = addImage(f, mask.entity, 120, 120);
    image.setMaterial(new Material(f.engine, createCustomShader("Test/OverlayMultiPass", true, extraUntagged)));
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(0);
    expect(pixel(f, 64, 64)[1]).toBe(0);

    // Destroying custom material falls back cleanly to built-in default UI material.
    image.getMaterial()!.destroy(true);
    expectVisible(f, image, 64, 64, true);
    expectVisible(f, image, 10, 64, false);

    // Camera replacement shader drives clip classification for both rendering and picking.
    const camFixture = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const cam = camFixture.root.findByName("camera")!.getComponent(Camera)!;
    const camMask = addMask(camFixture.ui, 48, 48);
    const camImg = addImage(camFixture, camMask.entity, 120, 120);
    const defaultMaterial = camImg.getMaterial();
    camImg.setMaterial(new Material(camFixture.engine, createCustomShader("Test/OriginalUntagged", false)));
    cam.setReplacementShader(createCustomShader("Test/ReplacementTagged", true));
    expectVisible(camFixture, camImg, 64, 64, true);
    expectVisible(camFixture, camImg, 10, 64, false);
    camImg.setMaterial(defaultMaterial);
    cam.setReplacementShader(createCustomShader("Test/ReplacementUntagged", false));
    render(camFixture);
    expect(pixel(camFixture, 64, 64)[0]).toBe(0);
    expectClick(camFixture, camImg, 64, 64, false);
  });

  it("clips the transparent queue clone and skips the untagged opaque pass of the same UI draw", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, {
      stencil: false,
      shaderCompiler: new ShaderCompiler()
    });
    const outer = setSpriteMask(addMask(f.ui, 64, 64), f.sprite);
    const inner = setSpriteMask(addMask(outer.entity, 40, 40), f.sprite);
    const image = addImage(f, inner.entity, 120, 120);
    image.color.set(0, 1, 0, 1);
    const shader = createCustomShader("Test/MaskedQueueClone", false, 'UsePass "2D/UIDefault/Default/Default"');
    shader.subShaders[0].passes[0]._renderState.renderQueueType = RenderQueueType.Opaque;
    image.setMaterial(new Material(f.engine, shader));
    const opaqueProgram = vi.spyOn(shader.subShaders[0].passes[0], "_getShaderProgram");
    const macro = ShaderMacro.getByName("RENDERER_UI_MASK");

    render(f);
    // Only the built-in UI pass can draw this chain using stencil.
    expect(image._globalShaderMacro.isEnable(macro)).toBe(false);
    expect([...pixel(f, 64, 64)]).toEqual([0, 255, 0, 255]);
    expect([...pixel(f, 16, 64)]).toEqual([0, 0, 0, 255]);

    // The renderer enables clipping, but the untagged pass must still be skipped.
    inner.enabled = false;
    render(f);
    expect(image._globalShaderMacro.isEnable(macro)).toBe(true);
    expect(opaqueProgram).not.toHaveBeenCalled();
    expect([...pixel(f, 64, 64)]).toEqual([0, 255, 0, 255]);
    expect([...pixel(f, 16, 64)]).toEqual([0, 0, 0, 255]);

    outer.enabled = false;
    render(f);
    expect(image._globalShaderMacro.isEnable(macro)).toBe(false);
    expect(opaqueProgram).toHaveBeenCalled();
    opaqueProgram.mockRestore();
  });

  it("clips an opaque Forward pass using its offset viewport after a depth prepass", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const target = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24);
    camera.renderTarget = target;
    camera.viewport.set(0.5, 0, 0.5, 1);
    camera.depthTextureMode = DepthTextureMode.PrePass;
    const image = addImage(f, addMask(f.ui, 32, 32).entity, 120, 120);
    const shader = createCustomShader("Test/MaskedOffsetViewport", true);
    shader.subShaders[0].passes[0]._renderState.renderQueueType = RenderQueueType.Opaque;
    image.setMaterial(new Material(f.engine, shader));
    try {
      camera.render();
      // The depth viewport starts at x=0. The Forward viewport starts at x=64 and centers the mask at x=96.
      const rgba = new Uint8Array(64 * 4);
      color.getPixelBuffer(64, 64, 64, 1, 0, rgba);
      expect([rgba[15 * 4], rgba[16 * 4], rgba[47 * 4], rgba[48 * 4]]).toEqual([0, 255, 255, 0]);
    } finally {
      camera.renderTarget = null;
      target.destroy(true);
      color.destroy(true);
    }
  });

  it("ignores the assigned camera's replacement shader when picking an Overlay", async () => {
    const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
    const mask = addMask(f.ui, 48, 48);
    const image = addImage(f, mask.entity, 120, 120);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.setReplacementShader(createCustomShader("Test/OverlayReplacementUntagged", false));
    expectVisible(f, image, 64, 64, true);

    const canvas = f.ui.getComponent(UICanvas)!;
    canvas.renderMode = CanvasRenderMode.ScreenSpaceCamera;
    camera.enabled = false;
    expectVisible(f, image, 64, 64, true);
  });

  it("preserves custom StencilState under Shader clipping and warns/skips Stencil when camera RT lacks stencil", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;

    // 1. Custom StencilState write + read alongside Shader UIMask.
    const mask = addMask(f.ui, 80, 80);
    const writer = addImage(f, mask.entity, 40, 40);
    const writeStencil = `StencilState = {
      Enabled = true; ReferenceValue = 5;
      CompareFunctionFront = CompareFunction.Always; CompareFunctionBack = CompareFunction.Always;
      PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
    }`;
    writer.setMaterial(new Material(f.engine, createCustomShader("Test/CustomStencilWrite", true, "", writeStencil)));

    const reader = addImage(f, mask.entity, 80, 80);
    const readStencil = `StencilState = {
      Enabled = true; ReferenceValue = 5; WriteMask = 0;
      CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal;
    }`;
    reader.setMaterial(new Material(f.engine, createCustomShader("Test/CustomStencilRead", true, "", readStencil)));
    render(f);
    expect(pixel(f, 64, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 34, 64)[0]).toBe(0);

    // 2. Camera external RenderTarget without Stencil warns once and skips Stencil-backed UIMask.
    writer.enabled = reader.enabled = false;
    const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const rt = new RenderTarget(f.engine, 128, 128, color, null);
    camera.renderTarget = rt;
    const m2 = addMask(mask.entity, 80, 80);
    setSpriteMask(mask, f.sprite);
    setSpriteMask(m2, f.sprite);
    const builtin = addImage(f, m2.entity, 120, 120);
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    try {
      render(f);
      render(f);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(f.ui.getComponent(UICanvas)!._renderElements.some((e) => e.component === builtin)).toBe(true);
      const pixels = new Uint8Array(128 * 128 * 4);
      color.getPixelBuffer(0, 0, 128, 128, 0, pixels);
      expect(pixels[(64 * 128 + 64) * 4]).toBe(0);
    } finally {
      warn.mockRestore();
      camera.renderTarget = null;
      rt.destroy(true);
      color.destroy(true);
    }
  });

  it("clears UI stencil directly unless the render target holds material stencil values", async () => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const writer = addImage(f, f.ui, 32, 32, -36);
    const writeShader = createCustomShader(
      "Test/StencilBeforeUIMask",
      false,
      "",
      `StencilState = {
      Enabled = true; ReferenceValue = 128; WriteMask = 128;
      CompareFunctionFront = CompareFunction.Always; CompareFunctionBack = CompareFunction.Always;
      PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
    }`
    );
    writeShader.subShaders[0].passes[0]._renderState.blendState.targetBlendState.colorWriteMask = ColorWriteMask.None;
    writer.setMaterial(new Material(f.engine, writeShader));
    const outer = setSpriteMask(addMask(f.ui, 60, 60), f.sprite);
    const inner = setSpriteMask(addMask(outer.entity, 60, 60), f.sprite);
    addImage(f, inner.entity, 120, 120);
    const reader = addImage(f, f.ui, 120, 120);
    const readShader = createCustomShader(
      "Test/StencilAfterUIMask",
      false,
      "",
      `StencilState = {
      Enabled = true; ReferenceValue = 128; Mask = 128; WriteMask = 0;
      CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal;
    }`
    );
    reader.setMaterial(new Material(f.engine, readShader));

    const clear = vi.spyOn(f.engine._hardwareRenderer, "clearRenderTarget");
    writer.enabled = reader.enabled = false;
    render(f);
    expect(clear.mock.calls.filter(([, flags]) => flags === CameraClearFlags.Stencil)).toHaveLength(1);
    expect(pixel(f, 28, 64)[0]).toBe(0);
    expect(pixel(f, 64, 64)[0]).toBeGreaterThan(220);

    clear.mockClear();
    writer.enabled = reader.enabled = true;
    render(f);
    expect(clear.mock.calls.some(([, flags]) => flags === CameraClearFlags.Stencil)).toBe(false);
    expect(pixel(f, 28, 64)[0]).toBeGreaterThan(220);
    expect(pixel(f, 8, 64)[0]).toBe(0);
  });
});
