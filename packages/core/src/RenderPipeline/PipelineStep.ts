import { RenderContext } from "./RenderContext";
import { RenderFrameContext } from "./RenderFrameContext";

/**
 * One step of the frame flow.
 * @remarks
 * Steps are plain callbacks instead of classes, so a project can add one with an object literal:
 *
 * ```ts
 * pipeline.insertStep({
 *   name: "HurtFlash",
 *   order: PipelinePassOrder.AfterTransparent,
 *   enabled: true,
 *   run: (context, frame) => { ... }
 * });
 * ```
 *
 * The built-in steps live in the same ordered list as the custom passes registered through
 * `registerPass`, so the whole frame flow can be inspected, disabled and extended from one place.
 */
export interface PipelineStep {
  /** Unique name inside the pipeline, used by `getStep` / `removeStep`. */
  readonly name: string;

  /** Execution slot, see {@link PipelinePassOrder}; lower runs first. */
  order: number;

  /** Disabled steps stay in the list but are skipped. */
  enabled: boolean;

  /**
   * Step 自己的参数。
   * @remarks
   * 这一步的目的：让「怎么跑」跟着步骤走，而不是散落在管线字段上。内置步骤把
   * 自己的可调项（例如图块剔除的 tileSize）放在这里，外部按步骤名取到后改值即可，
   * 不需要新增管线字段；自定义步骤也可以用它携带自己的配置。
   */
  params?: Record<string, unknown>;

  /**
   * Run the step.
   * @param context - Render context (camera, virtual camera, render target)
   * @param frame - Frame state shared between steps
   */
  run(context: RenderContext, frame: RenderFrameContext): void;
}
