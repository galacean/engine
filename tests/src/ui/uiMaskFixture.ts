import { getForwardMaskPlan, UIMaskPassPlan } from "@galacean/engine-ui/src/component/advanced/mask/UIMaskPassPlan";
import { Camera, Entity, type RenderElement, Script, Shader, Sprite, Texture2D } from "@galacean/engine-core";
import type { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { WebGLEngine } from "@galacean/engine-rhi-webgl";
import { CanvasRenderMode, Image, Text, UICanvas, UIMask, UIMaskShape, UITransform } from "@galacean/engine-ui";
import { afterEach, expect } from "vitest";

class ClickCounter extends Script {
  count = 0;
  override onPointerClick(): void {
    this.count++;
  }
}

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const fixture of fixtures) {
    fixture.engine.destroy();
    fixture.canvas.remove();
  }
  fixtures.length = 0;
});

export function setSpriteMask(mask: UIMask, sprite: Sprite | null): UIMask {
  mask.shape = UIMaskShape.Sprite;
  mask.sprite = sprite;
  return mask;
}

export interface Fixture {
  engine: WebGLEngine;
  canvas: HTMLCanvasElement;
  root: Entity;
  ui: Entity;
  sprite: Sprite;
  pointerId: number;
}

export async function createFixture(
  mode = CanvasRenderMode.ScreenSpaceOverlay,
  {
    stencil = true,
    depth = true,
    alpha = true,
    existingDepth = false,
    existingStencil = false,
    antialias = false,
    preserveDrawingBuffer = false,
    shaderCompiler
  }: {
    stencil?: boolean;
    depth?: boolean;
    alpha?: boolean;
    existingDepth?: boolean;
    existingStencil?: boolean;
    antialias?: boolean;
    preserveDrawingBuffer?: boolean;
    shaderCompiler?: ShaderCompiler;
  } = {}
): Promise<Fixture> {
  const canvas = document.createElement("canvas");
  canvas.style.width = "128px";
  canvas.style.height = "128px";
  document.body.appendChild(canvas);
  if (existingDepth || existingStencil || antialias || preserveDrawingBuffer)
    canvas.getContext("webgl2", {
      depth: existingDepth,
      alpha,
      stencil: existingStencil,
      antialias,
      preserveDrawingBuffer
    });
  const engine = await WebGLEngine.create({ canvas, shaderCompiler, graphicDeviceOptions: { stencil, depth, alpha } });
  engine.canvas.setResolution(128, 128);
  const scene = engine.sceneManager.activeScene;
  scene.background.solidColor.set(0, 0, 0, 1);
  const root = scene.createRootEntity("root");
  const camera = root.createChild("camera").addComponent(Camera);
  camera.entity.transform.setPosition(64, 64, 10);
  camera.isOrthographic = true;
  camera.orthographicSize = 64;
  const ui = root.createChild("canvas");
  const uiCanvas = ui.addComponent(UICanvas);
  uiCanvas.renderMode = mode;
  uiCanvas.camera = camera;
  uiCanvas.referenceResolution.set(128, 128);
  uiCanvas.referenceResolutionPerUnit = 1;
  if (mode === CanvasRenderMode.WorldSpace) {
    ui.transform.setPosition(64, 64, 0);
    (ui.transform as UITransform).size.set(128, 128);
  }
  const texture = new Texture2D(engine, 1, 1);
  texture.setPixelBuffer(new Uint8Array([255, 255, 255, 255]));
  const fixture = { engine, canvas, root, ui, sprite: new Sprite(engine, texture), pointerId: 0 };
  fixtures.push(fixture);
  return fixture;
}

export function addMask(parent: Entity, width: number, height: number): UIMask {
  const mask = parent.createChild("mask").addComponent(UIMask);
  const transform = mask.entity.transform as UITransform;
  transform.size.set(width, height);

  return mask;
}

export function addImage(f: Fixture, parent: Entity, width: number, height: number, x = 0): Image {
  const image = parent.createChild("image").addComponent(Image);
  const transform = image.entity.transform as UITransform;
  transform.size.set(width, height);
  transform.setPosition(x, 0, 0);
  image.sprite = f.sprite;
  image.color.set(1, 0, 0, 1);
  return image;
}

export function render(f: Fixture): void {
  f.engine.update();
  f.engine._hardwareRenderer.gl.finish();
}

export function requestsUIStencil(element: RenderElement): boolean {
  return getForwardMaskPlan(element) === UIMaskPassPlan.PreferStencil;
}

export function pixel(f: Fixture, x: number, y: number): Uint8Array {
  const data = new Uint8Array(4);
  const gl = f.engine._hardwareRenderer.gl;
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
  return data;
}

export function expectVisible(f: Fixture, image: Image, x: number, y: number, visible: boolean): void {
  render(f);
  const color = pixel(f, x, y);
  expect(color[0] > 220 && color[1] < 20 && color[2] < 20, `render at (${x}, ${y})`).toBe(visible);
  expectClick(f, image, x, y, visible);
}

export function expectClick(f: Fixture, graphic: Image | Text, x: number, y: number, visible: boolean): void {
  const counter = graphic.entity.getComponent(ClickCounter) ?? graphic.entity.addComponent(ClickCounter);
  const before = counter.count;
  const rect = f.canvas.getBoundingClientRect();
  const pointerId = ++f.pointerId;
  const clientX = rect.left + (x / f.canvas.width) * rect.width;
  const clientY = rect.top + (1 - y / f.canvas.height) * rect.height;
  for (const type of ["pointerdown", "pointerup"]) {
    f.canvas.dispatchEvent(new PointerEvent(type, { pointerId, clientX, clientY, button: 0, buttons: 1 }));
    f.engine.update();
  }
  expect(counter.count - before, `click at (${x}, ${y})`).toBe(visible ? 1 : 0);
}

export function createCustomShader(name: string, tagged: boolean, extraPass = "", stencilBlock = ""): Shader {
  return Shader.create(`Shader "${name}" {
    SubShader "Default" {
      Pass "Main" {
        Tags { pipelineStage = "Forward"${tagged ? ', uiMask = "Shader"' : ""} }
        BlendState = { Enabled = true; SourceColorBlendFactor = BlendFactor.SourceAlpha; DestinationColorBlendFactor = BlendFactor.OneMinusSourceAlpha; }
        DepthState = { WriteEnabled = false; }
        RasterState = { CullMode = CullMode.Off; }
        ${stencilBlock}
        RenderQueueType = Transparent;
        VertexShader = v;
        FragmentShader = f;
        #include "ShaderLibrary/UI/MaskClip.glsl"
        mat4 renderer_MVPMat;
        struct A { vec3 POSITION; };
        void v(A a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
        void f() {
          #ifdef RENDERER_UI_MASK
          clipUI();
          #endif
          gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
        }
      }
      ${extraPass}
    }
  }`)!;
}
