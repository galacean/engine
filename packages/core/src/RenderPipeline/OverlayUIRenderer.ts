import type { Engine } from "../Engine";
import type { Scene } from "../Scene";
import type { IUICanvas } from "../ui/IUICanvas";
import type { DisorderedArray } from "../utils/DisorderedArray";

/**
 * Overlay UI 绘制入口的间接引用。
 * @remarks
 * `BaseRenderPipeline` 需要调用 `UIUtils.renderOverlay`，但 `UIUtils` 依赖 `Camera`，
 * `Camera` 又依赖 `ForwardRenderPipeline`，直接 import 会形成
 * `BaseRenderPipeline → UIUtils → Camera → ForwardRenderPipeline → BaseRenderPipeline`
 * 的循环，导致打包后 `ForwardRenderPipeline` 继承到 `undefined`。
 *
 * 所以这里只放一个函数槽位，由 `Engine`（本来就依赖 `UIUtils`）在模块初始化时填进去，
 * 管线侧只依赖这个零依赖的模块。
 */
export const overlayUIRenderer: {
  /** 由 `Engine` 在模块加载时赋值为 `UIUtils.renderOverlay`。 */
  render: ((engine: Engine, scene: Scene, canvases: DisorderedArray<IUICanvas>) => void) | null;
} = { render: null };
