import { Engine } from "../Engine";
import { CullingResults } from "../RenderPipeline/CullingResults";
import { RenderContext } from "../RenderPipeline/RenderContext";

/**
 * PipelinePass is a base class for all pipeline passes.
 */
export abstract class PipelinePass<T = CullingResults> {
  constructor(public readonly engine: Engine) {}

  /**
   * Render this pass for a camera.
   * @param context - Rendering context
   * @param input - Render input of this pass
   */
  abstract onRender(context: RenderContext, input: T): void;
}
