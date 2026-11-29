import { Camera } from "../Camera";
import { ForwardRenderPipeline } from "./ForwardRenderPipeline";
import { DeferredRenderPipeline } from "./DeferredRenderPipeline";
import { LightTileCulling } from "./LightTileCulling";
import { PipelineStep } from "./PipelineStep";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { PipelinePreset } from "./enums/PipelinePreset";
import { PipelinePassOrder } from "./enums/PipelinePassOrder";
import { RenderContext } from "./RenderContext";

/**
 * Render pipeline whose frame flow is selected by a preset instead of by class inheritance.
 * @remarks
 * The two existing pipelines differ only in which step list they install, so this class holds no
 * rendering logic of its own: `_createSteps` maps a {@link PipelinePreset} to a built-in factory.
 * Swapping `preset` at runtime rebuilds the step list and takes effect on the next frame, which is
 * what makes a camera able to switch between forward and deferred without recreating the pipeline.
 *
 * Custom steps still go through {@link ForwardRenderPipeline.insertStep}, so a project adds its own
 * work the same way regardless of the preset in use.
 *
 * Limits of this first version: `ForwardPlus` installs the forward list plus a
 * `ForwardPlusLightTiles` step that rebuilds the per-tile light data right before the opaque queue,
 * and step parameters live on the step itself (`PipelineStep.params`) instead of on pipeline fields.
 */
export class ConfigurableRenderPipeline extends DeferredRenderPipeline {
  /** 前向图块剔除的编译宏，开在相机级 shaderData 上 */
  private static readonly _tileCullingMacro = "SCENE_LIGHT_TILE_CULLING";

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

    // 换管线是同一个相机上的对象替换，旧管线的相机级宏会留在 camera.shaderData 上，
    // 非 Forward+ 的新管线必须先摘掉它，否则前向材质会带着过期的掩码继续剔除灯。
    if (this._preset !== PipelinePreset.ForwardPlus) {
      camera.shaderData.disableMacro(ConfigurableRenderPipeline._tileCullingMacro);
    }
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
    if (value !== PipelinePreset.ForwardPlus && this._camera) {
      // 切离 Forward+ 时要摘掉相机级宏，否则前向材质会继续带着图块剔除编译。
      this._camera.shaderData.disableMacro(ConfigurableRenderPipeline._tileCullingMacro);
    }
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
   * Drop the camera-level tiled culling macro before the base class releases the camera.
   */
  override destroy(): void {
    if (this._camera?.shaderData) {
      this._camera.shaderData.disableMacro(ConfigurableRenderPipeline._tileCullingMacro);
    }
    super.destroy();
  }

  /**
   * Pick the built-in step list for the current preset, then drop the steps the asset disables.
   * @remarks
   * Runs once from the base constructor too, before `_preset` and `_customSteps` are assigned,
   * hence the fallbacks.
   */
  protected override _createSteps(): PipelineStep[] {
    const source =
      this._preset === PipelinePreset.Forward
        ? ForwardRenderPipeline.createForwardSteps(this)
        : this._preset === PipelinePreset.ForwardPlus
          ? ConfigurableRenderPipeline._createForwardPlusSteps(this)
          : DeferredRenderPipeline.createDeferredSteps(this);

    const disabled = this.asset?.disabledSteps;
    if (!disabled || disabled.length === 0) {
      return source;
    }
    return source.filter((step) => disabled.indexOf(step.name) < 0);
  }

  /**
   * 前向列表 + 一步图块灯剔除。
   * @remarks
   * 步骤只负责每帧重建掩码、绑 uniform、开关相机级宏；真正的「这盏灯是否覆盖本像素」
   * 判断在 `LightDirectPBR.glsl` 的灯循环里（`SCENE_LIGHT_TILE_CULLING` 变体）。
   * 灯数超掩码容量时 `_updateTileCulling` 会关掉宏，退回全灯循环，画面不变。
   */
  private static _createForwardPlusSteps(pipeline: ConfigurableRenderPipeline): PipelineStep[] {
    const steps = ForwardRenderPipeline.createForwardSteps(pipeline);
    steps.push({
      name: "ForwardPlusLightTiles",
      // 必须排在不透明队列之前，保证材质编译前宏已经打开
      order: PipelinePassOrder.Opaque - 1,
      enabled: true,
      // 图块尺寸挂在步骤参数上，外部按步骤名改即可
      params: { tileSize: LightTileCulling.TILE_SIZE },
      run: (context: RenderContext) => {
        const step = pipeline.getStep("ForwardPlusLightTiles")!;
        const tileSize = (step.params!.tileSize as number) ?? LightTileCulling.TILE_SIZE;
        pipeline._updateTileCulling(context.camera, context.camera.shaderData, tileSize);
      }
    });
    return steps;
  }
}

