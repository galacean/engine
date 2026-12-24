import type { Engine } from "../Engine";
import type { CullingResults } from "./CullingResults";
import type { DeferredLightingFeatures } from "./DeferredLightingFeatures";
import type { PipelineStep } from "./PipelineStep";
import type { RenderContext } from "./RenderContext";

/**
 * 延迟步骤表需要的宿主能力。
 * @remarks
 * 步骤表不只属于 `DeferredRenderPipeline`：装配器（`ModularRenderPipeline`）同样要能装一套
 * 延迟流程。把所需的字段与方法收成一个接口，谁实现谁就能用自己的资源跑同一套步骤，
 * 工厂函数也就不必绑定在某条继承链上。
 */
export interface DeferredStepsHost {
  /** 延迟光照资源 */
  readonly features: DeferredLightingFeatures;
  /** 是否给聚光灯投阴影 */
  readonly spotShadowsEnabled: boolean;
  /** 引擎实例 */
  readonly engine: Engine;
  /** 本帧的收集结果 */
  readonly cullingResults: CullingResults;
  /** 按主相机重填队列（聚光灯阴影 pass 画完后需要） */
  prepareRender(context: RenderContext): void;
  /** 用默认 pass 画不透明队列 */
  renderOpaqueQueue(context: RenderContext): void;
  /** 用默认 pass 画 AlphaTest 队列 */
  renderAlphaTestQueue(context: RenderContext): void;
  /** 跑该 order 上登记的自定义 pass */
  runCustomPasses(context: RenderContext, order: number): void;
  /** 按名字取步骤，用于读步骤参数 */
  getStep(name: string): PipelineStep | undefined;
}
