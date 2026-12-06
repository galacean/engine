/**
 * 管线 pass 的执行槽位（顺序即数值大小）。
 * @remarks
 * 对标 URP 中 RendererFeature 插入默认渲染流程的位置：自定义 pass 选择一个槽位，
 * 就会在该槽位对应的默认阶段前后执行。槽位之间留出间隔，方便后续在两个阶段之间再插一档。
 */
export enum PipelinePassOrder {
  /** 阴影贴图生成（ShadowCasterPass） */
  ShadowCaster = 0,
  /** 聚光灯阴影图生成（延迟管线，在 G-buffer 之前） */
  SpotShadowCaster = 5,
  /** 深度预渲染（DepthOnlyPass，生成相机深度纹理） */
  DepthPrepass = 10,
  /** 深度预渲染之后、不透明之前（如 SAO 环境光遮蔽） */
  AfterDepthPrepass = 20,
  /** 选定颜色目标、清屏、回填背景（帧流程的第一段） */
  SetupTarget = 21,
  /** 不透明 + AlphaTest 队列 */
  Opaque = 30,
  /** 延迟管线的深度补齐：把不透明深度写进颜色目标，供天空/半透明/软粒子做深度测试 */
  GBufferDepthOnly = 32,
  /** 天空盒 / 背景纹理 */
  Background = 35,
  /** 延迟光照（全屏 pass，读 G-buffer 输出光照结果） */
  DeferredLighting = 38,
  /** 延迟光照之后补画 `forwardOnly` 材质的不透明几何 */
  ForwardOnly = 39,
  /** 不透明之后、半透明之前（如不透明纹理拷贝） */
  AfterOpaque = 40,
  /** 半透明队列之前的自定义插入点 */
  BeforeTransparent = 50,
  /**
   * 半透明队列。
   * @remarks
   * 同时是可分发的自定义槽位：注册在该 order 的 pass 在透明队列画完之后、掩码清理之前执行。
   * 想在透明内容之前插入请用 {@link BeforeTransparent}，想在掩码清理之后用 {@link AfterTransparent}。
   */
  Transparent = 60,
  /** 半透明之后、后处理之前 */
  AfterTransparent = 70,
  /** 后处理（PostProcessManager） */
  PostProcess = 80,
  /** 终态 blit（FinalPass，sRGB 转换 / FXAA） */
  FinalBlit = 90,
  /**
   * Overlay UI 绘制。
   * @remarks
   * 默认排在 {@link FinalBlit} 之后：Overlay Canvas 直接画到画布，不属于任何相机的渲染目标，
   * 因此改到 FinalBlit 之前会被随后的 blit 覆盖。把它做成步骤是为了能整体关闭、
   * 或者用 `insertStep` 换成自己的 UI 绘制实现（例如把 UI 画进内部 RT 以便吃后处理）。
   */
  UIRender = 95
}
