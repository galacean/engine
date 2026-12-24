import { CameraClearFlags } from "../enums/CameraClearFlags";
import { TextureCubeFace } from "../texture/enums/TextureCubeFace";
import { CullingResults } from "./CullingResults";
import { RenderContext } from "./RenderContext";
import { RenderElement } from "./RenderElement";
import type { PipelinePass } from "./PipelinePass";
import type { PipelinePassOrder } from "./enums/PipelinePassOrder";

/**
 * 渲染管线契约，对标 Unity 的 ScriptableRenderPipeline。
 * @remarks
 * 相机只负责提供视图/投影矩阵与目标 RT，「一帧怎么剔除、怎么排序、按什么顺序走哪些 pass、
 * 后处理怎么串」全部由管线决定，所以整条管线可以被替换。
 * 最小可用做法是继承 ForwardRenderPipeline 再覆写 render：
 * 基类的 _prepareRender 已开放为 protected，可先复用它的剔除与 renderer 准备，
 * 再用自定义的 pass 顺序绘制 _cullingResults 中已经排好序的三个队列。
 * 管线申请的彩色/深度 RT 由管线自己负责，destroy 时必须归还 engine._renderTargetPool。
 */
export interface IRenderPipeline {
  /**
   * 当前帧的剔除结果，包含不透明、AlphaTest、半透明三个队列。
   * @internal
   */
  _cullingResults: CullingResults;

  /**
   * renderer 入队入口。2D 精灵、文本、粒子、网格、Spine 都通过它把自己推进队列。
   * @remarks
   * 自定义管线不能省略这个方法，否则上述渲染器一条都不会被绘制。
   */
  pushRenderElement(context: RenderContext, renderElement: RenderElement): void;

  /**
   * 执行一帧渲染。
   * @param context - 渲染上下文
   * @param cubeFace - 渲染到立方体贴图时的面
   * @param mipLevel - 渲染到指定 mip 级别
   * @param ignoreClear - 忽略相机的清除标记
   */
  render(context: RenderContext, cubeFace?: TextureCubeFace, mipLevel?: number, ignoreClear?: CameraClearFlags): void;

  /**
   * 注册自定义 pass（可选能力，ForwardRenderPipeline 提供）。
   * @param pass - 自定义 pass 实例
   * @param order - 插入槽位，见 {@link PipelinePassOrder}
   */
  registerPass?(pass: PipelinePass, order: PipelinePassOrder | number): void;

  /**
   * 注销自定义 pass（可选能力，ForwardRenderPipeline 提供）。
   * @param pass - 要移除的 pass 实例
   * @returns 是否找到并移除
   */
  unregisterPass?(pass: PipelinePass): boolean;

  /**
   * 释放管线内部资源。
   */
  destroy(): void;
}

