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

describe("自定义 pass 槽位分发", function () {
  it("注册在 Transparent 槽位的 pass 在透明队列之后被执行", async () => {
    const engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const camera = engine.sceneManager.scenes[0].createRootEntity().addComponent(Camera);
    // @ts-ignore 访问内部注册表与步骤列表
    const pipeline: any = camera.renderPipeline;

    const calls: string[] = [];
    class OrderPass extends PipelinePass {
      override onRender(): void {
        calls.push("pass");
      }
    }
    pipeline.registerPass(new OrderPass(engine), PipelinePassOrder.Transparent);

    // 屏蔽真实绘制，只观察分发顺序：队列先跑，注册在该槽位的 pass 紧随其后
    const originalRenderTransparentQueue = pipeline._renderTransparentQueue;
    pipeline._renderTransparentQueue = () => calls.push("queue");
    const step = pipeline._steps.find((s: any) => s.order === PipelinePassOrder.Transparent);
    step.run({}, { camera: { scene: { _maskManager: { clearMask() {} } } } });
    pipeline._renderTransparentQueue = originalRenderTransparentQueue;

    expect(calls).to.deep.equal(["queue", "pass"]);
  });

  it("UIRender 槽位用 DisorderedArray.get 判定最后一台相机，并始终分发", async () => {
    const engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const camera = engine.sceneManager.scenes[0].createRootEntity().addComponent(Camera);
    // @ts-ignore 访问内部注册表、步骤列表与组件管理器
    const pipeline: any = camera.renderPipeline;
    // @ts-ignore 注入槽位可替换
    const componentsManager: any = camera.scene!._componentsManager;

    const calls: number[] = [];
    class SlotPass extends PipelinePass {
      override onRender(): void {
        calls.push(this.renderOrder);
      }
    }
    pipeline.registerPass(new SlotPass(engine), PipelinePassOrder.UIRender);

    // 用 Proxy 模拟 DisorderedArray：除 length 与 get(i) 外，任何数字下标访问都直接抛错。
    // 旧实现写 `cameras[length - 1]`，在真实 DisorderedArray 上拿到 undefined 而不报错，
    // 判定永远不成立，Overlay UI 一个都不画；这里把这种写法变成可见的失败。
    const originalCameras = componentsManager._activeCameras;
    const originalCanvases = componentsManager._overlayCanvases;
    const originalSort = componentsManager.sortOverlayUICanvases;
    componentsManager._activeCameras = new Proxy(
      { length: 1, get: () => camera },
      {
        get(target: any, prop) {
          if (typeof prop === "string" && /^\d+$/.test(prop)) {
            throw new Error("DisorderedArray 只能用 get(i)，不能数字下标");
          }
          return target[prop];
        }
      }
    );
    // canvas 留空：这条用例只验证「最后一台相机判定没走下标」与「槽位一定分发」，
    // 真实绘制需要完整 UICanvas，交给端到端验证。
    componentsManager._overlayCanvases = { length: 0 };
    componentsManager.sortOverlayUICanvases = () => {};

    const step = pipeline._steps.find((s: any) => s.order === PipelinePassOrder.UIRender);
    let thrown: unknown = null;
    try {
      step.run({}, { camera });
    } catch (e) {
      thrown = e;
    } finally {
      componentsManager._activeCameras = originalCameras;
      componentsManager._overlayCanvases = originalCanvases;
      componentsManager.sortOverlayUICanvases = originalSort;
    }

    expect(thrown).to.equal(null);
    // 不管有没有 canvas 要画，注册在该槽位的 pass 必须被分发
    expect(calls).to.deep.equal([PipelinePassOrder.UIRender]);
  });
});
