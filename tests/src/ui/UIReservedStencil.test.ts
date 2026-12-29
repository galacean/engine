import { Font, Material, Shader, Sprite, Texture2D, TextureFilterMode } from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Text, UICanvas, UIMaskInteraction, UITransform } from "@galacean/engine-ui";
import { expect, it } from "vitest";
import { addImage, addMask, createFixture, pixel, render, setSpriteMask } from "./uiMaskFixture";

function stencilShader(name: string, write: boolean, reference = 255): Shader {
  const compare = write ? "Always" : "Equal";
  const operation = write ? "Replace" : "Keep";
  return Shader.create(`Shader "${name}" {
    SubShader "Default" { Pass "Main" {
      Tags { pipelineStage = "Forward" }
      RenderQueueType = Transparent;
      DepthState = { WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      StencilState = {
        Enabled = true; ReferenceValue = ${reference}; Mask = 255; WriteMask = ${write ? 255 : 0};
        CompareFunctionFront = CompareFunction.${compare}; CompareFunctionBack = CompareFunction.${compare};
        PassOperationFront = StencilOperation.${operation}; PassOperationBack = StencilOperation.${operation};
      }
      VertexShader = vert;
      FragmentShader = frag;
      mat4 renderer_MVPMat;
      struct A { vec3 POSITION; };
      void vert(A a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() { gl_FragColor = vec4(0.0, ${write ? "0.0" : "1.0"}, 0.0, 1.0); }
    } }
  }`)!;
}

it.each([1, 2, 8])("clips %i Sprite masks and clears only the low bits assigned to the chain", async (count) => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  f.ui.getComponent(UICanvas)!.referenceResolutionPerUnit = 100;
  // Pre-fill the left side with stale ones, including each level used by this chain.
  const writer = addImage(f, f.ui, 72, 112, -8);
  writer.setMaterial(new Material(f.engine, stencilShader(`Test/ReservedWriter${count}`, true)));

  const texture = new Texture2D(f.engine, 2, 1);
  texture.filterMode = TextureFilterMode.Point;
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 210, 255, 255, 255, 60]));
  const half = new Sprite(f.engine, texture);
  let parent = f.ui;
  for (let i = 0; i < count; i++) {
    const mask = addMask(parent, 80, 80);
    const last = i === count - 1;
    let sprite = last ? half : f.sprite;
    if (count === 8 && !last) {
      // Each ancestor cuts a different one-pixel hole in the visible half.
      const strip = new Texture2D(f.engine, 80, 1);
      strip.filterMode = TextureFilterMode.Point;
      const texels = new Uint8Array(80 * 4).fill(255);
      texels[(42 + i * 4) * 4 + 3] = 0;
      strip.setPixelBuffer(texels);
      sprite = new Sprite(f.engine, strip);
    }
    setSpriteMask(mask, sprite);
    mask.alphaThreshold = 0.6;
    if (last && count === 8) mask.maskInteraction = UIMaskInteraction.VisibleOutside;
    parent = mask.entity;
  }
  addImage(f, parent, 120, 120);

  // The chain releases the low bits. At eight levels the entire byte is zero everywhere.
  const remaining = 255 & ~((1 << count) - 1);
  const reader = addImage(f, f.ui, 128, 12);
  reader.entity.transform.setPosition(0, 20, 0);
  reader.setMaterial(new Material(f.engine, stencilShader(`Test/ReservedReader${count}`, false, remaining)));
  render(f);

  expect(pixel(f, 40, 64)[0]).toBe(count < 8 ? 255 : 0);
  expect(pixel(f, 84, 64)[0]).toBe(count < 8 ? 0 : 255);
  expect(pixel(f, 12, 64)[0]).toBe(0);
  if (count === 8) {
    for (let i = 0; i < 7; i++) {
      expect(pixel(f, 66 + i * 4, 64)[0]).toBe(0);
      expect(pixel(f, 67 + i * 4, 64)[0]).toBe(255);
    }
  }
  expect(pixel(f, 40, 84)[1]).toBe(255);
  expect(pixel(f, 84, 84)[1]).toBe(255);
  expect(pixel(f, 108, 84)[1]).toBe(count === 8 ? 255 : 0);

  // Text supplies its glyph atlas as separate per-element shader data.
  const text = parent.createChild("text").addComponent(Text);
  (text.entity.transform as UITransform).size.set(120, 40);
  text.font = Font.createFromOS(f.engine, "sans-serif");
  text.fontSize = 22;
  text.text = "MMMM";
  text.color.set(0, 0, 1, 1);
  render(f);
  const pixels = new Uint8Array(128 * 32 * 4);
  const gl = f.engine._hardwareRenderer.gl;
  gl.readPixels(0, 48, 128, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let leftBlue = 0;
  let rightBlue = 0;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 128; x++) {
      if (pixels[(128 * y + x) * 4 + 2] > 100) {
        if (x < 64) leftBlue++;
        else rightBlue++;
      }
    }
  }
  expect(leftBlue > 0).toBe(count < 8);
  expect(rightBlue > 0).toBe(count === 8);
});
