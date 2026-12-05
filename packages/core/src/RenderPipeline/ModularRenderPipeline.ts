import { Camera } from "../Camera";
import { Engine } from "../Engine";
import type { CullingResults } from "./CullingResults";
import { PipelineStep } from "./PipelineStep";
import { PipelinePreset } from "./enums/PipelinePreset";
import { RenderContext } from "./RenderContext";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { BaseRenderPipeline } from "./BaseRenderPipeline";
import { ForwardRenderPipeline } from "./ForwardRenderPipeline";
import { ForwardPlusRenderPipeline } from "./ForwardPlusRenderPipeline";
import { DeferredRenderPipeline } from "./DeferredRenderPipeline";
import { DeferredLightingFeatures } from "./DeferredLightingFeatures";
import { DeferredStepsHost } from "./DeferredStepsHost";
import { TileCullingState } from "./TileCullingState";

/**
 * 模块化渲染管线：帧流程由 preset 选，能力（前向 / 前向+ 图块剔除 / 延迟光照）按需组装。
 * @remarks
 * 继承的是抽象基类 {@link BaseRenderPipeline}，与三条具体管线是兄弟关系而不是父子：
 * 它不实现任何一段渲染逻辑，只做装配——`_createSteps` 按 {@link PipelinePreset} 去取
 * `ForwardRenderPipeline.createForwardSteps` / `ForwardPlusRenderPipeline.createForwardPlusSteps` /
 * `DeferredRenderPipeline.createDeferredSteps` 这三张内置表，再把项目自己插入的步骤接回去。
 *
 * 三个能力各自独立持有资源：前向+ 用 {@link TileCullingState} 存图块掩码，延迟用
 * {@link DeferredLightingFeatures} 存 G-buffer 与全屏光照材质。因此同一个相机可以在帧间切换
 * 前向、前向+、延迟而不重建管线对象，`disabledSteps` 还能按名字摘掉其中任意一步。
 *
 * 命名说明：本类是本项目「通用可配置管线」的落地物，刻意不叫 URP——Unity 的 URP 是本项目
 * 参照结构而非对标对象，同名会造成实现范围与能力上的误解。
 */
export class ModularRenderPipeline extends BaseRenderPipeline implements DeferredStepsHost {
  /** 前向图块剔除的编译宏，开在相机级 shaderData 上 */
  private static readonly _tileCullingMacro = TileCullingState.MACRO;

  private _preset: PipelinePreset;
  /** 项目自己插入的步骤，切 preset 重建内置列表时要原样装回去 */
  private _customSteps: PipelineStep[] = [];
  private _features: DeferredLightingFeatures;
  private _engine: Engine;

  /**
   * 是否给聚光灯投阴影，仅延迟流程读取。
   * @remarks
   * 该功能目前未闭合：开启后主相机画面只剩背景，根因未定位，因此默认关闭。
   */
  spotShadowsEnabled = false;

  /**
   * Create a modular render pipeline.
   * @param camera - Camera the pipeline is installed on
   * @param asset - Quality settings, defaults to a new asset
   * @param preset - Initial frame flow; when omitted, {@link RenderPipelineAsset.preset} is used
   */
  constructor(camera: Camera, asset?: RenderPipelineAsset, preset?: PipelinePreset) {
    super(camera, asset);
    this._engine = camera.engine;
    this._features = new DeferredLightingFeatures(camera.engine);
    // 基类构造里已经按 undefined 的 preset 建过一次列表，这里按真实入参重建
    this._preset = preset ?? this.asset?.preset ?? PipelinePreset.Deferred;
    this._steps = this._createSteps();

    // 换管线是同一个相机上的对象替换，旧管线的相机级宏会留在 camera.shaderData 上，
    // 非 Forward+ 的新管线必须先摘掉它，否则前向材质会带着过期的掩码继续剔除灯。
    if (this._preset !== PipelinePreset.ForwardPlus) {
      camera.shaderData.disableMacro(ModularRenderPipeline._tileCullingMacro);
    }
  }

  /**
   * 延迟能力对象，供外部读取 G-buffer 与剔除资源。
   */
  get features(): DeferredLightingFeatures {
    return this._features;
  }

  /** 引擎实例 */
  get engine(): Engine {
    return this._engine;
  }

  /** 本帧的收集结果 */
  get cullingResults(): CullingResults {
    return this._cullingResults;
  }

  /**
   * 是否启用逐图块灯光剔除，仅前向+ 与延迟流程使用。
   * @remarks
   * 关闭后与不剔除时画面完全一致，用于 A/B 对比与性能基准。
   */
  get tileCullingEnabled(): boolean {
    return this._features.tileCulling.enabled;
  }

  set tileCullingEnabled(value: boolean) {
    this._features.tileCulling.enabled = value;
  }

  /**
   * 逐图块剔除的统计数据。
   */
  get tileCullingStats(): TileCullingState["stats"] {
    return this._features.tileCulling.stats;
  }

  /**
   * Whether the current device can actually run the deferred flow.
   * @remarks
   * 能力不足时延迟步骤会自动退回前向，画面仍是可用的前向结果而不是黑屏。
   */
  get isSupported(): boolean {
    return this._features.isSupported;
  }

  /**
   * 当前帧流程。
   * @remarks
   * 赋值另一个 preset 会立即重建内置步骤列表并装回项目自定义步骤，pass、渲染目标与步骤对象都保留，
   * 管线对象本身不重建。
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
      this._camera.shaderData.disableMacro(ModularRenderPipeline._tileCullingMacro);
    }
    this._steps = this._createSteps();
    for (let i = 0, n = this._customSteps.length; i < n; ++i) {
      this._steps.push(this._customSteps[i]);
    }
    this._sortSteps();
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
      this._camera.shaderData.disableMacro(ModularRenderPipeline._tileCullingMacro);
    }
    this._features.destroy();
    super.destroy();
  }

  prepareRender(context: RenderContext): void {
    this._prepareRender(context);
  }

  renderOpaqueQueue(context: RenderContext): void {
    this._renderOpaqueQueue(context);
  }

  renderAlphaTestQueue(context: RenderContext): void {
    this._renderAlphaTestQueue(context);
  }

  runCustomPasses(context: RenderContext, order: number): void {
    this._runCustomPasses(context, this._cullingResults, order);
  }

  /**
   * 按 preset 取内置步骤表，再摘掉 `disabledSteps` 里点名的步骤。
   * @remarks
   * 基类构造里也会调用一次，那时 `_preset` 尚未赋值，因此按 Deferred 兜底。
   */
  protected override _createSteps(): PipelineStep[] {
    let source: PipelineStep[];
    const preset = this._preset ?? this.asset?.preset ?? PipelinePreset.Deferred;
    switch (preset) {
      case PipelinePreset.Forward:
        this.castShadows = true;
        this.ambientOcclusionEnabled = true;
        this.sort2DByY = false;
        source = ForwardRenderPipeline.createForwardSteps(this);
        break;
      case PipelinePreset.Pure2D:
        // 纯 2D：物理上不需要阴影、深度预通道、AO 和不透明纹理拷贝
        this.sort2DByY = false;
        this.castShadows = false;
        this.ambientOcclusionEnabled = false;
        source = ForwardRenderPipeline.createForwardSteps(this).filter(
          (step) => RenderPipelineAsset.Pure2DDisabledSteps.indexOf(step.name) < 0
        );
        break;
      case PipelinePreset.Mixed:
        this.castShadows = true;
        this.ambientOcclusionEnabled = true;
        this.sort2DByY = false;
        source = ForwardRenderPipeline.createForwardSteps(this);
        break;
      case PipelinePreset.TwoPointFiveD:
        // 2.5D：混合流程 + 同层内 Y 排序
        this.castShadows = true;
        this.ambientOcclusionEnabled = true;
        this.sort2DByY = true;
        source = ForwardRenderPipeline.createForwardSteps(this);
        break;
      case PipelinePreset.ForwardPlus:
        source = ForwardPlusRenderPipeline.createForwardPlusSteps(this, (context, tileSize) => {
          this._features.updateTileCulling(
            context.camera,
            context.camera.shaderData,
            tileSize,
            context.renderWidth || undefined,
            context.renderHeight || undefined
          );
        });
        break;
      default:
        source = DeferredRenderPipeline.createDeferredSteps(this, ForwardRenderPipeline.createForwardSteps(this));
        break;
    }

    const disabled = this.asset?.disabledSteps;
    if (!disabled || disabled.length === 0) {
      return source;
    }
    source = source.filter((step) => disabled.indexOf(step.name) < 0);
    return source;
  }
}

