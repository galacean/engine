import {
  Camera,
  CameraClearFlags,
  Material,
  RenderTarget,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer,
  Texture2D,
  TextureFormat
} from "@galacean/engine-core";
import { Vector4 } from "@galacean/engine-math";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import {
  addImage,
  addMask,
  createCustomShader,
  createFixture,
  pixel,
  render,
  setSpriteMask,
  type Fixture
} from "./uiMaskFixture";

function addStencilReader(f: Fixture, shaderName: string, bit = 128): void {
  const reader = addImage(f, f.ui, 120, 120);
  const readStencil = `StencilState = {
    Enabled = true; ReferenceValue = ${bit}; Mask = ${bit}; WriteMask = 0;
    CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal;
  }`;
  reader.setMaterial(new Material(f.engine, createCustomShader(shaderName, false, "", readStencil)));
}

it("preserves material stencil across target aliases and a partial stencil clear", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const { engine } = f;
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const depth = new Texture2D(engine, 128, 128, TextureFormat.Depth24Stencil8, false);
  const colorA = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
  const colorB = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
  const targetA = new RenderTarget(engine, 128, 128, colorA, depth);
  const targetB = new RenderTarget(engine, 128, 128, colorB, depth);

  const writer = addImage(f, f.ui, 32, 32, -36);
  const writeStencil = `StencilState = {
    Enabled = true; ReferenceValue = 128; WriteMask = 128;
    PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
  }`;
  writer.setMaterial(new Material(engine, createCustomShader("Test/SharedStencilWrite", false, "", writeStencil)));
  camera.renderTarget = targetA;
  camera.clearFlags = CameraClearFlags.All;
  render(f);
  writer.enabled = false;

  // The clear is confined to the right half. The stencil writer is on the left.
  const rhi = engine._hardwareRenderer;
  rhi.activeRenderTarget(targetB, new Vector4(0.5, 0, 0.5, 1), true);
  rhi.clearRenderTarget(engine, CameraClearFlags.Stencil);

  const outer = setSpriteMask(addMask(f.ui, 60, 60), f.sprite);
  const inner = setSpriteMask(addMask(outer.entity, 60, 60), f.sprite);
  addImage(f, inner.entity, 120, 120);
  addStencilReader(f, "Test/SharedStencilRead");
  camera.renderTarget = targetB;
  camera.clearFlags = CameraClearFlags.ColorDepth;
  render(f);

  // x=28 is inside the writer and outside the nested masks. Only the stencil reader can color it.
  const pixel = new Uint8Array(4);
  colorB.getPixelBuffer(28, 64, 1, 1, pixel);
  expect([...pixel]).toEqual([255, 0, 0, 255]);
  camera.clearFlags = CameraClearFlags.All;
  render(f);
  colorB.getPixelBuffer(28, 64, 1, 1, pixel);
  expect([...pixel]).toEqual([0, 0, 0, 255]);
  expect(targetA._getStencilAttachment().getWriteMask()).toBe(0);
});

it.each(["mip", "viewport"])("borrows stencil in a newly cleared %s and preserves neighboring data", async (change) => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const { engine, root } = f;
  const camera = root.findByName("camera")!.getComponent(Camera)!;
  const color = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, true, false);
  const target = new RenderTarget(engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  target.autoGenerateMipmaps = false;
  camera.renderTarget = target;

  const mask = root.createChild().addComponent(SpriteMask);
  mask.entity.transform.setPosition(64, 64, 0);
  mask.sprite = f.sprite;
  mask.width = mask.height = 32;
  const receiver = root.createChild().addComponent(SpriteRenderer);
  receiver.entity.transform.setPosition(64, 64, 0);
  receiver.sprite = f.sprite;
  receiver.width = receiver.height = 120;
  receiver.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  receiver.color.set(0, 1, 0, 1);
  receiver.enabled = false;
  const writer = addImage(f, f.ui, 256, 256);
  const stencilMaterial = (value: number, read = false) => {
    const op = read ? "CompareFunction.Equal" : "StencilOperation.Replace";
    const key = read ? "CompareFunction" : "PassOperation";
    const block = `StencilState = { Enabled = true; ReferenceValue = ${value}; WriteMask = ${read ? 0 : 255};
      ${key}Front = ${op}; ${key}Back = ${op}; }`;
    return new Material(engine, createCustomShader(`Test/StencilView/${change}/${value}/${read}`, false, "", block));
  };
  writer.setMaterial(stencilMaterial(127));
  receiver.priority = 1;
  render(f);

  const mip = change === "mip" ? 1 : 0;
  if (mip) camera.clearFlags = CameraClearFlags.ColorDepth;
  else camera.viewport.set(0.5, 0, 0.5, 1);
  writer.setMaterial(stencilMaterial(128));
  receiver.enabled = true;
  camera.render(undefined, mip);
  const sample = (x: number, channel: number) => {
    const rgba = new Uint8Array(4);
    color.getPixelBuffer(x, 64 >> mip, 1, 1, mip, rgba);
    return rgba[channel];
  };
  expect([sample(mip ? 32 : 96, 1), sample(mip ? 12 : 72, 1)]).toEqual([255, 0]);

  const attachment = target._getStencilAttachment(mip);
  if (!mip) {
    // Only the right half was cleared. A viewport crossing its edge still sees the whole-attachment reservation.
    expect(attachment.getWriteMask(new Vector4(80, 16, 16, 32))).toBe(128);
    expect(attachment.getWriteMask(new Vector4(48, 16, 32, 32))).toBe(255);
  }
  receiver.enabled = false;
  camera.viewport.set(0, 0, 1, 1);
  camera.clearFlags = CameraClearFlags.ColorDepth;
  for (const bitPattern of [127, 128]) {
    writer.setMaterial(stencilMaterial(bitPattern, true));
    camera.render(undefined, mip);
    expect([sample(32 >> mip, 0), sample(96 >> mip, 0)]).toEqual(
      bitPattern === 127 ? [mip ? 0 : 255, 0] : [mip ? 255 : 0, 255]
    );
  }
  writer.enabled = false;
  camera.clearFlags = CameraClearFlags.All;
  camera.render(undefined, mip);
  expect(attachment.getWriteMask(new Vector4(80 >> mip, 16 >> mip, 16 >> mip, 32 >> mip))).toBe(0);
});

it("keeps uploaded stencil separate from another mip and a multisample renderbuffer", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const { engine } = f;
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const depth = new Texture2D(engine, 128, 128, TextureFormat.Depth24Stencil8, true);
  const color = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, true, false);
  const single = new RenderTarget(engine, 128, 128, color, depth);
  const multi = new RenderTarget(engine, 128, 128, color, depth, 4);
  single.autoGenerateMipmaps = multi.autoGenerateMipmaps = false;
  depth.setPixelBuffer(new Uint32Array(128 * 128).fill(0xffffff80));
  engine._hardwareRenderer.activeRenderTarget(single, new Vector4(0, 0, 1, 1), true, 1);
  engine._hardwareRenderer.clearRenderTarget(engine, CameraClearFlags.Stencil);

  // The camera clears its multisampled renderbuffer. Its depth resolve leaves stencil in the texture intact.
  camera.renderTarget = multi;
  camera.clearFlags = CameraClearFlags.All;
  render(f);
  const outer = setSpriteMask(addMask(f.ui, 60, 60), f.sprite);
  const inner = setSpriteMask(addMask(outer.entity, 60, 60), f.sprite);
  addImage(f, inner.entity, 120, 120);
  addStencilReader(f, "Test/UploadedStencilRead");
  camera.renderTarget = single;
  camera.clearFlags = CameraClearFlags.ColorDepth;
  render(f);

  const pixel = new Uint8Array(4);
  color.getPixelBuffer(28, 64, 1, 1, pixel);
  expect([...pixel]).toEqual([255, 0, 0, 255]);
});

it("preserves externally written stencil on a caller-provided WebGL canvas", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, {
    existingStencil: true,
    preserveDrawingBuffer: true,
    shaderCompiler: new ShaderCompiler()
  });
  const { engine } = f;
  const device = engine._hardwareRenderer;
  const gl = device.gl;
  const full = new Vector4(0, 0, 1, 1);
  device.activeRenderTarget(null, full, false);
  gl.clearStencil(1);
  gl.clear(gl.STENCIL_BUFFER_BIT);
  gl.clearStencil(0);

  // The default framebuffer capability must be independent of the binding during state initialization.
  const color = new Texture2D(engine, 16, 16);
  const colorOnly = new RenderTarget(engine, 16, 16, color, null);
  device.activeRenderTarget(colorOnly, full, false);
  device.resetState();
  expect(device.getMainFrameBufferStencilBits()).toBeGreaterThanOrEqual(8);

  const outer = setSpriteMask(addMask(f.ui, 60, 60), f.sprite);
  const inner = setSpriteMask(addMask(outer.entity, 60, 60), f.sprite);
  addImage(f, inner.entity, 120, 120);
  addStencilReader(f, "Test/ExternalScreenStencilRead", 1);
  render(f);
  expect([...pixel(f, 28, 64)]).toEqual([255, 0, 0, 255]);
});
