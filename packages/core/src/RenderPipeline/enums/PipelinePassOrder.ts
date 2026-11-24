/**
 * 管线 pass 的执行槽位（顺序即数值大小）。
 * @remarks
 * 对标 URP 中 RendererFeature 插入默认渲染流程的位置：自定义 pass 选择一个槽位，
 * 就会在该槽位对应的默认阶段前后执行。槽位之间留出间隔，方便后续在两个阶段之间再插一档。
 */
export enum PipelinePassOrder {
  /** 阴影贴图生成（ShadowCasterPass） */
  ShadowCaster = 0,
  /** 深度预渲染（DepthOnlyPass，生成相机深度纹理） */
  DepthPrepass = 10,
  /** 深度预渲染之后、不透明之前（如 SAO 环境光遮蔽） */
  AfterDepthPrepass = 20,
  /** 不透明 + AlphaTest 队列 */
  Opaque = 30,
  /** 不透明之后、半透明之前（如不透明纹理拷贝） */
  AfterOpaque = 40,
  /** 半透明队列之前的自定义插入点 */
  BeforeTransparent = 50,
  /** 半透明队列 */
  Transparent = 60,
  /** 半透明之后、后处理之前 */
  AfterTransparent = 70,
  /** 后处理（PostProcessManager） */
  PostProcess = 80,
  /** 终态 blit（FinalPass，sRGB 转换 / FXAA） */
  FinalBlit = 90
}
