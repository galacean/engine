import type { Camera } from "../Camera";
import type { IRenderPipeline } from "./IRenderPipeline";

/**
 * 相机默认管线的创建槽位。
 * @remarks
 * `Camera` 需要在构造时给相机装一条默认管线，但那会形成
 * `BaseRenderPipeline → Camera → ForwardRenderPipeline → BaseRenderPipeline` 的循环，
 * 打包后 `ForwardRenderPipeline` 会在 `BaseRenderPipeline` 之前求值，继承到 `undefined`。
 *
 * 所以 `Camera` 只依赖这个零依赖的槽位，由 `ForwardRenderPipeline` 在自己的模块里注册。
 */
export const defaultRenderPipelineCreator: {
  /** 由 `ForwardRenderPipeline` 模块加载时赋值。 */
  create: ((camera: Camera) => IRenderPipeline) | null;
} = { create: null };
