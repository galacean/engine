import { Camera } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { PipelinePass } from "@galacean/engine-core/src/RenderPipeline/PipelinePass";
import { PipelinePassOrder } from "@galacean/engine-core/src/RenderPipeline/enums/PipelinePassOrder";
import { beforeAll, describe, expect, it } from "vitest";

// 测试用桩 pass：记录 release 是否被调用，onRender 空实现
class StubPass extends PipelinePass {
  released = false;

  override onRender(): void {}

  override release(): void {
    this.released = true;
  }
}

describe("RenderPipeline pass 注册/注销", function () {
  const canvasDOM = new OffscreenCanvas(256, 256);
  let engine: WebGLEngine;
  let camera: Camera;
  // @ts-ignore 访问内部注册表以校验条目数量
  let pipeline: any;

  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: canvasDOM });
    const rootEntity = engine.sceneManager.scenes[0].createRootEntity();
    camera = rootEntity.addComponent(Camera);
    pipeline = camera.renderPipeline;
  });

  it("注册 pass 后进入内部注册表并带上槽位", () => {
    const pass = new StubPass(engine);
    pipeline.registerPass(pass, PipelinePassOrder.BeforeTransparent);
    expect(pipeline._customPasses.length).to.equal(1);
    expect(pass.renderOrder).to.equal(PipelinePassOrder.BeforeTransparent);
  });

  it("同一实例重复注册不会留两份", () => {
    const pass = new StubPass(engine);
    pipeline.registerPass(pass, PipelinePassOrder.Opaque);
    pipeline.registerPass(pass, PipelinePassOrder.AfterOpaque);
    expect(pipeline._customPasses.filter((p: PipelinePass) => p === pass).length).to.equal(1);
    // 第二次注册更新槽位
    expect(pass.renderOrder).to.equal(PipelinePassOrder.AfterOpaque);
  });

  it("注销返回 true 并触发 release，再次注销返回 false", () => {
    const pass = new StubPass(engine);
    pipeline.registerPass(pass, PipelinePassOrder.Transparent);
    expect(pipeline.unregisterPass(pass)).to.equal(true);
    expect(pass.released).to.equal(true);
    expect(pipeline._customPasses.includes(pass)).to.equal(false);
    expect(pipeline.unregisterPass(pass)).to.equal(false);
  });

  it("注销未注册过的 pass 返回 false 且不报错", () => {
    const pass = new StubPass(engine);
    expect(pipeline.unregisterPass(pass)).to.equal(false);
    expect(pass.released).to.equal(false);
  });
});
