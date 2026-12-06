import { Color, Matrix, Vector4 } from "@galacean/engine-math";
import {
  Blitter,
  Camera,
  CameraClearFlags,
  CompareFunction,
  DepthTextureMode,
  Material,
  PostProcessPass,
  RenderTarget,
  ReplacementFailureStrategy,
  Script,
  Shader,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteRenderer,
  Texture2D,
  TextureFormat
} from "@galacean/engine-core";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { CanvasRenderMode, Text, UICanvas, UIMaskMode, UITransform } from "@galacean/engine-ui";
import { expect, it, vi } from "vitest";
import {
  addImage,
  addMask,
  createFixture,
  expectClick,
  pixel,
  render,
  setSpriteMask,
  usesUIStencil
} from "./uiMaskFixture";

function displacedReceiverShader(shaderMask: boolean): Shader {
  const name = `Test/DisplacedReceiver${shaderMask ? "Shader" : "Unclipped"}`;
  const shader =
    Shader.find(name) ??
    Shader.create(`Shader "${name}" { SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward"${shaderMask ? ', uiMask = "Shader"' : ""} }
      RenderQueueType = Transparent;
      BlendState = {
        Enabled = true;
        SourceColorBlendFactor = BlendFactor.SourceAlpha;
        DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
        SourceAlphaBlendFactor = BlendFactor.One;
        DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
      }
      RasterState = { CullMode = CullMode.Off; }
      DepthState = { Enabled = false; WriteEnabled = false; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/UI/MaskClip.glsl"
      mat4 renderer_MVPMat;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) {
        gl_Position = renderer_MVPMat * vec4(a.POSITION + vec3(40.0, 0.0, 0.0), 1.0);
      }
      void frag() {
        #ifdef RENDERER_UI_MASK
        clipUI();
        #endif
        gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0);
      }
    } } }`)!;
  shader.subShaders[0].passes[0].setTag("spriteDisableBatching", true);
  return shader;
}

it.each([
  [CanvasRenderMode.ScreenSpaceOverlay, false],
  [CanvasRenderMode.ScreenSpaceOverlay, true],
  [CanvasRenderMode.ScreenSpaceCamera, true],
  [CanvasRenderMode.WorldSpace, false],
  [CanvasRenderMode.WorldSpace, true]
])("requires Shader clipping for displaced custom vertices (mode=%s, shader=%s)", async (mode, shaderMask) => {
  const f = await createFixture(mode, { shaderCompiler: new ShaderCompiler() });
  const mask = addMask(f.ui, 12, 80);
  const image = addImage(f, mask.entity, 20, 40, -40);
  image.setMaterial(new Material(f.engine, displacedReceiverShader(shaderMask)));

  mask.enabled = false;
  render(f);
  expect(pixel(f, 64, 64)[1]).toBe(255);
  expect(pixel(f, 72, 64)[1]).toBe(255);

  mask.enabled = true;
  render(f);
  expect(pixel(f, 64, 64)[1]).toBe(shaderMask ? 255 : 0);
  expect(pixel(f, 72, 64)[1]).toBe(0);
  expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(false);
});

it("skips a custom pass when two Sprite masks exceed Shader capacity", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
  const outer = addMask(f.ui, 112, 112);
  setSpriteMask(outer, f.sprite);
  const inner = addMask(outer.entity, 112, 112);
  setSpriteMask(inner, f.sprite);
  const image = addImage(f, inner.entity, 20, 40, -40);
  image.setMaterial(new Material(f.engine, displacedReceiverShader(true)));

  inner.enabled = false;
  render(f);
  expect(pixel(f, 64, 64)[1]).toBe(255);
  inner.enabled = true;
  render(f);
  expect(usesUIStencil(f.ui.getComponent(UICanvas)!._renderElements[0])).toBe(false);
  expect(pixel(f, 64, 64)[1]).toBe(0);
});

it.each([false, true])(
  "draws clip-space UI behind the camera with culling disabled (replacement=%s)",
  async (replace) => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.enableFrustumCulling = false;
    const background = addImage(f, f.ui, 128, 128);
    const mask = addMask(f.ui, 40, 100);
    const image = addImage(f, mask.entity, 128, 128);
    image.entity.transform.position.z = 30;
    const shader =
      Shader.find("Test/DisplacedUI") ??
      Shader.create(`Shader "Test/DisplacedUI" {
    SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward", uiMask = "Shader" }
      RenderQueueType = Transparent;
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/UI/MaskClip.glsl"
      struct Attributes { vec2 TEXCOORD_0; vec4 COLOR_0; };
      struct Varyings { vec4 color; };
      Varyings vert(Attributes a) {
        Varyings v;
        gl_Position = vec4(a.TEXCOORD_0 * 2.0 - 1.0, 0.0, 1.0);
        v.color = a.COLOR_0;
        return v;
      }
      void frag(Varyings v) {
        #ifdef RENDERER_UI_MASK
        clipUI();
        #endif
        gl_FragColor = v.color;
      }
    } }
  }`)!;
    shader.subShaders[0].passes[0].setTag("spriteDisableBatching", true);
    image.color.set(0, 1, 0, 1);
    if (replace) camera.setReplacementShader(shader);
    else image.setMaterial(new Material(f.engine, shader));
    // Reordering by material ID would draw the background over the displaced receiver.
    background.setMaterial(background.getMaterial()!.clone());
    for (const enabled of [false, true]) {
      mask.enabled = enabled;
      render(f);
      expect(pixel(f, 64, 64)[1]).toBe(255);
      expect(pixel(f, 20, 64)[1]).toBe(enabled ? 0 : 255);
      const b = image._projectedBounds;
      expect([b.x, b.y, b.z, b.w].every(Number.isFinite)).toBe(true);
    }
    (mask.entity.transform as UITransform).size.x = 0;
    render(f);
    expect(pixel(f, 64, 64)[1]).toBe(0);
  }
);

it.each([0, 1])("culls and sorts overflow text using the visible glyphs (local Z = %i)", async (z) => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const canvas = f.ui.getComponent(UICanvas)!;
  canvas.referenceResolutionPerUnit = 100;
  const mask = addMask(f.ui, 24, 100);
  const background = addImage(f, mask.entity, 24, 100);
  // Give the background a larger material ID so a missed overlap would draw it on top.
  const text = mask.entity.createChild().addComponent(Text);
  background.setMaterial(background.getMaterial()!.clone());
  background.color.set(0, 0, 1, 1);
  text.entity.transform.setPosition(45, 0, z);
  (text.entity.transform as UITransform).size.set(8, 60);
  text.text = "MMMMMMMM";
  text.fontSize = 24;
  text.color.set(1, 0, 0, 1);
  const positions = vi.spyOn(text as any, "_updatePosition");
  render(f);
  expect(positions).toHaveBeenCalledTimes(1);
  expect(canvas._renderElements.map((e) => e.component)).toEqual([background, text]);
  const bytes = new Uint8Array(128 * 128 * 4);
  const gl = f.engine._hardwareRenderer.gl;
  gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  let glyphPixels = 0;
  for (let i = 0; i < 128 * 128; i++) {
    if (bytes[i * 4] > 100) {
      expect(i % 128).toBeGreaterThanOrEqual(52);
      expect(i % 128).toBeLessThan(76);
      glyphPixels++;
    }
  }
  expect(glyphPixels).toBeGreaterThan(10);
  text.entity.transform.position.x = 300;
  render(f);
  expect(positions).toHaveBeenCalledTimes(1);
});

function receiverStencilShader(shaderMask = false): Shader {
  const name = shaderMask ? "Test/UIShaderStencilReceiver" : "Test/UIStencilReceiver";
  return (
    Shader.find(name) ??
    Shader.create(`Shader "${name}" {
    SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward"${shaderMask ? ', uiMask = "Shader"' : ""} }
      RenderQueueType = Transparent;
      DepthState = { Enabled = false; WriteEnabled = false; }
      RasterState = { CullMode = CullMode.Off; }
      CompareFunction userCompare;
      Number userMask;
      Number userWriteMask;
      Number userRef;
      StencilState = {
        Enabled = true;
        CompareFunctionFront = userCompare; CompareFunctionBack = userCompare;
        Mask = userMask; WriteMask = userWriteMask; ReferenceValue = userRef;
        PassOperationFront = StencilOperation.Replace;
        PassOperationBack = StencilOperation.Replace;
      }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/UI/MaskClip.glsl"
      mat4 renderer_MVPMat;
      vec4 material_Color;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() {
        #ifdef RENDERER_UI_MASK
        clipUI();
        #endif
        gl_FragColor = material_Color;
      }
    } }
  }`)!
  );
}

it("applies material stencil only while the draw is on the overlay stencil attachment", async () => {
  const f = await createFixture(CanvasRenderMode.ScreenSpaceOverlay, { shaderCompiler: new ShaderCompiler() });
  expect(f.engine._hardwareRenderer.gl.getContextAttributes()!.stencil).toBe(false);
  const start = addMask(f.ui, 96, 80);
  setSpriteMask(start, f.sprite);
  const startInner = addMask(start.entity, 96, 80);
  setSpriteMask(startInner, f.sprite);
  addImage(f, startInner.entity, 100, 100);

  const material = new Material(f.engine, receiverStencilShader());
  material.shaderData.setFloat("userCompare", CompareFunction.Never);
  material.shaderData.setFloat("userWriteMask", 0);
  material.shaderData.setColor("material_Color", new Color(0, 1, 0, 1));
  addImage(f, f.ui, 100, 100).setMaterial(material);

  const end = addMask(f.ui, 36, 80);
  end.entity.transform.position.x = 30;
  setSpriteMask(end, f.sprite);
  const endInner = addMask(end.entity, 36, 80);
  setSpriteMask(endInner, f.sprite);
  const last = addImage(f, endInner.entity, 100, 100, -30);
  last.color.set(0, 0, 1, 1);

  startInner.enabled = false;
  last.enabled = false;
  render(f);
  expect([...pixel(f, 64, 64)]).toEqual([0, 255, 0, 255]);
  startInner.enabled = true;
  last.enabled = true;
  render(f);
  expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
  expect([...pixel(f, 90, 64)]).toEqual([0, 0, 255, 255]);
});

it("preserves a Shader pass's stencil writes across SpriteMask and Shader clipping", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const shader = Shader.create(`Shader "Test/UIStaticStencilWriter" { SubShader "Default" { Pass "Write" {
    Tags { pipelineStage = "Forward", uiMask = "Shader" }
    RenderQueueType = Opaque;
    DepthState = { WriteEnabled = false; }
    RasterState = { CullMode = CullMode.Off; }
    StencilState = {
      Enabled = true; ReferenceValue = 128; WriteMask = 128;
      PassOperationFront = StencilOperation.Replace; PassOperationBack = StencilOperation.Replace;
    }
    VertexShader = vert; FragmentShader = frag;
    #include "ShaderLibrary/UI/MaskClip.glsl"
    mat4 renderer_MVPMat;
    struct Attributes { vec3 POSITION; };
    void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
    void frag() {
      #ifdef RENDERER_UI_MASK
      clipUI();
      #endif
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    }
  } } }`)!;
  const writerMask = addMask(f.ui, 64, 96);
  writerMask.entity.transform.position.x = -32;
  addImage(f, writerMask.entity, 128, 96, 32).setMaterial(new Material(f.engine, shader));

  const spriteMask = f.root.createChild().addComponent(SpriteMask);
  spriteMask.entity.transform.setPosition(64, 64, 0);
  spriteMask.sprite = f.sprite;
  spriteMask.width = spriteMask.height = 128;
  const sprite = f.root.createChild().addComponent(SpriteRenderer);
  sprite.entity.transform.setPosition(64, 92, 0);
  sprite.sprite = f.sprite;
  sprite.width = sprite.height = 16;
  sprite.color.set(0, 0, 1, 1);
  sprite.priority = -1;
  sprite.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;

  const receiverMask = addMask(f.ui, 64, 32);
  const image = addImage(f, receiverMask.entity, 128, 48);
  image.color.set(0, 0, 0, 1);
  const readShader = receiverStencilShader(true);
  receiverStencilShader();
  // On the unmasked draw, the second pass also requires the SpriteMask count to be cleared.
  const twoPass = Shader.create(`Shader "Test/UIMultiPassStencilReader" { SubShader "Default" {
    UsePass "2D/UIDefault/Default/Default"
    UsePass "Test/UIStencilReceiver/Default/Forward"
  } }`)!;
  for (const masked of [true, false]) {
    receiverMask.enabled = masked;
    const reader = new Material(f.engine, masked ? readShader : twoPass);
    reader.shaderData.setFloat("userCompare", CompareFunction.Equal);
    reader.shaderData.setFloat("userRef", 128);
    reader.shaderData.setFloat("userMask", masked ? 0x80 : 0x81);
    reader.shaderData.setFloat("userWriteMask", 0);
    reader.shaderData.setColor("material_Color", new Color(1, 0, 0, 1));
    image.setMaterial(reader);
    render(f);
    expect([...pixel(f, 64, 92)]).toEqual([0, 0, 255, 255]);
    expect([...pixel(f, 24, 64)]).toEqual([masked ? 0 : 255, 0, 0, 255]);
    expect([...pixel(f, 48, 64)]).toEqual([255, 0, 0, 255]);
    expect([...pixel(f, 80, 64)]).toEqual([0, 0, 0, 255]);
  }
});

it("preserves camera stencil across an overlay span and the next frame's SpriteMask clear", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const color = new Texture2D(f.engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false);
  camera.renderTarget = new RenderTarget(f.engine, 128, 128, color, TextureFormat.Depth24Stencil8);
  const material = new Material(f.engine, receiverStencilShader());
  const data = material.shaderData;
  data.setFloat("userCompare", CompareFunction.Always);
  data.setFloat("userRef", 0x80);
  data.setFloat("userMask", 0x80);
  data.setFloat("userWriteMask", 0x80);
  data.setColor("material_Color", new Color(0, 1, 0, 1));
  addImage(f, f.ui, 32, 32).setMaterial(material);

  const overlay = f.root.createChild().addComponent(UICanvas);
  overlay.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  overlay.referenceResolution.set(128, 128);
  overlay.referenceResolutionPerUnit = 1;
  const outer = addMask(overlay.entity, 64, 64);
  const inner = addMask(outer.entity, 32, 32);
  setSpriteMask(outer, f.sprite);
  setSpriteMask(inner, f.sprite);
  addImage(f, inner.entity, 32, 32);
  render(f);
  expect(usesUIStencil(overlay._renderElements[0])).toBe(true);
  expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
  const sample = new Uint8Array(4);
  color.getPixelBuffer(64, 64, 1, 1, sample);
  expect([...sample]).toEqual([0, 255, 0, 255]);

  camera.clearFlags = CameraClearFlags.ColorDepth;
  data.setFloat("userCompare", CompareFunction.Equal);
  data.setFloat("userWriteMask", 0);
  data.setColor("material_Color", new Color(1, 0, 0, 1));
  const mask = f.root.createChild().addComponent(SpriteMask);
  mask.entity.transform.setPosition(64, 64, 0);
  mask.sprite = f.sprite;
  mask.width = mask.height = 128;
  const sprite = f.root.createChild().addComponent(SpriteRenderer);
  sprite.entity.transform.setPosition(40, 64, 0);
  sprite.sprite = f.sprite;
  sprite.width = sprite.height = 8;
  sprite.color.set(0, 0, 1, 1);
  sprite.priority = -1;
  sprite.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
  render(f);
  color.getPixelBuffer(40, 64, 1, 1, sample);
  expect([...sample]).toEqual([0, 0, 255, 255]);
  color.getPixelBuffer(64, 64, 1, 1, sample);
  expect([...sample]).toEqual([255, 0, 0, 255]);
  const target = camera.renderTarget;
  const device = f.engine._hardwareRenderer;
  expect(target._hasStencilWritten).toBe(true);
  device.activeRenderTarget(target, new Vector4(0, 0, 0.5, 1), true);
  device.clearRenderTarget(f.engine, CameraClearFlags.Stencil);
  expect(target._hasStencilWritten).toBe(true);
  device.activeRenderTarget(target, new Vector4(0, 0, 1, 1), true);
  device.clearRenderTarget(f.engine, CameraClearFlags.Stencil);
  expect(target._hasStencilWritten).toBe(false);
  const gl = f.engine._hardwareRenderer.gl;
  expect(gl.getError()).toBe(gl.NO_ERROR);
});

class DownCounter extends Script {
  count = 0;
  override onPointerDown(): void {
    this.count++;
  }
}

it.each([false, true])(
  "updates the capped chain before pointerdown when an ancestor is disabled (%s)",
  async (disable) => {
    const f = await createFixture();
    const first = addMask(f.ui, 8, 8);
    first.mode = UIMaskMode.VisibleOutside;
    first.entity.transform.position.x = 32;
    let parent = first.entity;
    for (let i = 1; i < 8; i++) {
      const mask = addMask(parent, 120, 120);
      setSpriteMask(mask, f.sprite);
      parent = mask.entity;
    }
    const ninth = addMask(parent, 16, 16);
    ninth.mode = UIMaskMode.VisibleOutside;
    ninth.entity.transform.position.x = -32;
    const image = addImage(f, ninth.entity, 32, 32);
    render(f);
    expectClick(f, image, 64, 64, true);
    if (disable) {
      first.enabled = false;
    } else {
      (first.entity.transform as UITransform).size.x = 0;
    }
    const counter = image.entity.addComponent(DownCounter);
    const rect = f.canvas.getBoundingClientRect();
    f.canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: ++f.pointerId,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        button: 0,
        buttons: 1
      })
    );
    f.engine.update();
    expect(counter.count).toBe(disable ? 0 : 1);
    expect(pixel(f, 64, 64)[0]).toBe(disable ? 0 : 255);
  }
);

it.each(["canvas", "mask"])("drops detached graphics after clearChildren on the %s", async (kind) => {
  const f = await createFixture();
  const mask = addMask(f.ui, 80, 80);
  const image = addImage(f, mask.entity, 32, 32);
  render(f);
  expectClick(f, image, 64, 64, true);
  (kind === "mask" ? mask.entity : f.ui).clearChildren();
  expectClick(f, image, 64, 64, false);
  render(f);
  expect(f.ui.getComponent(UICanvas)!._renderElements).toHaveLength(0);
  expect(pixel(f, 64, 64)[0]).toBe(0);
});

it("round-trips the deprecated Text maskLayer accessor", async () => {
  const f = await createFixture();
  const text = f.ui.createChild().addComponent(Text);
  text.maskLayer = 32;
  const layer: number = text.maskLayer;
  expect(layer).toBe(32);
  expect(text._maskLayer).toBe(layer);
});

it("clamps receiver stencil references like WebGL with and without a UI mask", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const mask = addMask(f.ui, 48, 48);
  const image = addImage(f, mask.entity, 64, 64);
  const material = new Material(f.engine, receiverStencilShader(true));
  image.setMaterial(material);
  const data = material.shaderData;
  data.setColor("material_Color", image.color);
  data.setFloat("userCompare", CompareFunction.Equal);
  data.setFloat("userMask", 0x80);
  data.setFloat("userWriteMask", 0);
  for (const enabled of [false, true]) {
    mask.enabled = enabled;
    for (const ref of [NaN, Infinity, -1, 256, 0xffffffff, 0x100000000]) {
      data.setFloat("userRef", ref);
      render(f);
      expect(pixel(f, 64, 64)[0]).toBe(ref === 256 ? 0 : 255);
    }
  }
});

function twoQueueMaskShader(): Shader {
  const name = "Test/TwoQueueUIMask";
  return (
    Shader.find(name) ??
    Shader.create(`Shader "${name}" {
    SubShader "Default" {
      UsePass "2D/UIDefault/Default/Default"
      Pass "Custom" {
        Tags { pipelineStage = "Forward", uiMask = "Shader" }
        RenderQueueType = Opaque;
        BlendState = {
          Enabled = true;
          SourceColorBlendFactor = BlendFactor.SourceAlpha;
          DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha;
          SourceAlphaBlendFactor = BlendFactor.One;
          DestinationAlphaBlendFactor = BlendFactor.OneMinusSourceAlpha;
        }
        RasterState = { CullMode = CullMode.Off; }
        VertexShader = vert; FragmentShader = frag;
        mat4 renderer_MVPMat;
        struct Attributes { vec3 POSITION; };
        void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
        #include "ShaderLibrary/UI/MaskClip.glsl"
        void frag() {
          #ifdef RENDERER_UI_MASK
          clipUI();
          #endif
          gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0);
        }
      }
    }
  }`)!
  );
}

it.each([CanvasRenderMode.WorldSpace, CanvasRenderMode.ScreenSpaceCamera])(
  "renders and picks a small world-space basis in canvas mode %i",
  async (mode) => {
    const f = await createFixture(mode);
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    const mask = addMask(f.ui, 2048, 2048);
    camera.entity.transform.setPosition(0, 0, 10);
    if (mode === CanvasRenderMode.WorldSpace) {
      camera.orthographicSize = 1;
      f.ui.transform.setPosition(0, 0, 0);
      mask.entity.transform.setScale(0.0005, 0.0005, 1);
    } else {
      camera.orthographicSize = 0.5;
      f.ui.getComponent(UICanvas)!.referenceResolution.set(2048, 2048);
    }
    const image = addImage(f, mask.entity, 2048, 2048);
    render(f);
    expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
    expectClick(f, image, 64, 64, true);
  }
);

it.each([
  [CanvasRenderMode.ScreenSpaceOverlay, true],
  [CanvasRenderMode.ScreenSpaceCamera, false],
  [CanvasRenderMode.ScreenSpaceCamera, true],
  [CanvasRenderMode.WorldSpace, true]
] as const)(
  "matches picking to the submitted Forward queues for eight folded masks (mode=%i, assigned camera=%s)",
  async (mode, assignedCamera) => {
    const f = await createFixture(mode, { shaderCompiler: new ShaderCompiler() });
    if (!assignedCamera) f.ui.getComponent(UICanvas)!.camera = null!;
    let parent = f.ui;
    for (let i = 0; i < 7; i++) parent = addMask(parent, 100, 100).entity;
    const mask = addMask(parent, 32, 32);
    const image = addImage(f, mask.entity, 96, 96);
    image.setMaterial(new Material(f.engine, twoQueueMaskShader()));
    const counter = image.entity.addComponent(DownCounter);
    render(f);
    expect([...pixel(f, 32, 64)]).toEqual([0, 0, 0, 255]);
    expectClick(f, image, 32, 64, false);
    expect(counter.count).toBe(0);
    const drawsOpaque = assignedCamera && mode !== CanvasRenderMode.ScreenSpaceOverlay;
    expect([...pixel(f, 64, 64)]).toEqual(drawsOpaque ? [0, 255, 0, 255] : [255, 0, 0, 255]);
    expectClick(f, image, 64, 64, true);
  }
);

it("preserves a small perspective mask when the projection matrix is rescaled", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.isOrthographic = false;
  camera.fieldOfView = 90;
  camera.nearClipPlane = 1e-5;
  camera.farClipPlane = 1;
  camera.entity.transform.setPosition(0, 0, 0);
  f.ui.transform.setPosition(0, 0, -1e-4);
  const mask = addMask(f.ui, 5e-5, 5e-5);
  const image = addImage(f, mask.entity, 1e-4, 1e-4);
  const projection = camera.projectionMatrix.clone();
  for (const scale of [1, 0.125]) {
    const scaled = new Matrix();
    Matrix.multiplyScalar(projection, scale, scaled);
    camera.projectionMatrix = scaled;
    render(f);
    expect([47, 48, 79, 80].map((x) => pixel(f, x, 64)[0])).toEqual([0, 255, 255, 0]);
    expectClick(f, image, 64, 64, true);
    expectClick(f, image, 44, 64, false);
  }
});

it("rejects an edge-on perspective mask on the center column of an odd viewport", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  f.engine.canvas.setResolution(129, 129);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.isOrthographic = false;
  camera.entity.transform.setPosition(0, 0, 10);
  f.ui.transform.setPosition(0, 0, 0);
  const mask = addMask(f.ui, 100, 100);
  mask.entity.transform.setRotation(0, -90, 0);
  const image = addImage(f, mask.entity, 100, 100);
  image.entity.transform.setRotation(0, 90, 0);
  mask.enabled = false;
  render(f);
  expect(pixel(f, 64, 64)[0]).toBe(255);
  expectClick(f, image, 64, 64, true);
  mask.enabled = true;
  render(f);
  const gl = f.engine._hardwareRenderer.gl;
  const pixels = new Uint8Array(129 * 129 * 4);
  gl.readPixels(0, 0, 129, 129, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  expect(pixels.some((value, i) => i % 4 === 0 && value > 0)).toBe(false);
  expectClick(f, image, 64, 64, false);
});

it("applies the Shader clip contract to camera replacement passes", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const canvas = f.ui.getComponent(UICanvas)!;
  let parent = f.ui;
  for (let i = 0; i < 7; i++) parent = addMask(parent, 100, 100).entity;
  const mask = addMask(parent, 16, 16);
  const image = addImage(f, mask.entity, 8, 32, 24);
  camera.setReplacementShader(Shader.find("2D/Sprite")!);
  for (const width of [8, 64]) {
    (image.entity.transform as UITransform).size.x = width;
    render(f);
    expect(canvas._batchedRenderElements).toHaveLength(width === 8 ? 0 : 1);
    expect([...pixel(f, 88, 64)]).toEqual([0, 0, 0, 255]);
    expectClick(f, image, 88, 64, false);
  }

  const replacement = Shader.create(`Shader "Test/TaggedUIReplacement" {
    SubShader "UI" {
      Tags { receiver = "UI" }
      UsePass "2D/UIDefault/Default/Default"
    }
    SubShader "Sprite" {
      Tags { receiver = "Sprite" }
      UsePass "2D/Sprite/Default/Default"
    }
  }`)!;
  camera.setReplacementShader(replacement, "receiver", ReplacementFailureStrategy.KeepOriginalShader);
  render(f);
  expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
  expectClick(f, image, 64, 64, true);
  expect(pixel(f, 88, 64)[0]).toBe(0);
  expectClick(f, image, 88, 64, false);

  camera.setReplacementShader(replacement, "receiver", ReplacementFailureStrategy.DoNotRender);
  expectClick(f, image, 64, 64, false);
});

it.each(["Sprite", "UIDefault"])(
  "submits and picks only the first matching replacement subshader (%s)",
  async (first) => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    let parent = f.ui;
    for (let i = 0; i < 7; i++) parent = addMask(parent, 100, 100).entity;
    const image = addImage(f, addMask(parent, 16, 16).entity, 64, 32, 24);
    const original = Shader.create(`Shader "Test/GroupU${first}" { SubShader "Default" {
      Tags { group = "U" }
      UsePass "2D/UIDefault/Default/Default"
    } }`)!;
    image.setMaterial(new Material(f.engine, original));
    const subShaders = [first, first === "Sprite" ? "UIDefault" : "Sprite"].map(
      (name) => `SubShader "${name}" { Tags { group = "U" } UsePass "2D/${name}/Default/Default" }`
    );
    const replacement = Shader.create(`Shader "Test/First${first}" { ${subShaders.join("\n")} }`)!;
    camera.setReplacementShader(replacement, "group");
    render(f);
    const queue = camera._renderPipeline._cullingResults.transparentQueue;
    expect(queue.elements).toHaveLength(1);
    expect(queue.elements[0].subShader).toBe(replacement.subShaders[0]);
    expect(pixel(f, 64, 64)[0]).toBe(first === "UIDefault" ? 255 : 0);
    expectClick(f, image, 64, 64, first === "UIDefault");
    expect(pixel(f, 88, 64)[0]).toBe(0);
    expectClick(f, image, 88, 64, false);
  }
);

function forwardShaderWithUnclippedDepth(): Shader {
  return (
    Shader.find("Test/UIForwardUnclippedDepth") ??
    Shader.create(`Shader "Test/UIForwardUnclippedDepth" { SubShader "Default" {
    UsePass "2D/UIDefault/Default/Default"
    Pass "DepthOnly" {
      Tags { pipelineStage = "DepthOnly" }
      RenderQueueType = Opaque;
      DepthState = { Enabled = true; WriteEnabled = true; }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      mat4 renderer_MVPMat;
      struct Attributes { vec3 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() {}
    }
  } }`)!
  );
}

class PreviewDepth extends PostProcessPass {
  onRender(camera: Camera, source: Texture2D, target: RenderTarget | null): void {
    Blitter.blitTexture(camera.engine, camera.shaderData.getTexture("camera_DepthTexture") as Texture2D, target);
  }
}

it("keeps Shader culling and picking when an unclipped depth pass is skipped", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.depthTextureMode = DepthTextureMode.PrePass;
  camera.nearClipPlane = 2;
  camera.farClipPlane = 18;
  let parent = f.ui;
  for (let i = 0; i < 7; i++) parent = addMask(parent, 100, 100).entity;
  const image = addImage(f, addMask(parent, 16, 16).entity, 8, 32, 24);
  image.setMaterial(new Material(f.engine, forwardShaderWithUnclippedDepth()));
  f.engine.addPostProcessPass(new PreviewDepth(f.engine));
  camera.enablePostProcess = true;
  for (const width of [8, 64]) {
    (image.entity.transform as UITransform).size.x = width;
    render(f);
    expect(pixel(f, 88, 64)[0]).toBe(255);
    expect(pixel(f, 4, 64)[0]).toBe(255);
    expectClick(f, image, 88, 64, false);
    if (width === 64) expectClick(f, image, 64, 64, true);
  }
});

it("picks an orthographic mask at a grazing angle and rejects an edge-on mask", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  camera.entity.transform.setPosition(0, 0, 200);
  camera.farClipPlane = 400;
  // Magnify the narrow projection so several pixel centers lie inside the tilted mask.
  camera.orthographicSize = 0.000064;
  f.ui.transform.setPosition(0, 0, 0);
  const mask = addMask(f.ui, 200, 1);
  const image = addImage(f, mask.entity, 0.0001, 0.0001);
  for (const angle of [89.99997, 90]) {
    mask.entity.transform.setRotation(0, angle, 0);
    image.entity.transform.setRotation(0, -angle, 0);
    render(f);
    expect(pixel(f, 76, 64)[0]).toBe(angle === 90 ? 0 : 255);
    expectClick(f, image, 76, 64, angle !== 90);
  }
});

it.each(["zero width", "disjoint"])(
  "clips Forward and picking with an empty eighth mask (%s) without writing depth",
  async (kind) => {
    const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
    const camera = f.root.findByName("camera")!.getComponent(Camera)!;
    camera.nearClipPlane = 2;
    camera.farClipPlane = 18;
    let parent = f.ui;
    for (let i = 0; i < 7; i++) parent = addMask(parent, 100, 100).entity;
    const mask = addMask(parent, kind === "zero width" ? 0 : 16, 16);
    const offset = kind === "disjoint" ? 60 : 0;
    mask.entity.transform.position.x = offset;
    const image = addImage(f, mask.entity, 128, 128, -offset);
    image.setMaterial(new Material(f.engine, forwardShaderWithUnclippedDepth()));
    for (const mode of [DepthTextureMode.None, DepthTextureMode.PrePass]) {
      camera.depthTextureMode = mode;
      render(f);
      expect([...pixel(f, 64, 64)]).toEqual([0, 0, 0, 255]);
      expectClick(f, image, 64, 64, false);
    }
    f.engine.addPostProcessPass(new PreviewDepth(f.engine));
    camera.enablePostProcess = true;
    render(f);
    expect(pixel(f, 64, 64)[0]).toBe(255);
    expect(pixel(f, 4, 64)[0]).toBe(255);
  }
);

it("uses the default image material for drawing and picking after destroying its custom material", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace);
  let parent = f.ui;
  for (let i = 0; i < 7; i++) parent = addMask(parent, 100, 100).entity;
  const image = addImage(f, addMask(parent, 16, 16).entity, 100, 100);
  const material = new Material(f.engine, Shader.find("2D/Sprite")!);
  image.setMaterial(material);
  render(f);
  expect(pixel(f, 64, 64)[0]).toBe(0);
  material.destroy(true);
  render(f);
  expect([...pixel(f, 64, 64)]).toEqual([255, 0, 0, 255]);
  expect([...pixel(f, 88, 64)]).toEqual([0, 0, 0, 255]);
  expectClick(f, image, 64, 64, true);
  expectClick(f, image, 88, 64, false);
});

it("honors spriteDisableBatching and keeps hierarchy order for a custom replacement pass", async () => {
  const f = await createFixture(CanvasRenderMode.WorldSpace, { shaderCompiler: new ShaderCompiler() });
  const camera = f.root.findByName("camera")!.getComponent(Camera)!;
  const canvas = f.ui.getComponent(UICanvas)!;
  const a = addImage(f, f.ui, 32, 32);
  const mask = addMask(f.ui, 16, 32);
  mask.entity.transform.position.x = 40;
  const b = addImage(f, mask.entity, 128, 32, -40);
  b.setMaterial(a.getMaterial()!.clone());
  const c = addImage(f, f.ui, 32, 32);
  const d = addImage(f, f.ui, 32, 32);
  render(f);
  const sortedIds = [a.instanceId, c.instanceId, d.instanceId, b.instanceId];
  expect(canvas._renderElements.map((e) => e.component.instanceId)).toEqual(sortedIds);
  expect(canvas._batchedRenderElements.map((e) => e.subPrimitive.count)).toEqual([18, 6]);

  const replacement = Shader.create(`Shader "Test/UnbatchedUI" { SubShader "Default" { Pass "Forward" {
    Tags { pipelineStage = "Forward" }
    RenderQueueType = Transparent;
    VertexShader = vert; FragmentShader = frag;
    mat4 renderer_MVPMat;
    struct Attributes { vec3 POSITION; };
    void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
    void frag() { gl_FragColor = vec4(1.0); }
  } } }`)!;
  replacement.subShaders[0].passes[0].setTag("spriteDisableBatching", true);
  camera.setReplacementShader(replacement);
  render(f);
  expect(canvas._batchedRenderElements.map((e) => e.subPrimitive.count)).toEqual([6, 6, 6, 6]);
  expect(canvas._batchedRenderElements.map((e) => e.component.instanceId)).toEqual([
    a.instanceId,
    b.instanceId,
    c.instanceId,
    d.instanceId
  ]);
});

it("reuses mask chains and updates subtree ends as siblings are added and removed", async () => {
  const f = await createFixture();
  const mask = addMask(f.ui, 64, 64);
  const image = addImage(f, mask.entity, 16, 16);
  render(f);
  const maskChain = image._maskChain;
  const end = maskChain.subtreeEnd;
  const sibling = addImage(f, mask.entity, 8, 8);
  render(f);
  expect(image._maskChain).toBe(maskChain);
  expect(sibling._maskChain).toBe(maskChain);
  expect(maskChain.subtreeEnd).toBe(end + 1);
  sibling.entity.destroy();
  render(f);
  expect(image._maskChain).toBe(maskChain);
  expect(maskChain.subtreeEnd).toBe(end);
});

it("clears an unused rectangle uniform when two mask slots fold into one", async () => {
  const f = await createFixture();
  const outer = addMask(f.ui, 64, 64);
  const inner = addMask(outer.entity, 32, 32);
  inner.entity.transform.setRotation(0, 0, 30);
  const image = addImage(f, inner.entity, 48, 48);
  render(f);
  const data = image._maskChain.renderData.shaderData!;
  expect(data.getMatrix("renderElement_UIMaskRect1")).toBeInstanceOf(Matrix);
  inner.entity.transform.setRotation(0, 0, 0);
  render(f);
  expect(image._maskChain.renderData.shaderData).toBe(data);
  expect(data.getMatrix("renderElement_UIMaskRect1")).toBeNull();
  expect(pixel(f, 64, 64)[0]).toBe(255);
});
