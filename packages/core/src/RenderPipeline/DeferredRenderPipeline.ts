import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { PipelineStep } from "./PipelineStep";
import { PipelinePassOrder } from "./enums/PipelinePassOrder";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { LightTileCulling } from "./LightTileCulling";
import { ForwardRenderPipeline } from "./ForwardRenderPipeline";
import { DeferredLightingFeatures } from "./DeferredLightingFeatures";
import { DeferredStepsHost } from "./DeferredStepsHost";
import type { CullingResults } from "./CullingResults";
import { PipelineStage } from "./enums/PipelineStage";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";
import { RenderContext } from "./RenderContext";

/**
 * Deferred render pipeline.
 * @remarks
 * 本类现在只是一层薄壳：延迟专属的资源与实现全部在 {@link DeferredLightingFeatures} 里，
 * 这里只持有它、按帧组装步骤表，并把对外的开关（`tileCullingEnabled`、`tileCullingStats`、
 * `isSupported`、`spotShadowsEnabled`）转发过去。这样「延迟」从继承链的一层变成一种可组合能力，
 * 装配器（`ModularRenderPipeline`）可以在不继承本类的前提下用同一套步骤与同一份实现。
 *
 * 帧结构：不透明与 AlphaTest 走 `GBuffer` stage 写进五张附件，深度补齐后由一次全屏光照解开，
 * 天空、半透明、2D/文字/粒子与后处理继续走前向步骤，因此延迟相机看到的 UI 与特效与前向一致。
 *
 * 已知限制保持在 {@link DeferredLightingFeatures}：需要 WebGL2 与半浮点可渲染附件，单相机整视口，
 * 聚光灯阴影仍走前向且当前默认关闭。
 */
export class DeferredRenderPipeline extends ForwardRenderPipeline implements DeferredStepsHost {
  protected _engine: Engine;
  protected _features: DeferredLightingFeatures;

  /**
   * 是否给聚光灯投阴影。
   * @remarks
   * 只处理场景里第一盏 `shadowType` 不为 `None` 的聚光灯，用一张 1024 的深度图。
   * 该功能目前未闭合：开启后主相机画面只剩背景，根因未定位，因此默认关闭，
   * 代码与开关保留，待定位后再打开。关闭后光照 shader 不采样这张图。
   */
  spotShadowsEnabled = false;

  /**
   * Create a deferred render pipeline.
   * @param camera - Camera the pipeline is installed on
   * @param asset - Quality settings, defaults to a new asset
   */
  constructor(camera: Camera, asset?: RenderPipelineAsset) {
    super(camera, asset);
    this._engine = camera.engine;
    this._features = new DeferredLightingFeatures(camera.engine);
  }

  /** 引擎实例 */
  get engine(): Engine {
    return this._engine;
  }

  /** 本帧的收集结果 */
  get cullingResults(): CullingResults {
    return this._cullingResults;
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
   * 延迟能力对象，供外部读取 G-buffer 与剔除资源。
   */
  get features(): DeferredLightingFeatures {
    return this._features;
  }

  /**
   * 是否启用逐图块灯光剔除。
   * @remarks
   * 关闭后光照 pass 与开启前完全一致，用于 A/B 对比与性能基准；设备或灯数不满足条件时
   * 也会自动关闭，不会改变画面。
   */
  get tileCullingEnabled(): boolean {
    return this._features.tileCulling.enabled;
  }

  set tileCullingEnabled(value: boolean) {
    this._features.tileCulling.enabled = value;
  }

  /**
   * 逐图块灯光剔除的统计数据。
   */
  get tileCullingStats(): DeferredLightingFeatures["tileCulling"]["stats"] {
    return this._features.tileCulling.stats;
  }

  /**
   * Whether the current device can actually run this deferred pipeline.
   * @remarks
   * A camera keeps this pipeline installed even when it reports `false`; every frame then falls
   * back to the forward passes, so the visual result is the forward image rather than a black screen.
   */
  get isSupported(): boolean {
    return this._features.isSupported;
  }

  /**
   * Destroy internal resources.
   */
  override destroy(): void {
    this._features.destroy();
    super.destroy();
  }

  /**
   * 延迟帧流程：把默认列表里的不透明队列换成 G-buffer，再插入深度补齐与全屏光照。
   * @remarks
   * 用步骤列表替换整段 `_drawRenderPass`：背景、不透明纹理、半透明、后处理、终态 blit
   * 全部沿用基类的步骤，因此两条管线只有中间三段不同，其余行为天然一致。
   */
  protected override _createSteps(): PipelineStep[] {
    return DeferredRenderPipeline.createDeferredSteps(this, ForwardRenderPipeline.createForwardSteps(this));
  }

  /**
   * 构建延迟帧流程的步骤列表：前向那套去掉不透明队列，再补 G-buffer、深度补齐、全屏光照与前向补画。
   * @remarks
   * 与 {@link ForwardRenderPipeline.createForwardSteps} 对称，做成静态工厂，装配器按 preset 直接取，
   * 不必通过 `super._createSteps()` 拿一份只能靠继承改写的列表。
   * @param pipeline - 步骤要操作的延迟管线实例
   */
  static createDeferredSteps(host: DeferredStepsHost, forwardSteps: PipelineStep[]): PipelineStep[] {
    const steps = forwardSteps.filter((step) => step.name !== "OpaqueQueue");

    steps.push(
      {
        name: "SpotShadowCaster",
        order: PipelinePassOrder.SpotShadowCaster,
        enabled: true,
        run: (context, frame) => {
          const camera = frame.camera;
          const manager = camera.scene!._lightManager._spotLights;
          const spotLights = manager._elements;
          if (!host.spotShadowsEnabled || manager.length === 0) {
            host.features.enableSpotShadowMacro(false, camera);
            // 提前收工时也要分发一次：这一档叫「聚光灯阴影之后」，不是「阴影开启才存在」。
            // 漏掉会让注册在该槽位的 pass 在不开阴影时静默失效。
            host.runCustomPasses(context, PipelinePassOrder.SpotShadowCaster);
            return;
          }
          // 阴影 pass 会把 context 的虚拟相机与 flipProjection 换成灯自己的值，
          // 这里先把主相机的状态存下来，画完原样装回去。
          const mainVirtualCamera = context.virtualCamera;
          const mainFlipProjection = context.flipProjection;
          const cast = host.features.spotShadowCaster.render(context, camera, spotLights);
          host.features.enableSpotShadowMacro(cast, camera);
          if (cast) {
            // flipProjection 必须还原成主相机自己的值，不能用固定的 false：
            // 管线在有内部颜色目标（MSAA / 后处理）时投影是翻转的，传错会让几何被画到画面之外。
            context.applyVirtualCamera(mainVirtualCamera, mainFlipProjection);
            // 阴影 pass 把渲染目标切到了灯的深度图，这里必须把主颜色目标与视口装回去，
            // 否则后续步骤的绘制会继续落在 1024 的阴影图上，主画布就成了空白。
            // 注意：`frame.colorViewport` 是全屏哨兵（0,0,1,1），只能交给 setRenderTarget 换算，
            // 不能直接喂 rhi.viewport，否则会被当成 1×1 像素的视口。
            context.setRenderTarget(frame.colorTarget, frame.colorViewport, frame.mipLevel, frame.cubeFace);
            // 收集阶段用的是灯的口径，按主相机重新填一遍队列，否则 G-buffer 拿到的是灯的淘汰结果。
            host.cullingResults.opaqueQueue.clear();
            host.cullingResults.alphaTestQueue.clear();
            host.cullingResults.transparentQueue.clear();
            host.prepareRender(context);
            // 只填 elements 还不够：真正的绘制列表是 batchedElements（合批产物）。
            // 主渲染流程里这步由管线在 _prepareRender 之后调 sortBatch + uploadBuffer 完成，
            // 这里重填队列后必须自己补上，否则 G-buffer 拿到空列表，整屏只剩背景。
            const batcherManager = context.camera.engine._batcherManager;
            host.cullingResults.sortBatch(batcherManager);
            batcherManager.uploadBuffer();
          }
          host.runCustomPasses(context, PipelinePassOrder.SpotShadowCaster);
        }
      },
      {
        name: "GBuffer",
        order: PipelinePassOrder.Opaque,
        enabled: true,
        run: (context, frame) => {
          const gBufferTarget = host.features.prepareGBuffer(
            frame.camera,
            context.renderWidth || undefined,
            context.renderHeight || undefined
          );
          frame.gBufferTarget = gBufferTarget;
          if (gBufferTarget) {
            frame.gBufferUsed = true;
            host.features.renderGBuffer(context, frame.camera, gBufferTarget, host.cullingResults);
            host.runCustomPasses(context, PipelinePassOrder.Opaque);
          } else {
            // 设备能力不足时整段退回前向，画面仍是可用的前向结果
            host.renderOpaqueQueue(context);
            host.renderAlphaTestQueue(context);
          }
        }
      },
      {
        name: "GBufferDepthOnly",
        order: PipelinePassOrder.GBufferDepthOnly,
        enabled: true,
        run: (context, frame) => {
          // G-buffer 用的是自己的深度附件，颜色目标的深度还是要补齐：半透明、天空、软粒子
          // 全都靠深度测试，否则墙后的粒子会穿透出来。
          if (frame.gBufferTarget) {
            host.features.renderDepthOnly(
              context,
              frame.colorTarget,
              frame.colorViewport,
              host.cullingResults,
              frame.cubeFace,
              frame.mipLevel
            );
          }
          host.runCustomPasses(context, PipelinePassOrder.GBufferDepthOnly);
        }
      },
      {
        name: "DeferredLighting",
        order: PipelinePassOrder.DeferredLighting,
        enabled: true,
        // 图块尺寸跟着步骤走：外部按步骤名改这个值就能换 tile 大小，不新增管线字段
        params: { tileSize: LightTileCulling.TILE_SIZE },
        run: (context, frame) => {
          const gBufferTarget = frame.gBufferTarget;
          if (gBufferTarget) {
            const tileSize =
              (host.getStep("DeferredLighting")!.params!.tileSize as number) ?? LightTileCulling.TILE_SIZE;
            host.features.renderLighting(
              frame.camera,
              frame.colorTarget,
              frame.colorViewport,
              gBufferTarget,
              tileSize
            );
            frame.gBufferTarget = null;
            host.engine._renderTargetPool.freeRenderTarget(gBufferTarget);
          }
          // 退回前向时这一段什么都没画，但「延迟光照之后」这个阶段依然存在，照常分发。
          host.runCustomPasses(context, PipelinePassOrder.DeferredLighting);
        }
      },
      {
        name: "ForwardOnly",
        order: PipelinePassOrder.ForwardOnly,
        enabled: true,
        run: (context, frame) => {
          // 只有延迟路径才需要补这一段：G-buffer 没写这些材质，前向路径本来就画过它们了
          if (frame.gBufferUsed) {
            context.setRenderTarget(frame.colorTarget, frame.colorViewport, frame.mipLevel, frame.cubeFace);
            const cullingResults = host.cullingResults;
            cullingResults.opaqueQueue.render(
              context,
              PipelineStage.Forward,
              RenderQueueMaskType.No,
              DeferredLightingFeatures.keepForwardOnly
            );
            cullingResults.alphaTestQueue.render(
              context,
              PipelineStage.Forward,
              RenderQueueMaskType.No,
              DeferredLightingFeatures.keepForwardOnly
            );
          }
          host.runCustomPasses(context, PipelinePassOrder.ForwardOnly);
        }
      }
    );

    steps.sort((a, b) => a.order - b.order);
    return steps;
  }
}




