import {
  AntiAliasing,
  BloomDownScaleMode,
  BloomEffect,
  Camera,
  Engine,
  MeshRenderer,
  PostProcess,
  PostProcessPass,
  PostProcessPassEvent,
  PostProcessUberPass,
  PrimitiveMesh,
  RenderTarget,
  Scene,
  Texture2D,
  UnlitMaterial
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

class CustomPass extends PostProcessPass {
  onRender(camera: Camera, srcTexture: Texture2D, destTarget: RenderTarget): void {}
}

describe("PostProcessPass", () => {
  let engine: Engine;
  let engine2: Engine;
  let scene1: Scene;
  let scene2: Scene;

  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    engine2 = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    scene1 = engine.sceneManager.scenes[0];
    scene2 = new Scene(engine);
    engine.sceneManager.addScene(scene2);
    engine.run();
  });

  afterAll(() => {
    engine.destroy();
    engine2.destroy();
  });

  it("internal uber pass", () => {
    const passes1 = engine.postProcessPasses;
    const passes2 = engine2.postProcessPasses;
    const uberPass1 = passes1[0];
    const uberPass2 = passes2[0];

    expect(passes1.length).to.eq(1);
    expect(uberPass1).to.instanceOf(PostProcessUberPass);
    expect(passes2.length).to.eq(1);
    expect(uberPass2).to.instanceOf(PostProcessUberPass);
  });

  it("uses the integer camera viewport for ambient occlusion, post-process and FXAA targets", () => {
    engine2.canvas.setResolution(100, 100);
    const scene = engine2.sceneManager.activeScene!;
    const camera = scene.createRootEntity().addComponent(Camera);
    const pass = new CustomPass(engine2);
    try {
      scene.ambientOcclusion.enabled = true;
      camera.viewport.set(29 / 100, 0, 29 / 100, 1);
      camera.enablePostProcess = true;
      camera.antiAliasing = AntiAliasing.FXAA;
      engine2.addPostProcessPass(pass);
      camera.render();
      const pipeline = camera._renderPipeline;
      const sao = pipeline["_saoPass"];
      for (const target of [
        sao["_saoRenderTarget"],
        sao["_blurRenderTarget"],
        scene.postProcessManager["_swapRenderTarget"],
        scene.postProcessManager["_outputRenderTarget"],
        pipeline["_finalPass"]["_srgbRenderTarget"]
      ]) {
        expect([target!.width, target!.height]).toEqual([29, 100]);
      }
    } finally {
      pass.destroy();
      camera.entity.destroy();
      scene.ambientOcclusion.enabled = false;
    }
  });

  it("renders the same half-resolution bloom for a 58-pixel viewport and a 58-pixel target", () => {
    const scene = engine2.sceneManager.activeScene!;
    const root = scene.createRootEntity();
    const camera = root.createChild().addComponent(Camera);
    camera.entity.transform.position.z = 10;
    camera.isOrthographic = true;
    camera.orthographicSize = 50;
    camera.enablePostProcess = true;
    const dot = root.createChild().addComponent(MeshRenderer);
    dot.mesh = PrimitiveMesh.createCuboid(engine2, 4, 4, 1);
    dot.setMaterial(new UnlitMaterial(engine2));
    const bloom = root.addComponent(PostProcess).addEffect(BloomEffect);
    bloom.downScale.value = BloomDownScaleMode.Half;
    bloom.threshold.value = 0;
    bloom.intensity.value = 1;
    const uber = engine2.postProcessPasses[0] as PostProcessUberPass;
    function scanline(width: number) {
      const color = new Texture2D(engine2, width, 100);
      const target = new RenderTarget(engine2, width, 100, color);
      try {
        camera.renderTarget = target;
        camera.viewport.set(0, 0, 58 / width, 1);
        camera.render();
        expect(uber["_mipRT"][0].width).toBe(29);
        const row = new Uint8Array(58 * 4);
        color.getPixelBuffer(0, 50, 58, 1, row);
        expect(row[29 * 4]).toBeGreaterThan(row[0]);
        return row;
      } finally {
        camera.renderTarget = null;
        target.destroy(true);
      }
    }
    try {
      expect(scanline(100)).toEqual(scanline(58));
    } finally {
      root.destroy();
    }
  });

  it("can't cross engine", () => {
    const passes = engine.postProcessPasses;
    const uberPass = passes[0];

    expect(() => {
      engine2.addPostProcessPass(uberPass);
    }).toThrowError();
  });

  it("add pass", () => {
    const passes = engine.postProcessPasses;
    const customPass = new CustomPass(engine);
    const uberPass = passes[0];

    // Add same pass should not work
    engine.addPostProcessPass(uberPass);
    expect(passes.length).to.eq(1);

    // Add custom pass
    engine.addPostProcessPass(customPass);
    expect(passes.length).to.eq(2);

    // Set isActive
    customPass.isActive = false;
    expect(passes.length).to.eq(2);

    // Destroy
    customPass.destroy();
    expect(passes.length).to.eq(1);
  });

  it("active pass", () => {
    const customPass = new CustomPass(engine);

    // @ts-ignore
    expect(engine._getActivePostProcessPasses().length).to.eq(1);
    engine.addPostProcessPass(customPass);
    // @ts-ignore
    expect(engine._getActivePostProcessPasses().length).to.eq(2);

    customPass.isActive = false;
    // @ts-ignore
    expect(engine._getActivePostProcessPasses().length).to.eq(1);

    customPass.isActive = true;
    // @ts-ignore
    expect(engine._getActivePostProcessPasses().length).to.eq(2);

    customPass.isActive = false;
    // @ts-ignore
    expect(engine._getActivePostProcessPasses().length).to.eq(1);
  });

  it("pass event", () => {
    const uberPass = engine.postProcessPasses[0];
    const customPass = new CustomPass(engine);
    engine.addPostProcessPass(customPass);

    expect(customPass.event).to.eq(PostProcessPassEvent.AfterUber);
    // @ts-ignore
    expect(engine._getActivePostProcessPasses()[0] === uberPass).to.be.true;

    customPass.event = PostProcessPassEvent.BeforeUber;
    // @ts-ignore
    expect(engine._getActivePostProcessPasses()[0] === customPass).to.be.true;

    customPass.destroy();
    // @ts-ignore
    expect(engine._getActivePostProcessPasses()[0] === uberPass).to.be.true;
  });
});
