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
  /** 项目自己插入的步骤，切 preset 重建内置列表时要原样装回去 */
  private _customSteps: PipelineStep[] = [];

  /**
   * Create a configurable render pipeline.
   * @param camera - Camera the pipeline is installed on
   * @param asset - Quality settings, defaults to a new asset
   * @param preset - Initial frame flow; when omitted, {@link RenderPipelineAsset.preset} is used
   */
  constructor(camera: Camera, asset?: RenderPipelineAsset, preset?: PipelinePreset) {
    super(camera, asset);
    // 基类构造里已经按 undefined 的 preset 建过一次列表，这里按真实入参重建
    this._preset = preset ?? this.asset.preset ?? PipelinePreset.Deferred;
    this._steps = this._createSteps();
  }

  /**
   * Swap the asset and let its {@link RenderPipelineAsset.preset} take over the frame flow.
   */
  override set asset(value: RenderPipelineAsset) {
    super.asset = value;
    if (value && value.preset !== this._preset) {
      this.preset = value.preset;
    }
  }

  override get asset(): RenderPipelineAsset {
    return super.asset;
  }

  /**
   * Frame flow in use.
   * @remarks
   * Assigning a different preset rebuilds the built-in step list immediately and re-attaches the
   * steps inserted by the project, so passes, render targets and custom steps are kept; the
   * pipeline itself is not recreated.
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
    for (let i = 0, n = this._customSteps.length; i < n; ++i) {
      this._steps.push(this._customSteps[i]);
    }
    this._sortSteps();
  }

  /**
   * Insert a step and remember it, so a later preset switch can restore it.
   * @param step - Step object; `order` decides where it runs
   */
  override insertStep(step: PipelineStep): void {
    super.insertStep(step);
    if (!this._customSteps.includes(step)) {
      this._customSteps.push(step);
    }
  }

  /**
   * Remove a step and forget it, so a later preset switch does not bring it back.
   * @param step - Step object or step name
   * @returns `true` when a step was removed
   */
  override removeStep(step: PipelineStep | string): boolean {
    const name = typeof step === "string" ? step : step.name;
    this._customSteps = this._customSteps.filter((item) => item.name !== name);
    return super.removeStep(step);
  }

  /**
   * Pick the built-in step list for the current preset, then drop the steps the asset disables.
   * @remarks
   * Runs once from the base constructor too, before `_preset` and `_customSteps` are assigned,
   * hence the fallbacks.
   */
  protected override _createSteps(): PipelineStep[] {
    const source =
      this._preset === PipelinePreset.Forward || this._preset === PipelinePreset.ForwardPlus
        ? BasicRenderPipeline.createForwardSteps(this)
        : DeferredRenderPipeline.createDeferredSteps(this);

    const disabled = this.asset?.disabledSteps;
    if (!disabled || disabled.length === 0) {
      return source;
    }
    return source.filter((step) => disabled.indexOf(step.name) < 0);
  }
}
