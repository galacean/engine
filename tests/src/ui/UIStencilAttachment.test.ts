import { Camera, CameraClearFlags, Material, RenderTarget, Texture2D, TextureFormat } from "@galacean/engine-core";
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

function addStencilReader(f: Fixture, shaderName: string, reference = 128, mask = reference): void {
  const reader = addImage(f, f.ui, 120, 120);
  const readStencil = `StencilState = {
    Enabled = true; ReferenceValue = ${reference}; Mask = ${mask};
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
});

it.each(["mip", "viewport"])("clips inside a %s and preserves high bits and neighboring data", async (change) => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const { engine, root } = f;
  const camera = root.findByName("camera")!.getComponent(Camera)!;
  const color = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, true, false);
  const target = new RenderTarget(engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  target.autoGenerateMipmaps = false;
  camera.renderTarget = target;

  const writer = addImage(f, f.ui, 256, 256);
  const stencilMaterial = (value: number, read = false) => {
    const op = read ? "CompareFunction.Equal" : "StencilOperation.Replace";
    const key = read ? "CompareFunction" : "PassOperation";
    const block = `StencilState = { Enabled = true; ReferenceValue = ${value}; WriteMask = ${read ? 0 : 255};
      ${key}Front = ${op}; ${key}Back = ${op}; }`;
    return new Material(engine, createCustomShader(`Test/StencilView/${change}/${value}/${read}`, false, "", block));
  };
  writer.setMaterial(stencilMaterial(127));
  render(f);

  const outer = setSpriteMask(addMask(f.ui, 48, 48), f.sprite);
  const inner = setSpriteMask(addMask(outer.entity, 32, 32), f.sprite);
  const receiver = addImage(f, inner.entity, 120, 120);
  receiver.color.set(0, 1, 0, 1);
  const mip = change === "mip" ? 1 : 0;
  if (mip) camera.clearFlags = CameraClearFlags.ColorDepth;
  else camera.viewport.set(0.5, 0, 0.5, 1);
  writer.setMaterial(stencilMaterial(128));
  camera.render(undefined, mip);
  const sample = (x: number, channel: number) => {
    const rgba = new Uint8Array(4);
    color.getPixelBuffer(x, 64 >> mip, 1, 1, mip, rgba);
    return rgba[channel];
  };
  expect([sample(mip ? 32 : 96, 1), sample(mip ? 12 : 72, 1)]).toEqual([255, 0]);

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

it("clears only the two low screen stencil bits used by a two-level overlay mask", async () => {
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
  expect(gl.getParameter(gl.STENCIL_BITS)).toBeGreaterThanOrEqual(8);
  gl.clearStencil(0xa7);
  gl.clear(gl.STENCIL_BUFFER_BIT);
  gl.clearStencil(0);

  // Reset with a different target bound before drawing to the caller's framebuffer.
  const color = new Texture2D(engine, 16, 16);
  const colorOnly = new RenderTarget(engine, 16, 16, color, null);
  device.activeRenderTarget(colorOnly, full, false);
  device.resetState();

  const outer = setSpriteMask(addMask(f.ui, 60, 60), f.sprite);
  const inner = setSpriteMask(addMask(outer.entity, 60, 60), f.sprite);
  addImage(f, inner.entity, 120, 120).color.set(0, 1, 0, 1);
  render(f);
  // Both low bits were set everywhere. They must not let the receiver render outside the masks.
  expect([...pixel(f, 28, 64)]).toEqual([0, 0, 0, 255]);
  expect([...pixel(f, 64, 64)]).toEqual([0, 255, 0, 255]);

  // The next material reads all bits with the default write mask and Keep operations.
  addStencilReader(f, "Test/ExternalScreenStencilRead", 0xa4, 0xff);
  render(f);
  expect([...pixel(f, 28, 64)]).toEqual([255, 0, 0, 255]);
  expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
});
