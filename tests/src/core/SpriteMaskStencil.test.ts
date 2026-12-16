import {
  Camera,
  CameraClearFlags,
  CompareFunction,
  Material,
  RenderTarget,
  Shader,
  Sprite,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer,
  StencilOperation,
  Texture2D,
  TextureFormat,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { expect, it, vi } from "vitest";

function material(engine: WebGLEngine, name: string, stencil: string, depth = ""): Material {
  return new Material(
    engine,
    Shader.create(`Shader "Test/SpriteStencil/${name}" {
    SubShader "Default" { Pass "Main" {
      Tags { pipelineStage = "Forward" }
      RenderQueueType = Transparent;
      ${stencil}
      DepthState = { WriteEnabled = false; ${depth} }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      struct Attributes { vec3 POSITION; vec4 COLOR_0; };
      struct Varyings { vec4 tint; };
      mat4 renderer_MVPMat;
      Varyings vert(Attributes a) {
        Varyings v; gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); v.tint = a.COLOR_0; return v;
      }
      void frag(Varyings v) { gl_FragColor = v.tint; }
    }}
  }`)
  );
}

const attachments = [
  [1, TextureFormat.Depth24Stencil8],
  [4, TextureFormat.Depth24Stencil8],
  [1, TextureFormat.Stencil]
];

it.each(attachments)(
  "restores the original stencil count after Inside and Outside draws at %i× with attachment format %i",
  async (samples, format) => {
    const hasDepth = format !== TextureFormat.Stencil;
    const engine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      shaderCompiler: new ShaderCompiler()
    });
    try {
      const size = 32;
      engine.canvas.setResolution(size, size);
      const scene = engine.sceneManager.activeScene;
      scene.background.solidColor.set(0, 0, 0, 1);
      const root = scene.createRootEntity();
      const camera = root.createChild().addComponent(Camera);
      camera.entity.transform.setPosition(0, 0, 10);
      camera.isOrthographic = true;
      camera.orthographicSize = 1;
      const color = new Texture2D(engine, size, size, TextureFormat.R8G8B8A8_UNorm, false, false);
      camera.renderTarget = new RenderTarget(engine, size, size, color, format, samples);
      const texture = new Texture2D(engine, 1, 1);
      texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
      const sprite = new Sprite(engine, texture);
      const mask = root.createChild().addComponent(SpriteMask);
      mask.sprite = sprite;
      mask.width = mask.height = 1;
      mask.entity.transform.setRotation(0, 0, 27);
      const receiver = root.createChild().addComponent(SpriteRenderer);
      const writer = root.createChild().addComponent(SpriteRenderer);
      const reader = root.createChild().addComponent(SpriteRenderer);
      for (const renderer of [receiver, writer, reader]) {
        renderer.sprite = sprite;
        renderer.width = renderer.height = 2;
      }
      receiver.color.set(1, 0, 0, 1);
      writer.priority = -1;
      writer.color.set(0, 0, 0, 1);
      reader.priority = 1;
      reader.color.set(0, 1, 0, 1);
      const render = () => {
        engine.update();
        const rgba = new Uint8Array(size * size * 4);
        color.getPixelBuffer(rgba);
        return rgba;
      };
      writer.enabled = reader.enabled = false;
      const modes = [SpriteMaskInteraction.VisibleInsideMask, SpriteMaskInteraction.VisibleOutsideMask];
      const center = (size * (size / 2) + size / 2) * 4;
      for (const mode of modes) {
        receiver.maskInteraction = mode;
        const pixels = render();
        expect([pixels[center], pixels[0]]).toEqual(
          mode === SpriteMaskInteraction.VisibleInsideMask ? [255, 0] : [0, 255]
        );
      }
      const write = material(
        engine,
        "DepthDependentWriter",
        `Bool writerDepthEnabled;
         CompareFunction writerDepthCompare;
         Number writerReference;
         Number writerMask;
         StencilOperation writerPass;
         StencilOperation writerZFail;
         StencilState = { Enabled = true; ReferenceValue = writerReference; WriteMask = writerMask;
           PassOperationFront = writerPass; PassOperationBack = writerPass;
           ZFailOperationFront = writerZFail; ZFailOperationBack = writerZFail; }`,
        "Enabled = writerDepthEnabled; CompareFunction = writerDepthCompare;"
      );
      writer.setMaterial(write);
      for (const [bit, writeMask, depthEnabled, depthCompare] of [
        [0x01, 0x01, 1, CompareFunction.Less],
        [0x80, 0x80, 1, CompareFunction.Less],
        [0x01, 0xff, 0, CompareFunction.Never],
        [0x80, 0xff, 1, CompareFunction.Always],
        [0x01, 0xff, 1, hasDepth ? CompareFunction.Never : CompareFunction.Less]
      ]) {
        // Reachable Replace writes a nonzero base count across the viewport.
        const failsDepth = hasDepth && depthEnabled && depthCompare === CompareFunction.Never;
        write.shaderData.setInt("writerPass", failsDepth ? StencilOperation.Invert : StencilOperation.Replace);
        write.shaderData.setInt("writerZFail", failsDepth ? StencilOperation.Replace : StencilOperation.Invert);
        write.shaderData.setInt("writerReference", bit);
        write.shaderData.setInt("writerMask", writeMask);
        write.shaderData.setInt("writerDepthEnabled", depthEnabled);
        write.shaderData.setInt("writerDepthCompare", depthCompare);
        reader.setMaterial(
          material(
            engine,
            `Read${bit}_${writeMask}`,
            `StencilState = { Enabled = true; ReferenceValue = ${bit}; Mask = 255; WriteMask = 0;
        CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal; }`
          )
        );
        camera.clearFlags = CameraClearFlags.All;
        writer.enabled = receiver.enabled = true;
        reader.enabled = false;
        // The legacy counter tests the whole byte. A nonzero base also counts as inside.
        for (const mode of modes) {
          receiver.maskInteraction = mode;
          const expected = mode === SpriteMaskInteraction.VisibleInsideMask ? 255 : 0;
          expect(render().every((value, i) => i % 4 !== 0 || value === expected)).toBe(true);
        }
        // An ordinary stencil reader observes the exact application byte, both before and after view teardown.
        reader.enabled = true;
        const allGreen = render();
        expect(allGreen.every((value, i) => i % 4 !== 1 || value === 255)).toBe(true);
        reader.enabled = false;
        render();
        camera.clearFlags = CameraClearFlags.ColorDepth;
        writer.enabled = receiver.enabled = false;
        reader.enabled = true;
        expect(render()).toEqual(allGreen);
      }
      // Put the same pass between two masked draws and change its depth state between frames.
      camera.clearFlags = CameraClearFlags.All;
      receiver.enabled = writer.enabled = true;
      receiver.priority = -2;
      reader.maskInteraction = receiver.maskInteraction;
      reader.setMaterial(receiver.getMaterial());
      const draw = vi.spyOn(engine._hardwareRenderer, "drawPrimitive");
      for (const [enabled, compare, pass, zFail, expectedDraws] of [
        [0, CompareFunction.Never, StencilOperation.Keep, StencilOperation.Invert, 4],
        [1, CompareFunction.Never, StencilOperation.Keep, StencilOperation.Invert, hasDepth ? 6 : 4],
        [1, CompareFunction.Never, StencilOperation.Invert, StencilOperation.Keep, hasDepth ? 4 : 6],
        [1, CompareFunction.Always, StencilOperation.Keep, StencilOperation.Invert, 4]
      ]) {
        write.shaderData.setInt("writerPass", pass);
        write.shaderData.setInt("writerZFail", zFail);
        write.shaderData.setInt("writerDepthEnabled", enabled);
        write.shaderData.setInt("writerDepthCompare", compare);
        draw.mockClear();
        engine.update();
        expect(draw).toHaveBeenCalledTimes(expectedDraws);
      }
    } finally {
      engine.destroy();
    }
  }
);
