import { Camera, ShaderMacro, Sprite, Texture2D, WebGLEngine } from "@galacean/engine";
import { CanvasRenderMode, Image, UICanvas } from "@galacean/engine-ui";
import { expect, it } from "vitest";

async function createOverlay() {
  const engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  const scene = engine.sceneManager.activeScene!;
  const canvas = scene.createRootEntity().addComponent(UICanvas);
  canvas.renderMode = CanvasRenderMode.ScreenSpaceOverlay;
  // A single image isolates the overlay pass from the multi-element sort pool.
  const image = canvas.entity.createChild().addComponent(Image);
  image.sprite = new Sprite(engine, new Texture2D(engine, 1, 1));
  return { engine, scene, canvas, image };
}

it.each([false, true])("releases the overlay camera and clears queued draws (throw = %s)", async (fail) => {
  const { engine, scene, image } = await createOverlay();
  const macro = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");
  const renderer = engine._hardwareRenderer;
  const draw = renderer.drawPrimitive;
  const error = new Error("overlay draw failed");
  let camera: Camera;
  let draws = 0;
  renderer.drawPrimitive = function (...args) {
    camera = engine._renderContext.camera;
    expect(camera.engine).toBe(engine);
    expect(camera.scene).toBe(scene);
    expect(engine._macroCollection.isEnable(macro)).toBe(true);
    draws++;
    if (fail && draws === 1) throw error;
    draw.apply(this, args);
  };

  try {
    if (fail) {
      // Exercise the failing pass outside update's frame-in-progress guard.
      expect(() => engine._render([scene])).toThrow(error);
    } else {
      engine.update();
    }
    expect(draws).toBe(1);
    expect(camera!.engine).toBeNull();
    expect(camera!.scene).toBeNull();
    expect(engine._renderContext.camera).toBeNull();
    expect(engine._macroCollection.isEnable(macro)).toBe(false);

    image.enabled = false;
    engine.update();
    expect(draws).toBe(1);
    image.enabled = true;
    engine.update();
    expect(draws).toBe(2);
  } finally {
    renderer.drawPrimitive = draw;
    engine.destroy();
  }
});

it("keeps the outer overlay camera bound when another engine renders", async () => {
  const outer = await createOverlay();
  const inner = await createOverlay();
  const prepare = outer.canvas._prepareRender;
  outer.canvas._prepareRender = function (context) {
    const camera = context.camera;
    inner.engine.update();
    expect(context.camera).toBe(camera);
    expect(camera.engine === outer.engine).toBe(true);
    expect(camera.scene === outer.scene).toBe(true);
    prepare.call(this, context);
  };
  try {
    outer.engine.update();
    expect(outer.canvas._batchedRenderElements).toHaveLength(1);
    expect(inner.canvas._batchedRenderElements).toHaveLength(1);
  } finally {
    outer.engine.destroy();
    inner.engine.destroy();
  }
});

const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;

it.runIf(!!gc)("collects the last overlay engine and scene without rendering a replacement", async () => {
  async function renderAndDestroy(fail: boolean) {
    const { engine, scene, canvas } = await createOverlay();
    if (fail) {
      engine._hardwareRenderer.drawPrimitive = () => {
        throw new Error("overlay draw failed");
      };
      expect(() => engine._render([scene])).toThrow("overlay draw failed");
    } else {
      engine.update();
    }
    expect(canvas._batchedRenderElements).toHaveLength(1);
    engine.destroy();
    return { engine: new WeakRef(engine), scene: new WeakRef(scene) };
  }

  for (const fail of [false, true]) {
    const refs = await renderAndDestroy(fail);
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      gc!();
    }
    expect(refs.engine.deref()).toBeUndefined();
    expect(refs.scene.deref()).toBeUndefined();
  }
});
