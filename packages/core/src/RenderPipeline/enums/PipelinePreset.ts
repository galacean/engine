/**
 * Frame flow a configurable pipeline assembles.
 * @remarks
 * A preset only selects which built-in step list is installed; the steps themselves keep reading
 * the pipeline state they were built for. Adding a new flow means adding a preset and one factory,
 * not writing another pipeline class.
 */
export enum PipelinePreset {
  /** Single-pass forward: opaque, background, transparent, post-process. */
  Forward = 0,

  /**
   * Forward plus tiled light culling.
   * @remarks
   * Reserved: the current tile culling lives in the deferred lighting pass, so this preset installs
   * the forward step list for now. The clustered forward steps land in the next stage.
   */
  ForwardPlus = 1,

  /** G-buffer for opaque geometry plus a full-screen lighting pass, forward for the rest. */
  Deferred = 2,

  /**
   * 纯 2D：前向步骤表，但关掉阴影、深度预通道、环境光遮蔽与不透明纹理拷贝。
   * @remarks
   * 2D 内容全部走半透明队列（`2D/Sprite.shader` 不写深度），阴影贴图与深度预通道对它们
   * 没有任何收益，只会白花一次全屏深度与一次 shadow map。排序键用
   * `(sortLayer, orderInLayer)`，不做 Y 排序。UI 仍然参与流程（"UIRender" 步骤保留）。
   */
  Pure2D = 3,

  /**
   * 3D + 2D 混合：前向步骤表全开，2D 内容作为半透明队列叠在 3D 之上。
   * @remarks
   * 2D 图层用 `(sortLayer, orderInLayer)` 控制谁在上面，3D 内容这两个字段恒为 0，
   * 因此 3D 内部顺序仍由 `priority` 与距离决定。需要 2D 夹在 3D 物体中间时，
   * 用 Camera Stack（下一轮）而不是这个 preset。
   */
  Mixed = 4,

  /**
   * 2.5D：混合流程 + 同层内按世界 Y 排序。
   * @remarks
   * 开启 {@link BaseRenderPipeline.sort2DByY}，同一 `(sortLayer, orderInLayer)` 下的 2D 元素
   * 按 `sortY`（世界 Y）从大到小绘制，站位靠下的角色压在上面。斜 45° 三渲二项目用这一套。
   */
  TwoPointFiveD = 5
}
