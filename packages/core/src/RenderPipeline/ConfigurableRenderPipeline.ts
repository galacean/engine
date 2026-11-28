import { Camera } from "../Camera";
import { BasicRenderPipeline } from "./BasicRenderPipeline";
import { DeferredRenderPipeline } from "./DeferredRenderPipeline";
import { PipelineStep } from "./PipelineStep";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { PipelinePreset } from "./enums/PipelinePreset";

/**
 * Render pipeline whose frame flow is selected by a preset instead of by class inheritance.
 * @remarks
 * The two existing pipelines differ only in which step list they install, so this class holds no
 * rendering logic of its own: `_createSteps` maps a {@link PipelinePreset} to a built-in factory.
 * Swapping `preset` at runtime rebuilds the step list and takes effect on the next frame, which is
 * what makes a camera able to switch between forward and deferred without recreating the pipeline.
 *
 * Custom steps still go through {@link BasicRenderPipeline.insertStep}, so a project adds its own
 * work the same way regardless of the preset in use.
 *
 * Limits of this first version: `ForwardPlus` installs the forward list for now (the tiled light
 * culling lives inside the deferred lighting pass), and step parameters are still pipeline fields
 * rather than per-step data.
 */
export class ConfigurableRenderPipeline extends DeferredRenderPipeline {
  private _preset: PipelinePreset;

  /**
   * Create a configurable render pipeline.
   * @param camera - Camera the pipeline is installed on
   * @param asset - Quality settings, defaults to a new asset
   * @param preset - Initial frame flow, defaults to {@link PipelinePreset.Deferred}
   */
  constructor(camera: Camera, asset?: RenderPipelineAsset, preset: PipelinePreset = PipelinePreset.Deferred) {
    super(camera, asset);
    // 基类构造里已经按 undefined 的 preset 建过一次列表，这里按真实入参重建
    this._preset = preset;
    this._steps = this._createSteps();
  }

  /**
   * Frame flow in use.
   * @remarks
   * Assigning a different preset rebuilds the step list immediately; it does not recreate the
   * pipeline, so passes, render targets and custom steps registered by the project are kept.
   */
  get preset(): PipelinePreset {
    return this._preset;
  }

  set preset(value: PipelinePreset) {
    if (value === this._preset) {
      return;
    }
    this._preset = value;
    this._steps = this._createSteps();
  }

  /**
   * Pick the built-in step list for the current preset.
   * @remarks
   * Runs once from the base constructor too, before `_preset` is assigned, hence the fallback.
   */
  protected override _createSteps(): PipelineStep[] {
    switch (this._preset ?? PipelinePreset.Deferred) {
      case PipelinePreset.Forward:
      case PipelinePreset.ForwardPlus:
        return BasicRenderPipeline.createForwardSteps(this);
      case PipelinePreset.Deferred:
      default:
        return DeferredRenderPipeline.createDeferredSteps(this);
    }
  }
}
