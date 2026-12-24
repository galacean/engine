import { Engine } from "../Engine";
import { CullingResults } from "./CullingResults";
import { RenderContext } from "./RenderContext";

/**
 * 管线单个 pass 的基类，对标 Unity SRP 的 ScriptableRenderPass。
 * @remarks
 * 一个 pass 负责帧流程中的一段独立工作（阴影、深度预渲染、不透明队列、后处理等）。
 * pass 之间通过 RenderContext 与 CullingResults 交接，不直接持有彼此的内部状态。
 * 泛型参数 `T` 是 `onRender` 的入参类型，默认是剔除结果；需要别的输入时（例如上一 pass
 * 产出的 RT）由子类显式指定。
 */
export abstract class PipelinePass<T = CullingResults> {
  /**
   * 执行槽位，见 {@link PipelinePassOrder}。
   * @remarks
   * 数值越小越先执行；同槽位内按注册先后执行。自定义 pass 用它把自己插到默认流程的指定阶段之间。
   */
  renderOrder: number;

  constructor(
    public readonly engine: Engine,
    renderOrder: number = 0
  ) {
    this.renderOrder = renderOrder;
  }

  /**
   * 相机级配置钩子：分配或复用本 pass 持有的 RenderTarget，在 onRender 之前调用。
   * @remarks
   * 签名由各子类按需要扩展参数（例如深度 pass 接收上一个 pass 的深度 RT），基类只做宽松约束。
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onConfig?(...args: any[]): void;

  /**
   * 执行本 pass 的绘制。
   * @param context - 渲染上下文（相机、虚拟相机、渲染目标等）
   * @param input - 本 pass 的输入（默认是本帧剔除结果）
   */
  abstract onRender(context: RenderContext, input: T): void;

  /**
   * 帧末归还本 pass 从 RenderTargetPool 申请的资源。
   * @remarks
   * 参数由子类按需要扩展（例如 AO pass 需要 camera 清掉相机上的 AO 纹理）。
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  release?(...args: any[]): void;
}