import { Engine } from "../Engine";
import { CullingResults } from "../RenderPipeline/CullingResults";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { RenderPassDescriptor } from "../renderingHardwareInterface";

/**
 * PipelinePass is a base class for all pipeline passes.
 */
export abstract class PipelinePass<T = CullingResults> {
  protected _passDescriptor = new RenderPassDescriptor();

  constructor(public readonly engine: Engine) {}

  /**
   * Render this pass for a camera.
   * @param context - Rendering context
   * @param input - Render input of this pass
   */
  abstract onRender(context: RenderContext, input: T): void;
}
