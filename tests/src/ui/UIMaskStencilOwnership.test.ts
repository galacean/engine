import {
  CameraClearFlags,
  ColorWriteMask,
  CompareFunction,
  type MaskHandler,
  MaskType,
  Material,
  RenderElement,
  RenderStateElementKey,
  Scene,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer
} from "@galacean/engine-core";
import { Vector4 } from "@galacean/engine-math";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, UIMaskInteraction } from "@galacean/engine-ui";
import type { UIMaskHandler } from "@galacean/engine-ui/src/component/advanced/mask/UIMaskHandler";
import { expect, it, vi } from "vitest";
import { addImage, addMask, createCustomShader, createFixture, pixel, render, setSpriteMask } from "./uiMaskFixture";

it("assigns consecutive low bits to nested Inside and Outside masks and preserves high bits", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const writer = addImage(f, f.ui, 120, 120);
  const write = createCustomShader(
    "Test/WriteNonContiguousStencilBits",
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
  hole.maskInteraction = UIMaskInteraction.VisibleOutside;
  addImage(f, hole.entity, 120, 120);

  // Releasing the stencil chain must happen before installing the reader's scissor.
  const rect = addMask(f.ui, 32, 40);
  rect.entity.transform.setPosition(-32, 0, 0);
  const reader = addImage(f, rect.entity, 120, 120);
  const read = createCustomShader(
    "Test/ReadNonContiguousStencilBits",
    "",
    `StencilState = {
      Enabled = true; ReferenceValue = 132; Mask = 255; WriteMask = 0;
      CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal;
    }`
  );
  const material = new Material(f.engine, read);
  reader.setMaterial(material);
  // Probe the former hole outside the scissor. Its stencil must also be back to 0x84.
  const probe = addImage(f, f.ui, 36, 4, -6);
  probe.entity.transform.position.y = 8;
  probe.setMaterial(material);
  const gl = f.engine._hardwareRenderer.gl;
  const stencilFunc = vi.spyOn(gl, "stencilFuncSeparate");
  render(f);

  expect(stencilFunc).toHaveBeenCalledWith(gl.FRONT, gl.EQUAL, 0b01, 0b11);
  expect(pixel(f, 26, 64)[0]).toBe(255); // 0x85 becomes 0x84 after releasing levels 0 and 1
  expect(pixel(f, 64, 64)[0]).toBe(0); // Outside mask cuts a hole
  expect(pixel(f, 64, 72)[0]).toBe(255); // unscissored probe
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
      "",
      `CompareFunction readComparison;
       StencilState = {
         Enabled = true; WriteMask = 0;
         CompareFunctionFront = readComparison; CompareFunctionBack = readComparison;
       }`
    )
  );
  const rect = addMask(f.ui, 24, 24);
  addImage(f, rect.entity, 120, 120).setMaterial(material);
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

it("switches stencil owners only for custom render states and clears stale overrides", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { stencil: false });
  const masks = f.root.scene!._maskManager;
  const context = f.engine._renderContext;
  const element = new RenderElement();
  const sprite = f.root.createChild().addComponent(SpriteRenderer);
  sprite.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  element.component = sprite;
  const events: string[] = [];
  const scissor = new Vector4(1, 2, 3, 4);
  const customRenderStates = { [RenderStateElementKey.StencilStateEnabled]: true };
  const makeHandler = (name: string, clip: { scissor?: Vector4; customRenderStates?: typeof customRenderStates }) => ({
    prepare: vi.fn<MaskHandler["prepare"]>((_context, _element, _pass, out) => {
      Object.assign(out, clip);
      return true;
    }),
    drawMask: () => events.push(name + ".draw"),
    exit: () => events.push(name + ".exit"),
    discard: () => events.push(name + ".discard")
  });
  const a = makeHandler("a", { customRenderStates });
  const b = makeHandler("b", { scissor, customRenderStates });
  const getHandler = vi.spyOn(masks, "getMaskHandler").mockReturnValue(a);
  const pass = sprite.getMaterial()!.shader.subShaders[0].passes[0];
  const overrides = {};
  const draw = () => masks.drawMask(context, element, pass, overrides);

  expect(context.hasStencil).toBe(false);
  expect(draw()).toBe(true);
  expect(overrides).toEqual({ customRenderStates });
  a.prepare.mockReturnValueOnce(false);
  expect(draw()).toBe(false);
  expect(overrides).toEqual({});
  getHandler.mockReturnValueOnce(makeHandler("clip", { scissor }));
  expect(draw()).toBe(true);
  expect(overrides).toEqual({ scissor });
  a.prepare.mockReturnValueOnce(true);
  expect(draw()).toBe(true);
  expect(overrides).toEqual({});
  expect(masks.activeHandler).toBe(a);
  draw();
  getHandler.mockReturnValue(b);
  expect(draw()).toBe(true);
  expect(overrides).toEqual({ scissor, customRenderStates });
  masks.discardMasks();
  masks.exitMask(context);
  expect(events).toEqual(["a.draw", "a.draw", "a.exit", "b.draw", "b.discard"]);
});

it.each([CanvasRenderMode.WorldSpace, CanvasRenderMode.ScreenSpaceOverlay])(
  "switches between Scissor, Stencil and no mask as the same chain changes (mode=%i)",
  async (mode) => {
    const f = await createFixture(mode);
    const outer = addMask(f.ui, 64, 64);
    const inner = addMask(outer.entity, 32, 32);
    addImage(f, inner.entity, 96, 96);
    const sample = () => {
      render(f);
      return [64, 88, 104].map((x) => pixel(f, x, 64)[0]);
    };

    expect(sample()).toEqual([255, 0, 0]);
    inner.maskInteraction = UIMaskInteraction.VisibleOutside;
    expect(sample()).toEqual([0, 255, 0]);
    inner.maskInteraction = UIMaskInteraction.VisibleInside;
    expect(sample()).toEqual([255, 0, 0]);
    // The receiver still has a mask, but an empty Outside mask needs neither override.
    outer.enabled = false;
    inner.maskInteraction = UIMaskInteraction.VisibleOutside;
    setSpriteMask(inner, null);
    expect(sample()).toEqual([255, 255, 255]);
    inner.enabled = false;
    expect(sample()).toEqual([255, 255, 255]);
  }
);

it("updates the stencil reference when an intermediate Outside mask drops out and returns", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const outer = addMask(f.ui, 64, 64);
  const hole = setSpriteMask(addMask(outer.entity, 24, 24), f.sprite);
  hole.maskInteraction = UIMaskInteraction.VisibleOutside;
  const inner = setSpriteMask(addMask(hole.entity, 96, 96), f.sprite);
  addImage(f, inner.entity, 120, 120);
  const sample = () => {
    render(f);
    return [64, 88, 104, 120].map((x) => pixel(f, x, 64)[0]);
  };

  expect(sample()).toEqual([0, 255, 0, 0]);
  hole.sprite = null;
  expect(sample()).toEqual([255, 255, 0, 0]);
  outer.maskInteraction = UIMaskInteraction.VisibleOutside;
  expect(sample()).toEqual([0, 0, 255, 0]);
  outer.maskInteraction = UIMaskInteraction.VisibleInside;
  hole.sprite = f.sprite;
  expect(sample()).toEqual([0, 255, 0, 0]);
});

it.each(["Scissor", "Stencil"])("preserves SpriteMask clipping across a UI %s draw", async (clip) => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  // Two overlapping masks give a count of 2. A stale one-bit UI read mask would hide the second sprite.
  for (let i = 0; i < 2; i++) {
    const mask = f.root.createChild().addComponent(SpriteMask);
    mask.entity.transform.setPosition(64, 64, 0);
    mask.sprite = f.sprite;
    mask.width = mask.height = 80;
  }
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
  if (clip === "Stencil") setSpriteMask(rect, f.sprite);
  addImage(f, rect.entity, 128, 128);

  const clear = vi.spyOn(f.engine._hardwareRenderer, "clearRenderTarget");
  render(f);
  if (clip === "Scissor") {
    // The only stencil-only clear belongs to the end of the view.
    expect(clear.mock.calls.filter(([, flags]) => flags === CameraClearFlags.Stencil)).toHaveLength(1);
  }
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
  right.maskInteraction = UIMaskInteraction.VisibleOutside;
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
