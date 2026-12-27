import {
  CameraClearFlags,
  ColorWriteMask,
  CompareFunction,
  type MaskHandler,
  MaskType,
  Material,
  PipelineStage,
  RenderElement,
  Scene,
  ShaderMacro,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, UICanvas, UIMaskMode } from "@galacean/engine-ui";
import type { UIMaskHandler } from "@galacean/engine-ui/src/component/advanced/mask/UIMaskHandler";
import { expect, it, vi } from "vitest";
import { addImage, addMask, createCustomShader, createFixture, pixel, render, setSpriteMask } from "./uiMaskFixture";

it("assigns consecutive low bits to nested Inside and Outside masks and preserves high bits", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const writer = addImage(f, f.ui, 120, 120);
  const write = createCustomShader(
    "Test/WriteNonContiguousStencilBits",
    false,
    "",
    `StencilState = {
      Enabled = true; ReferenceValue = 133; WriteMask = 133;
      CompareFunctionFront = CompareFunction.Always; CompareFunctionBack = CompareFunction.Always;
      PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
    }`
  );
  write.subShaders[0].passes[0]._renderState.blendState.targetBlendState.colorWriteMask = ColorWriteMask.None;
  writer.setMaterial(new Material(f.engine, write));

  const inside = setSpriteMask(addMask(f.ui, 64, 64), f.sprite);
  const hole = setSpriteMask(addMask(inside.entity, 24, 24), f.sprite);
  hole.mode = UIMaskMode.VisibleOutside;
  addImage(f, hole.entity, 120, 120);

  // Overlap the masked draw so the reader observes the stencil handoff.
  const reader = addImage(f, f.ui, 32, 40, -32);
  const read = createCustomShader(
    "Test/ReadNonContiguousStencilBits",
    false,
    "",
    `StencilState = {
      Enabled = true; ReferenceValue = 132; Mask = 255; WriteMask = 0;
      CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal;
    }`
  );
  reader.setMaterial(new Material(f.engine, read));
  const gl = f.engine._hardwareRenderer.gl;
  const stencilFunc = vi.spyOn(gl, "stencilFuncSeparate");
  render(f);

  expect(stencilFunc).toHaveBeenCalledWith(gl.FRONT, gl.EQUAL, 0b01, 0b11);
  expect(pixel(f, 26, 64)[0]).toBe(255); // 0x85 becomes 0x84 after releasing levels 0 and 1
  expect(pixel(f, 64, 64)[0]).toBe(0); // Outside mask cuts a hole
  expect(pixel(f, 88, 64)[0]).toBe(255); // Inside × Outside ring
  expect(pixel(f, 104, 64)[0]).toBe(0); // beyond Inside
});

it("only hands stencil to an intervening material when its resolved comparison reads it", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const addMaskedImage = () => {
    const outer = setSpriteMask(addMask(f.ui, 96, 96), f.sprite);
    const inner = setSpriteMask(addMask(outer.entity, 64, 64), f.sprite);
    addImage(f, inner.entity, 120, 120);
  };
  addMaskedImage();
  const material = new Material(
    f.engine,
    createCustomShader(
      "Test/ConditionalStencilReader",
      false,
      "",
      `CompareFunction readComparison;
       StencilState = {
         Enabled = true; WriteMask = 0;
         CompareFunctionFront = readComparison; CompareFunctionBack = readComparison;
       }`
    )
  );
  addImage(f, f.ui, 120, 120).setMaterial(material);
  addMaskedImage();
  const clear = vi.spyOn(f.engine._hardwareRenderer, "clearRenderTarget");
  for (const [comparison, expectedClears] of [
    [CompareFunction.Always, 1],
    [CompareFunction.Equal, 2],
    [CompareFunction.Never, 1]
  ]) {
    clear.mockClear();
    material.shaderData.setInt("readComparison", comparison);
    render(f);
    expect(clear.mock.calls.filter(([, flags]) => flags === CameraClearFlags.Stencil)).toHaveLength(expectedClears);
  }
});

it("switches mask handlers only when a pass requests geometry, even without stencil", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { stencil: false });
  const masks = f.root.scene!._maskManager;
  const context = f.engine._renderContext;
  const element = new RenderElement();
  const sprite = f.root.createChild().addComponent(SpriteRenderer);
  sprite.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  element.component = sprite;
  const events: string[] = [];
  const makeHandler = (name: string) => ({
    prepare: vi.fn<MaskHandler["prepare"]>(() => ({})),
    enter: () => events.push(name + ".enter"),
    drawMask: () => events.push(name + ".draw"),
    exit: () => events.push(name + ".exit"),
    discard: () => events.push(name + ".discard")
  });
  const a = makeHandler("a");
  const b = makeHandler("b");
  const getHandler = vi.spyOn(masks, "getMaskHandler").mockReturnValue(a);
  const pass = sprite.getMaterial()!.shader.subShaders[0].passes[0];
  const draw = () => masks.drawMask(context, PipelineStage.Forward, element, pass);

  expect(context.hasStencil).toBe(false);
  draw();
  a.prepare.mockReturnValueOnce(false).mockReturnValueOnce(undefined);
  expect(draw()).toBe(false);
  expect(draw()).toBeUndefined();
  getHandler.mockReturnValueOnce({ prepare: () => undefined });
  expect(draw()).toBeUndefined();
  expect(masks.activeHandler).toBe(a);
  draw();
  getHandler.mockReturnValue(b);
  draw();
  masks.discardMasks();
  masks.exitMask(context, PipelineStage.Forward);
  expect(events).toEqual(["a.enter", "a.draw", "a.draw", "a.exit", "b.enter", "b.draw", "b.discard"]);
});

it.each([CanvasRenderMode.WorldSpace, CanvasRenderMode.ScreenSpaceOverlay])(
  "clears the Image shader mask when switching to Stencil and then disabling masks (mode=%i)",
  async (mode) => {
    const f = await createFixture(mode);
    const canvas = f.ui.getComponent(UICanvas)!;
    const outer = addMask(f.ui, 48, 48);
    const inner = addMask(outer.entity, 32, 32);
    const image = addImage(f, inner.entity, 96, 96);
    const macro = ShaderMacro.getByName("RENDERER_UI_RECT_MASK");
    const element = () => canvas._renderElements.find((e) => e.component === image)!;

    render(f);
    expect(image._globalShaderMacro.isEnable(macro)).toBe(true);
    expect(element().shaderData).toBeUndefined();
    expect(image.shaderData.getVector4("renderer_UIMaskBounds")).toBeUndefined();
    expect(image.shaderData.getVector4("renderer_UIFragCoordToNDC")).toBeUndefined();
    expect(pixel(f, 64, 64)[0]).toBe(255);
    expect(pixel(f, 88, 64)[0]).toBe(0);

    setSpriteMask(outer, f.sprite);
    setSpriteMask(inner, f.sprite);
    render(f);
    expect(image._globalShaderMacro.isEnable(macro)).toBe(false);
    expect(element().shaderData).toBeUndefined();
    expect(image.shaderData.getVector4("renderer_UIFragCoordToNDC")).toBeUndefined();
    expect(pixel(f, 88, 64)[0]).toBe(0);

    outer.enabled = inner.enabled = false;
    render(f);
    expect(image._globalShaderMacro.isEnable(macro)).toBe(false);
    expect(element().shaderData).toBeUndefined();
    expect(pixel(f, 88, 64)[0]).toBe(255);
  }
);

it("keeps the sprite stencil across an intervening shader-only UI draw", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const mask = f.root.createChild().addComponent(SpriteMask);
  mask.entity.transform.setPosition(64, 64, 0);
  mask.sprite = f.sprite;
  mask.width = mask.height = 80;
  for (const priority of [-1, 1]) {
    const sprite = f.root.createChild().addComponent(SpriteRenderer);
    sprite.entity.transform.setPosition(64 + priority * 36, 64, 0);
    sprite.sprite = f.sprite;
    sprite.width = sprite.height = 32;
    sprite.color.set(0, 1, 0, 1);
    sprite.priority = priority;
    sprite.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  }
  const rect = addMask(f.ui, 16, 16);
  addImage(f, rect.entity, 128, 128);

  const clear = vi.spyOn(f.engine._hardwareRenderer, "clearRenderTarget");
  render(f);
  // The only stencil-only clear belongs to the end of the view.
  expect(clear.mock.calls.filter(([, flags]) => flags === CameraClearFlags.Stencil)).toHaveLength(1);
  expect(pixel(f, 28, 64)[1]).toBe(255);
  expect(pixel(f, 64, 64)[0]).toBe(255);
  expect(pixel(f, 100, 64)[1]).toBe(255);
  expect(pixel(f, 110, 64)[1]).toBe(0);
});

it("gives each scene its own UI handler and releases its stencil geometry on destruction", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const inside = setSpriteMask(addMask(f.ui, 64, 64), f.sprite);
  const inner = setSpriteMask(addMask(inside.entity, 24, 24), f.sprite);
  addImage(f, inner.entity, 64, 64);
  render(f);

  const scene = f.root.scene!;
  const handler = scene._maskManager.getMaskHandler(MaskType.UI) as UIMaskHandler;
  const quad = handler.quadMesh;
  const buffer = quad.vertexBufferBindings[0]!.buffer;
  f.engine.resourceManager.gc();
  render(f);
  expect(handler.quadMesh).toBe(quad);
  expect(quad.destroyed).toBe(false);
  expect(buffer.destroyed).toBe(false);
  expect(pixel(f, 64, 64)[0]).toBe(255);
  expect(pixel(f, 84, 64)[0]).toBe(0);
  const second = new Scene(f.engine);
  f.engine.sceneManager.addScene(second);
  const other = second._maskManager.getMaskHandler(MaskType.UI) as UIMaskHandler;
  expect(other).not.toBe(handler);
  scene.destroy();
  expect(quad.destroyed).toBe(true);
  expect(buffer.destroyed).toBe(true);
});

it("reuses a popped level for an Outside sibling without leaking its previous Inside mask", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const outer = setSpriteMask(addMask(f.ui, 112, 100), f.sprite);
  const parent = setSpriteMask(addMask(outer.entity, 100, 100), f.sprite);
  const left = setSpriteMask(addMask(parent.entity, 32, 100), f.sprite);
  left.entity.transform.setPosition(-24, 0, 0);
  addImage(f, left.entity, 128, 128);
  addImage(f, parent.entity, 128, 128).color.set(0, 1, 0, 1);
  const right = setSpriteMask(addMask(parent.entity, 32, 100), f.sprite);
  right.entity.transform.setPosition(24, 0, 0);
  right.mode = UIMaskMode.VisibleOutside;
  addImage(f, right.entity, 128, 128).color.set(0, 0, 1, 1);
  const gl = f.engine._hardwareRenderer.gl;
  const stencilFunc = vi.spyOn(gl, "stencilFuncSeparate");
  render(f);
  expect(
    stencilFunc.mock.calls.filter(([face, func]) => face === gl.FRONT && func === gl.EQUAL).map((call) => call.slice(2))
  ).toEqual([
    [7, 7],
    [3, 3],
    [3, 7]
  ]);
  expect(pixel(f, 40, 64)[2]).toBe(255);
  expect(pixel(f, 88, 64)[1]).toBe(255);
  expect(pixel(f, 120, 64)[2]).toBe(0);
});
