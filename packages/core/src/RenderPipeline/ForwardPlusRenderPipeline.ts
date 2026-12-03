import { Camera } from "../Camera";
import { ShaderData } from "../shader/ShaderData";
import { PipelineStep } from "./PipelineStep";
import { PipelinePassOrder } from "./enums/PipelinePassOrder";
import { RenderContext } from "./RenderContext";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { LightTileCulling } from "./LightTileCulling";
import { ForwardRenderPipeline } from "./ForwardRenderPipeline";
import { TileCullingState } from "./TileCullingState";
import { BaseRenderPipeline } from "./BaseRenderPipeline";

/**
 * Forward+ 渲染管线：前向流程 + 一步逐图块灯光剔除。
 * @remarks
 * 与纯前向管线相比只多一个 `ForwardPlusLightTiles` 步骤，排在不透明队列之前，负责每帧重建
 * 灯位掩码、绑 uniform、打开相机级宏；「这盏灯是否覆盖本像素」的判断在 `LightDirectPBR.glsl`
 * 的灯循环里（`SCENE_LIGHT_TILE_CULLING` 变体），因此不需要额外的几何 pass。
 *
 * 灯数超过掩码容量（`LightTileCulling.MAX_LIGHTS`）时只截断剔除范围、其余灯视为覆盖所有图块，
 * 并把该帧记为溢出；完全没有点光/聚光时关掉宏，退回全灯循环，画面与不做剔除时一致。
 */
export class ForwardPlusRenderPipeline extends ForwardRenderPipeline {
  private _tileCulling: TileCullingState;

  /**
   * Create a Forward+ render pipeline.
   * @param camera - Camera the pipeline is installed on
   * @param asset - Quality settings, defaults to a new asset
   */
  constructor(camera: Camera, asset?: RenderPipelineAsset) {
    super(camera, asset);
    this._tileCulling = new TileCullingState(camera.engine);
  }

  /**
   * 是否启用逐图块灯光剔除。
   * @remarks
   * 关闭后与纯前向管线完全一致，用于 A/B 对比与性能基准。
   */
  get tileCullingEnabled(): boolean {
    return this._tileCulling.enabled;
  }

  set tileCullingEnabled(value: boolean) {
    this._tileCulling.enabled = value;
  }

  /**
   * 逐图块剔除的统计数据。
   */
  get tileCullingStats(): TileCullingState["stats"] {
    return this._tileCulling.stats;
  }

  override destroy(): void {
    this._tileCulling.destroy();
    super.destroy();
  }

  protected override _createSteps(): PipelineStep[] {
    return ForwardPlusRenderPipeline.createForwardPlusSteps(this, (context, tileSize) => {
      this.updateTileCulling(
        context.camera,
        context.camera.shaderData,
        tileSize,
        context.renderWidth || undefined,
        context.renderHeight || undefined
      );
    });
  }

  /**
   * 重建逐图块剔除数据并开关宏。
   * @param camera - 参与剔除的相机
   * @param macroTarget - 宏要开在哪份 shaderData 上
   * @param tileSize - 图块边长，单位像素
   * @returns 本帧是否启用图块剔除
   */
  updateTileCulling(camera: Camera, macroTarget: ShaderData, tileSize?: number, width?: number, height?: number): boolean {
    return this._tileCulling.update(camera, macroTarget, tileSize, width, height);
  }

  /**
   * 构建 Forward+ 的步骤列表：前向那套再加上一步图块灯剔除。
   * @remarks
   * 与 {@link ForwardRenderPipeline.createForwardSteps} 对称做成静态工厂，装配器按 preset 直接取。
   * 步骤里要操作哪条管线由 `bind` 回调给出，这样装配器即使不继承本类也能复用同一套步骤表。
   * @param pipeline - 步骤要操作的管线实例，用来按名字取步骤参数
   * @param bind - 每帧把剔除数据绑到目标 shaderData 上的回调
   */
  static createForwardPlusSteps(
    pipeline: BaseRenderPipeline,
    bind: (context: RenderContext, tileSize: number) => void
  ): PipelineStep[] {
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
        bind(context, tileSize);
      }
    });
    return steps;
  }
}

