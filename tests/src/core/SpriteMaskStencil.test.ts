import {
  Camera,
  CameraClearFlags,
  CullMode,
  RenderQueueType,
  Material,
  RenderTarget,
  Shader,
  ShaderLanguage,
  ShaderPass,
  Sprite,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer,
  Texture2D,
  TextureFormat,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { expect, it } from "vitest";

function material(engine: WebGLEngine, name: string, stencil = ""): Material {
  return new Material(
    engine,
    Shader.create(`Shader "Test/SpriteStencil/${name}" {
    SubShader "Default" { Pass "Main" {
      Tags { pipelineStage = "Forward" }
      RenderQueueType = Transparent;
      DepthState = { WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      ${stencil}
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

function receiverMaterial(engine: WebGLEngine, texture: Texture2D, budget: number): Material {
  if (!budget) return material(engine, "Receiver");
  const gl = engine._hardwareRenderer.gl;
  const samplers = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
  const blocks = budget === 2 ? gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_BLOCKS) : 0;
  const range = (count: number, f: (i: number) => string) => Array.from({ length: count }, (_, i) => f(i));
  const uniforms =
    range(samplers, (i) => `uniform sampler2D material_T${i};`).join("\n") +
    range(blocks, (i) => `layout(std140) uniform TestBlock${i} { vec4 testVal${i}; };`).join("\n");
  const inputs = [
    ...range(samplers, (i) => `texture(material_T${i}, vec2(0.5)).r`),
    ...range(blocks, (i) => `testVal${i}.r`)
  ].join("+");
  const pass = new ShaderPass(
    "Forward",
    [
      [
        0,
        "in vec3 POSITION; in vec4 COLOR_0; out vec4 tint; uniform mat4 renderer_MVPMat; void main(){gl_Position=renderer_MVPMat*vec4(POSITION,1.);tint=COLOR_0;}"
      ]
    ],
    [[0, `${uniforms} in vec4 tint; out vec4 color; void main(){color=tint*((${inputs})/${blocks + samplers}.0);}`]],
    ShaderLanguage.GLSLES300
  );
  pass._renderState.depthState.writeEnabled = false;
  pass._renderState.rasterState.cullMode = CullMode.Off;
  pass._renderState.renderQueueType = RenderQueueType.Transparent;
  const result = new Material(engine, Shader.create("Test/SpriteStencil/ResourceBudget" + budget, [pass]));
  for (let i = 0; i < samplers; i++) result.shaderData.setTexture("material_T" + i, texture);
  return result;
}

it.each([
  { samples: 1, budget: 0 },
  { samples: 4, budget: 0 },
  { samples: 1, budget: 1 },
  { samples: 4, budget: 1 },
  { samples: 1, budget: 2 },
  { samples: 4, budget: 2 }
])(
  "preserves SpriteMask pixels and application stencil at $samples× with sampler/block budget case $budget",
  async ({ samples, budget }) => {
    const engine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      shaderCompiler: new ShaderCompiler()
    });
    try {
      const gl = engine._hardwareRenderer.gl;
      // Cross a TF/UBO tile boundary on both axes with a partial viewport.
      const tileSide =
        2 ** Math.floor(Math.log2(Math.sqrt((engine._hardwareRenderer.maxUniformBlockSize * 8) / samples)));
      const side = budget === 1 ? tileSide * 1.5 + 3 : 64;
      if (budget === 2) {
        // Raw public ShaderPass blocks use the default binding point unless the application assigns another.
        const values = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, values);
        gl.bufferData(gl.UNIFORM_BUFFER, new Float32Array([1, 0, 0, 0]), gl.STATIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, values);
      }
      engine.canvas.setResolution(side, side);
      const scene = engine.sceneManager.activeScene;
      scene.background.solidColor.set(0, 0, 0, 1);
      const root = scene.createRootEntity();
      const camera = root.createChild().addComponent(Camera);
      camera.isOrthographic = true;
      camera.orthographicSize = 1;
      camera.entity.transform.setPosition(0, 0, 10);
      const color = new Texture2D(engine, side, side, TextureFormat.R8G8B8A8_UNorm, false, false);
      camera.renderTarget = new RenderTarget(engine, side, side, color, TextureFormat.Depth24Stencil8, samples);
      camera.viewport.set(0.125, 0.125, 0.75, 0.75);
      const texture = new Texture2D(engine, 1, 1);
      texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
      const sprite = new Sprite(engine, texture);

      const mask = root.createChild().addComponent(SpriteMask);
      mask.sprite = sprite;
      mask.width = mask.height = 1.1;
      mask.entity.transform.setRotation(0, 0, 27);
      const receiver = root.createChild().addComponent(SpriteRenderer);
      receiver.sprite = sprite;
      receiver.width = receiver.height = 2;
      receiver.color.set(1, 0, 0, 1);
      receiver.setMaterial(receiverMaterial(engine, texture, budget));

      const writer = root.createChild().addComponent(SpriteRenderer);
      writer.sprite = sprite;
      writer.width = 1.5;
      writer.height = 0.9;
      writer.entity.transform.setRotation(0, 0, -19);
      writer.color.set(0, 0, 0, 1);
      writer.priority = -1;
      const reader = root.createChild().addComponent(SpriteRenderer);
      reader.sprite = sprite;
      reader.width = reader.height = 2;
      reader.color.set(0, 1, 0, 1);
      reader.priority = 1;
      reader.enabled = false;

      const render = () => {
        engine.update();
        const bytes = new Uint8Array(side * side * 4);
        color.getPixelBuffer(bytes);
        return bytes;
      };
      const supportsSamples = !!engine._hardwareRenderer.gl.getExtension("OES_sample_variables");
      const reference = new Map<SpriteMaskInteraction, Uint8Array>();
      writer.enabled = false;
      for (const mode of [SpriteMaskInteraction.VisibleInsideMask, SpriteMaskInteraction.VisibleOutsideMask]) {
        receiver.maskInteraction = mode;
        reference.set(mode, render());
      }

      // Full resource programs must still render via the public SpriteRenderer path.
      expect(reference.get(SpriteMaskInteraction.VisibleInsideMask)!.some((v, i) => i % 4 === 0 && v === 255)).toBe(
        true
      );

      // The two rotated silhouettes have different partially covered samples at their intersection.
      for (const writeMask of [0x80, 0xff]) {
        writer.setMaterial(
          material(
            engine,
            "Write" + writeMask,
            `StencilState = {
        Enabled = true; ReferenceValue = ${writeMask}; WriteMask = ${writeMask};
        PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
      }`
          )
        );
        reader.setMaterial(
          material(
            engine,
            "Read" + writeMask,
            `StencilState = {
        Enabled = true; ReferenceValue = ${writeMask}; Mask = 255; WriteMask = 0;
        CompareFunctionFront = CompareFunction.Equal; CompareFunctionBack = CompareFunction.Equal;
      }`
          )
        );
        writer.enabled = true;
        for (const [mode, expected] of reference) {
          receiver.maskInteraction = mode;
          const actual = render();
          if (samples === 1 || supportsSamples || writeMask !== 0xff) {
            expect(actual).toEqual(expected);
          } else {
            // Without sample IDs the resolved mask classifies each edge pixel by majority coverage.
            for (let i = 0; i < actual.length; i += 4) {
              if (expected[i] === 0 || expected[i] === 255) expect(actual[i]).toBe(expected[i]);
            }
          }
        }
        receiver.enabled = false;
        reader.enabled = true;
        const expectedStencil = render();
        if (samples === 4) {
          expect(expectedStencil.some((v, i) => i % 4 === 1 && v > 0 && v < 255)).toBe(true);
        }

        reader.enabled = false;
        receiver.enabled = true;
        render();
        camera.clearFlags = CameraClearFlags.ColorDepth;
        writer.enabled = receiver.enabled = false;
        reader.enabled = true;
        expect(render()).toEqual(expectedStencil);

        camera.clearFlags = CameraClearFlags.All;
        receiver.enabled = true;
        reader.enabled = false;
      }
      if (budget) {
        const second = root.createChild().addComponent(SpriteRenderer);
        second.sprite = sprite;
        second.width = second.height = 2;
        second.color.set(0, 0, 1, 1);
        second.priority = 1;
        second.maskInteraction = SpriteMaskInteraction.VisibleOutsideMask;
        second.setMaterial(receiver.getMaterial()!.clone());
        receiver.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
        writer.enabled = false;
        const expected = render();
        writer.enabled = true;
        const actual = render();
        if (samples === 1 || supportsSamples) expect(actual).toEqual(expected);
      }
      // The receiver’s own stencil test is overridden in every SpriteMask path.
      if (!budget) {
        receiver.setMaterial(
          material(
            engine,
            "MaskedNever",
            `StencilState = { Enabled = true;
        CompareFunctionFront = CompareFunction.Never; CompareFunctionBack = CompareFunction.Never;
        FailOperationFront = StencilOperation.Replace; FailOperationBack = StencilOperation.Replace; }`
          )
        );
        receiver.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
        writer.enabled = true;
        const actual = render();
        if (samples === 1 || supportsSamples) expect(actual).toEqual(reference.get(receiver.maskInteraction));
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      engine.destroy();
    }
  }
);
