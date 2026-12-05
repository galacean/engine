import { BaseRenderPipeline } from "./BaseRenderPipeline";
import { defaultRenderPipelineCreator } from "./DefaultRenderPipeline";
import { PipelineStep } from "./PipelineStep";

/**
 * 前向渲染管线。
 * @remarks
 * 引擎默认的流程：不透明与 AlphaTest 直接画进颜色目标，再画背景、拷贝不透明纹理、半透明、
 * 后处理与最终 blit。与抽象基类的差别只有「步骤表」这一项，帧准备、剔除、目标分配、
 * 自定义 pass 调度都由基类提供。
 *
 * 需要插入自己 pass 的项目直接用这个类即可，不再需要区分「Basic」与「通用」。
 */
export class ForwardRenderPipeline extends BaseRenderPipeline {
  /**
   * 前向步骤表。
   * @remarks 列表内容由 {@link BaseRenderPipeline.createForwardSteps} 提供，与拆分前逐条一致。
   */
  protected _createSteps(): PipelineStep[] {
    return ForwardRenderPipeline.createForwardSteps(this);
  }
}

// 相机默认管线的注册点：`Camera` 不直接 import 本类，避免打包后继承到 undefined
defaultRenderPipelineCreator.create = (camera) => new ForwardRenderPipeline(camera);
