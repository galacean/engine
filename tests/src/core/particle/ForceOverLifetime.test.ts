import {
  Burst,
  Camera,
  CurveKey,
  Engine,
  ParticleCompositeCurve,
  ParticleCurve,
  ParticleMaterial,
  ParticleRenderer,
  ParticleStopMode,
  ShaderMacro,
  ShaderProperty,
  WebGLEngine
} from "@galacean/engine";
import { beforeAll, describe, expect, it, vi } from "vitest";

const FOL_CONSTANT_MODE_MACRO = ShaderMacro.getByName("RENDERER_FOL_CONSTANT_MODE");
const FOL_CURVE_MODE_MACRO = ShaderMacro.getByName("RENDERER_FOL_CURVE_MODE");
const FOL_RANDOM_MODE_MACRO = ShaderMacro.getByName("RENDERER_FOL_IS_RANDOM_TWO");
const FOL_MIN_CONST = ShaderProperty.getByName("renderer_FOLMinConst");
const FOL_MAX_CONST = ShaderProperty.getByName("renderer_FOLMaxConst");
// ParticleBufferUtils.instanceVertexFloatStride
const FLOAT_STRIDE = 45;
// ParticleInstanceVertexAttribute.ForceRandomColor byte offset 128 -> float offsets 32..34
const FORCE_RANDOM_OFFSET = 32;

function updateEngine(engine: Engine, frames: number, deltaTime = 100) {
  //@ts-ignore
  engine._vSyncCount = Infinity;
  //@ts-ignore
  engine._time._lastSystemTime = 0;
  let times = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => ++times * deltaTime);
  try {
    for (let i = 0; i < frames; i++) {
      engine.update();
    }
  } finally {
    now.mockRestore();
  }
}

function createParticleRenderer(engine: Engine): ParticleRenderer {
  const scene = engine.sceneManager.activeScene;
  const entity = scene.getRootEntity().createChild("FOL_MixedAxis");
  const renderer = entity.addComponent(ParticleRenderer);
  renderer.setMaterial(new ParticleMaterial(engine));

  const generator = renderer.generator;
  generator.useAutoRandomSeed = false;
  generator.main.duration = 5;
  generator.main.isLoop = false;
  generator.main.maxParticles = 1000;
  generator.main.startLifetime.constant = 10;
  generator.emission.rateOverTime.constant = 0;
  return renderer;
}

describe("ForceOverLifetime", () => {
  let engine: Engine;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const root = engine.sceneManager.activeScene.createRootEntity("root");
    root.createChild("Camera").addComponent(Camera);
    engine.run();
  });

  it("keeps constant axes fixed when another axis is random", () => {
    const renderer = createParticleRenderer(engine);
    const { forceOverLifetime } = renderer.generator;
    forceOverLifetime.enabled = true;
    forceOverLifetime.forceX = new ParticleCompositeCurve(-1, 1);
    forceOverLifetime.forceY.constant = 2;
    forceOverLifetime.forceZ.constant = -3;

    renderer.generator._updateShaderData(renderer.shaderData);

    const macros = renderer.shaderData["_macroCollection"];
    expect(macros.isEnable(FOL_CONSTANT_MODE_MACRO)).to.eq(true);
    expect(macros.isEnable(FOL_CURVE_MODE_MACRO)).to.eq(false);
    expect(macros.isEnable(FOL_RANDOM_MODE_MACRO)).to.eq(true);
    const minConstant = renderer.shaderData.getVector3(FOL_MIN_CONST);
    const maxConstant = renderer.shaderData.getVector3(FOL_MAX_CONST);
    expect([minConstant.x, minConstant.y, minConstant.z]).to.deep.eq([-1, 2, -3]);
    expect([maxConstant.x, maxConstant.y, maxConstant.z]).to.deep.eq([1, 2, -3]);

    forceOverLifetime.forceX = new ParticleCompositeCurve(new ParticleCurve(new CurveKey(0, -1), new CurveKey(1, 1)));
    forceOverLifetime.forceY = new ParticleCompositeCurve(-2, 3);
    renderer.generator._updateShaderData(renderer.shaderData);

    expect(macros.isEnable(FOL_CONSTANT_MODE_MACRO)).to.eq(false);
    expect(macros.isEnable(FOL_CURVE_MODE_MACRO)).to.eq(true);
    expect(macros.isEnable(FOL_RANDOM_MODE_MACRO)).to.eq(true);
    const curveMin = renderer.shaderData.getFloatArray("renderer_FOLMinGradientX");
    const curveMax = renderer.shaderData.getFloatArray("renderer_FOLMaxGradientX");
    expect(Array.from(curveMin)).to.deep.eq([0, -1, 1, 1, 0, 0, 0, 0]);
    expect(Array.from(curveMax)).to.deep.eq([0, -1, 1, 1, 0, 0, 0, 0]);
    const twoConstantsMin = renderer.shaderData.getFloatArray("renderer_FOLMinGradientY");
    const twoConstantsMax = renderer.shaderData.getFloatArray("renderer_FOLMaxGradientY");
    expect(Array.from(twoConstantsMin)).to.deep.eq([0, -2, 1, -2, 0, 0, 0, 0]);
    expect(Array.from(twoConstantsMax)).to.deep.eq([0, 3, 1, 3, 0, 0, 0, 0]);
    const constantMin = renderer.shaderData.getFloatArray("renderer_FOLMinGradientZ");
    const constantMax = renderer.shaderData.getFloatArray("renderer_FOLMaxGradientZ");
    expect(Array.from(constantMin)).to.deep.eq([0, -3, 1, -3, 0, 0, 0, 0]);
    expect(Array.from(constantMax)).to.deep.eq([0, -3, 1, -3, 0, 0, 0, 0]);

    forceOverLifetime.forceY.constantMin = -4;
    renderer.generator._updateShaderData(renderer.shaderData);
    expect(renderer.shaderData.getFloatArray("renderer_FOLMinGradientY")).to.eq(twoConstantsMin);
    expect(Array.from(twoConstantsMin)).to.deep.eq([0, -4, 1, -4, 0, 0, 0, 0]);

    forceOverLifetime.forceX = new ParticleCompositeCurve(
      new ParticleCurve(new CurveKey(0, -1), new CurveKey(1, -1)),
      new ParticleCurve(new CurveKey(0, 1), new CurveKey(1, 1))
    );
    forceOverLifetime.forceY = new ParticleCompositeCurve(2);
    renderer.generator._updateShaderData(renderer.shaderData);

    expect(macros.isEnable(FOL_CONSTANT_MODE_MACRO)).to.eq(false);
    expect(macros.isEnable(FOL_CURVE_MODE_MACRO)).to.eq(true);
    expect(macros.isEnable(FOL_RANDOM_MODE_MACRO)).to.eq(true);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMinGradientX"))).to.deep.eq([
      0, -1, 1, -1, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMaxGradientX"))).to.deep.eq([
      0, 1, 1, 1, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMinGradientY"))).to.deep.eq([
      0, 2, 1, 2, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMaxGradientY"))).to.deep.eq([
      0, 2, 1, 2, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMinGradientZ"))).to.deep.eq([
      0, -3, 1, -3, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMaxGradientZ"))).to.deep.eq([
      0, -3, 1, -3, 0, 0, 0, 0
    ]);

    forceOverLifetime.forceX = new ParticleCompositeCurve(new ParticleCurve(new CurveKey(0, -1), new CurveKey(1, 1)));
    renderer.generator._updateShaderData(renderer.shaderData);

    expect(macros.isEnable(FOL_CONSTANT_MODE_MACRO)).to.eq(false);
    expect(macros.isEnable(FOL_CURVE_MODE_MACRO)).to.eq(true);
    expect(macros.isEnable(FOL_RANDOM_MODE_MACRO)).to.eq(false);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMaxGradientX"))).to.deep.eq([
      0, -1, 1, 1, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMaxGradientY"))).to.deep.eq([
      0, 2, 1, 2, 0, 0, 0, 0
    ]);
    expect(Array.from(renderer.shaderData.getFloatArray("renderer_FOLMaxGradientZ"))).to.deep.eq([
      0, -3, 1, -3, 0, 0, 0, 0
    ]);

    renderer.entity.destroy();
  });

  it("writes random factors for particles when only one force axis is random", () => {
    const renderer = createParticleRenderer(engine);
    const generator = renderer.generator;
    const { forceOverLifetime } = generator;
    forceOverLifetime.enabled = true;
    forceOverLifetime.forceX = new ParticleCompositeCurve(-1, 1);
    forceOverLifetime.forceY.constant = 2;
    forceOverLifetime.forceZ.constant = -3;

    generator.emission.addBurst(new Burst(0, new ParticleCompositeCurve(2), 1, 0.01));
    generator.stop(true, ParticleStopMode.StopEmittingAndClear);
    generator.play();
    updateEngine(engine, 3);

    expect(generator._getAliveParticleCount()).to.eq(2);
    const vertices = (generator as any)._instanceVertices as Float32Array;
    const first = Array.from(vertices.slice(FORCE_RANDOM_OFFSET, FORCE_RANDOM_OFFSET + 3));
    const second = Array.from(
      vertices.slice(FLOAT_STRIDE + FORCE_RANDOM_OFFSET, FLOAT_STRIDE + FORCE_RANDOM_OFFSET + 3)
    );
    expect(first.every((value) => value > 0 && value < 1)).to.eq(true);
    expect(second.every((value) => value > 0 && value < 1)).to.eq(true);
    expect(first).to.not.deep.eq(second);

    renderer.entity.destroy();
  });
});
