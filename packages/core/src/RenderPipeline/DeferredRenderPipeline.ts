import { Color, Vector2, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { Material } from "../material";
import { Shader } from "../shader/Shader";
import { ShaderProperty } from "../shader/ShaderProperty";
import { ShaderData } from "../shader/ShaderData";
import {
  RenderTarget,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../texture";
import { ForwardRenderPipeline } from "./ForwardRenderPipeline";
import { Blitter } from "./Blitter";
import { LightTileCulling } from "./LightTileCulling";
import { PipelineStep } from "./PipelineStep";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelinePassOrder } from "./enums/PipelinePassOrder";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { PipelineStage } from "./enums/PipelineStage";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";
import { GLCapabilityType, Logger } from "../base";
import { SpotShadowCasterPass } from "../shadow/SpotShadowCasterPass";

/**
 * Deferred render pipeline.
 * @remarks
 * Opaque and alpha-test geometry is rendered once into a 5-attachment G-buffer, then resolved by a
 * single full-screen lighting pass. Everything that a G-buffer cannot express keeps using the
 * forward path: sky / background, transparent queue (2D, Spine, particles, text) and post-process,
 * so a deferred camera still shows the same UI and effects as a forward camera.
 *
 * Requirements and limits of this version:
 * - WebGL2 plus a renderable half-float color buffer container: the position attachment is 16F, so
 *   `EXT_color_buffer_float` / `EXT_color_buffer_half_float` must be available and the device has to
 *   expose at least 5 draw buffers. When any check fails the pipeline keeps working but draws every
 *   frame through the forward passes (`isSupported` reports false), instead of showing a black screen.
 * - One camera viewport per camera: the G-buffer is sized from `camera.pixelViewport`, so a camera
 *   that only covers part of the screen would need per-viewport UV remapping.
 * - Direct, point and spot lights, specular IBL and shadow maps are all evaluated in the lighting
 *   pass; only spot-light shadows stay on the forward path.
 */
export class DeferredRenderPipeline extends ForwardRenderPipeline {
  private static readonly _lightingShaderName = "Pipeline/DeferredLighting";
  private static readonly _gBufferFormats: TextureFormat[] = [
    TextureFormat.R8G8B8A8, // albedo.rgb + ambient occlusion
    TextureFormat.R8G8B8A8, // octahedral normal.xy + roughness + metallic
    TextureFormat.R8G8B8A8, // emissive.rgb + coverage
    TextureFormat.R16G16B16A16, // world position
    TextureFormat.R8G8B8A8 // renderer layer mask, packed as 4 bytes
  ];

  private static _gBufferProperties: ShaderProperty[] = [
    ShaderProperty.getByName("material_GBuffer0"),
    ShaderProperty.getByName("material_GBuffer1"),
    ShaderProperty.getByName("material_GBuffer2"),
    ShaderProperty.getByName("material_GBuffer3"),
    ShaderProperty.getByName("material_GBuffer4")
  ];

  private static readonly _clearColor = new Color(0, 0, 0, 0);

  private static readonly _tileMaskProperty = ShaderProperty.getByName("scene_LightTileMask");
  private static readonly _tileParamsProperty = ShaderProperty.getByName("scene_LightTileParams");
  private static readonly _tileOriginProperty = ShaderProperty.getByName("scene_LightTileOrigin");
  private static readonly _spotShadowMapProperty = ShaderProperty.getByName("scene_SpotShadowMap");

  private static readonly _keepDeferred = (material: Material): boolean =>
    !material.forwardOnly && DeferredRenderPipeline._hasStagePass(material, PipelineStage.GBuffer);

  /** 过滤函数：只画 forwardOnly 材质，用于光照之后的前向补画 */
  private static readonly _keepForwardOnly = (material: Material): boolean =>
    material.forwardOnly || !DeferredRenderPipeline._hasStagePass(material, PipelineStage.GBuffer);

  /**
   * 材质是否带某个 stage 的 pass。
   * @remarks
   * 「能不能进 G-buffer」不能只看 `forwardOnly` 开关：只带 Forward / DepthOnly 的
   * 自定义 shader 没有 GBuffer pass，硬塞进 G-buffer 会什么都不写，于是在延迟路径里
   * 整块消失。所以这里按 pass 实际存在与否判定，缺 GBuffer pass 的材质自动当前向处理，
   * 由光照之后的补画接住，仍然受场景灯光照亮、也能正确遮挡。
   */
  private static _hasStagePass(material: Material, stage: PipelineStage): boolean {
    const passes = material.shader?.subShaders?.[0]?.passes;
    if (!passes) {
      return false;
    }
    for (let i = 0, n = passes.length; i < n; i++) {
      if (passes[i].getTagValue("pipelineStage") === stage) {
        return true;
      }
    }
    return false;
  }

  protected _engine: Engine;
  private _lightingMaterial: Material | null = null;
  private _lightingShaderMissing = false;
  private _supportChecked = false;
  private _supported = false;
  protected _tileCulling: LightTileCulling;
  protected _spotShadowCaster: SpotShadowCasterPass;

  /**
   * 是否启用逐图块灯光剔除（Forward+ 第一版）。
   * @remarks
   * 关闭后光照 pass 与开启前完全一致，用于 A/B 对比与性能基准；设备或灯数不满足条件时
   * 也会自动关闭，不会改变画面。
   */
  tileCullingEnabled = true;

  /**
   * 是否给聚光灯投阴影。
   * @remarks
   * 只处理场景里第一盏 `shadowType` 不为 `None` 的聚光灯，用一张 1024 的深度图。
   * 该功能目前未闭合：开启后主相机画面只剩背景，根因未定位，因此默认关闭，
   * 代码与开关保留，待定位后再打开。关闭后光照 shader 不采样这张图。
   */
  spotShadowsEnabled = false;

  constructor(camera: Camera, asset?: RenderPipelineAsset) {
    super(camera, asset);
    this._engine = camera.engine;
    this._tileCulling = new LightTileCulling(camera.engine);
    const supportDepthTexture = camera.engine._hardwareRenderer.canIUse(GLCapabilityType.depthTexture);
    this._spotShadowCaster = new SpotShadowCasterPass(supportDepthTexture);
  }

  /**
   * 逐图块灯光剔除的统计数据，包含图块总数、参与分块的灯数与每图块平均灯数。
   */
  get tileCullingStats(): LightTileCulling["stats"] {
    return this._tileCulling.stats;
  }

  /**
   * Whether the current device can actually run this deferred pipeline.
   * @remarks
   * A camera keeps this pipeline installed even when it reports `false`; every frame then falls
   * back to the forward passes, so the visual result is the forward image rather than a black screen.
   */
  get isSupported(): boolean {
    return this._checkSupport();
  }

  /**
   * Destroy internal resources.
   */
  override destroy(): void {
    if (this._lightingMaterial) {
      this._lightingMaterial._addReferCount(-1);
      this._lightingMaterial = null;
    }
    this._tileCulling.destroy();
    this._spotShadowCaster.destroy();
    super.destroy();
  }

  /**
   * 延迟帧流程：把默认列表里的不透明队列换成 G-buffer，再插入深度补齐与全屏光照。
   * @remarks
   * 用步骤列表替换整段 `_drawRenderPass`：背景、不透明纹理、半透明、后处理、终态 blit
   * 全部沿用基类的步骤，因此两条管线只有中间三段不同，其余行为天然一致。
   */
  protected override _createSteps(): PipelineStep[] {
    return DeferredRenderPipeline.createDeferredSteps(this);
  }

  /**
   * 构建延迟帧流程的步骤列表：前向那套去掉不透明队列，再补 G-buffer、深度补齐、全屏光照与前向补画。
   * @remarks
   * 与 {@link ForwardRenderPipeline.createForwardSteps} 对称，做成静态工厂，装配器按 preset 直接取，
   * 不必通过 `super._createSteps()` 拿一份只能靠继承改写的列表。
   * @param pipeline - 步骤要操作的延迟管线实例
   */
  protected static createDeferredSteps(pipeline: DeferredRenderPipeline): PipelineStep[] {
    const steps = ForwardRenderPipeline.createForwardSteps(pipeline).filter((step) => step.name !== "OpaqueQueue");

    steps.push(
      {
        name: "SpotShadowCaster",
        order: PipelinePassOrder.SpotShadowCaster,
        enabled: true,
        run: (context, frame) => {
          const camera = frame.camera;
          const manager = camera.scene!._lightManager._spotLights;
          const spotLights = manager._elements;
          if (!pipeline.spotShadowsEnabled || manager.length === 0) {
            pipeline._enableSpotShadowMacro(false, camera);
            return;
          }
          // 阴影 pass 会把 context 的虚拟相机与 flipProjection 换成灯自己的值，
          // 这里先把主相机的状态存下来，画完原样装回去。
          const mainVirtualCamera = context.virtualCamera;
          const mainFlipProjection = context.flipProjection;
          const cast = pipeline._spotShadowCaster.render(context, camera, spotLights);
          pipeline._enableSpotShadowMacro(cast, camera);
          if (cast) {
            // flipProjection 必须还原成主相机自己的值，不能用固定的 false：
            // 管线在有内部颜色目标（MSAA / 后处理）时投影是翻转的，传错会让几何被画到画面之外。
            context.applyVirtualCamera(mainVirtualCamera, mainFlipProjection);
            // 阴影 pass 把渲染目标切到了灯的深度图，这里必须把主颜色目标与视口装回去，
            // 否则后续步骤的绘制会继续落在 1024 的阴影图上，主画布就成了空白。
            context.setRenderTarget(frame.colorTarget, frame.colorViewport, frame.mipLevel, frame.cubeFace);
            const rhi = pipeline._engine._hardwareRenderer;
            rhi.viewport(0, 0, frame.colorViewport.z, frame.colorViewport.w);
            // 收集阶段用的是灯的口径，按主相机重新填一遍队列，否则 G-buffer 拿到的是灯的淘汰结果。
            pipeline._cullingResults.opaqueQueue.clear();
            pipeline._cullingResults.alphaTestQueue.clear();
            pipeline._cullingResults.transparentQueue.clear();
            pipeline._prepareRender(context);
          }
        }
      },
      {
        name: "GBuffer",
        order: PipelinePassOrder.Opaque,
        enabled: true,
        run: (context, frame) => {
          const gBufferTarget = pipeline._prepareGBuffer(frame.camera);
          frame.gBufferTarget = gBufferTarget;
          if (gBufferTarget) {
            frame.gBufferUsed = true;
            pipeline._renderGBuffer(context, frame.camera, gBufferTarget);
            pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.Opaque);
          } else {
            // 设备能力不足时整段退回前向，画面仍是可用的前向结果
            pipeline._renderOpaqueQueue(context);
            pipeline._renderAlphaTestQueue(context);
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
            pipeline._renderDepthOnly(
              context,
              frame.colorTarget,
              frame.colorViewport,
              frame.cubeFace,
              frame.mipLevel
            );
          }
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
          if (!gBufferTarget) {
            return;
          }
          const tileSize =
            (pipeline.getStep("DeferredLighting")!.params!.tileSize as number) ?? LightTileCulling.TILE_SIZE;
          pipeline._renderDeferredLighting(
            frame.camera,
            frame.colorTarget,
            frame.colorViewport,
            gBufferTarget,
            tileSize
          );
          frame.gBufferTarget = null;
          pipeline._engine._renderTargetPool.freeRenderTarget(gBufferTarget);
        }
      },
      {
        name: "ForwardOnly",
        order: PipelinePassOrder.ForwardOnly,
        enabled: true,
        run: (context, frame) => {
          // 只有延迟路径才需要补这一段：G-buffer 没写这些材质，前向路径本来就画过它们了
          if (!frame.gBufferUsed) {
            return;
          }
          context.setRenderTarget(frame.colorTarget, frame.colorViewport, frame.mipLevel, frame.cubeFace);
          const cullingResults = pipeline._cullingResults;
          cullingResults.opaqueQueue.render(
            context,
            PipelineStage.Forward,
            RenderQueueMaskType.No,
            DeferredRenderPipeline._keepForwardOnly
          );
          cullingResults.alphaTestQueue.render(
            context,
            PipelineStage.Forward,
            RenderQueueMaskType.No,
            DeferredRenderPipeline._keepForwardOnly
          );
        }
      }
    );

    steps.sort((a, b) => a.order - b.order);
    return steps;
  }

  /**
   * 分配一帧用的 G-buffer，设备能力不足或缺少光照 shader 时返回 null 让调用方退回前向。
   */
  protected _prepareGBuffer(camera: Camera): RenderTarget | null {
    if (!this._checkSupport()) {
      return null;
    }

    const engine = this._engine;
    const target = engine._renderTargetPool.allocateMRT(
      camera.pixelViewport.width,
      camera.pixelViewport.height,
      DeferredRenderPipeline._gBufferFormats,
      TextureFormat.Depth24Stencil8,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );

    return target;
  }

  /**
   * 绘制 G-buffer：清空所有附件后，让不透明与 AlphaTest 队列走 `GBuffer` stage
   * （材质里由 `UsePass "Pipeline/GBuffer/Default/GBuffer"` 提供对应 pass）。
   */
  protected _renderGBuffer(context: RenderContext, camera: Camera, gBufferTarget: RenderTarget): void {
    context.setRenderTarget(gBufferTarget, PipelineUtils.defaultViewport, 0);
    camera.engine._hardwareRenderer.clearRenderTarget(
      camera.engine,
      CameraClearFlags.All,
      DeferredRenderPipeline._clearColor
    );

    const cullingResults = this._cullingResults;
    cullingResults.opaqueQueue.render(
      context,
      PipelineStage.GBuffer,
      RenderQueueMaskType.No,
      DeferredRenderPipeline._keepDeferred
    );
    cullingResults.alphaTestQueue.render(
      context,
      PipelineStage.GBuffer,
      RenderQueueMaskType.No,
      DeferredRenderPipeline._keepDeferred
    );
  }

  /**
   * 把不透明几何的深度补进颜色目标：只跑 `DepthOnly` pass（ColorWriteMask 为 None），
   * 让天空、半透明与软粒子在延迟管线里也能正确做深度测试。
   */
  protected _renderDepthOnly(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): void {
    context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    const cullingResults = this._cullingResults;
    cullingResults.opaqueQueue.render(
      context,
      PipelineStage.DepthOnly,
      RenderQueueMaskType.No,
      DeferredRenderPipeline._keepDeferred
    );
    cullingResults.alphaTestQueue.render(
      context,
      PipelineStage.DepthOnly,
      RenderQueueMaskType.No,
      DeferredRenderPipeline._keepDeferred
    );
  }

  /**
   * 全屏光照：把 G-buffer 的四个附件绑到光照材质，然后 blit 进颜色目标。
   */
  /**
   * 重建逐图块灯位掩码，把三个 `scene_LightTile*` uniform 绑到场景数据，并在
   * `macroTarget` 上开关 `SCENE_LIGHT_TILE_CULLING`。
   * @remarks
   * 延迟路径把宏开在唯一的光照材质上；前向路径没有单一材质可挂，传 `camera.shaderData`，
   * 由 `Camera._globalShaderMacro` 带进每个 Renderer 的编译宏。
   * @returns 本帧是否启用图块剔除
   */
  protected _updateTileCulling(camera: Camera, macroTarget: ShaderData, tileSize: number): boolean {
    const lightManager = camera.scene!._lightManager;
    if (
      !(
        this.tileCullingEnabled &&
        this._tileCulling.update(camera, lightManager._pointLights, lightManager._spotLights, tileSize)
      )
    ) {
      // 没有点光/聚光：关掉宏回到全灯循环，画面与不剔除时一致。
      macroTarget.disableMacro("SCENE_LIGHT_TILE_CULLING");
      return false;
    }

    const culling = this._tileCulling;
    // 掩码的三个 uniform 走 scene 组：变量名是 scene_ 前缀，上传时与 SCENE_LIGHT_* 等场景数据同一块。
    const sceneShaderData = camera.scene!.shaderData;
    sceneShaderData.setTexture(DeferredRenderPipeline._tileMaskProperty, <Texture2D>culling.texture);
    sceneShaderData.setVector4(DeferredRenderPipeline._tileParamsProperty, culling.tileParams);
    sceneShaderData.setVector2(DeferredRenderPipeline._tileOriginProperty, culling.tileOrigin);
    macroTarget.enableMacro("SCENE_LIGHT_TILE_CULLING");
    return true;
  }

  protected _renderDeferredLighting(
    camera: Camera,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    gBufferTarget: RenderTarget,
    tileSize: number = LightTileCulling.TILE_SIZE
  ): void {
    const material = this._getLightingMaterial();
    if (!material) {
      return;
    }

    const shaderData = material.shaderData;
    const properties = DeferredRenderPipeline._gBufferProperties;
    for (let i = 0; i < properties.length; i++) {
      shaderData.setTexture(properties[i], <Texture2D>gBufferTarget.getColorTexture(i));
    }

    // 逐图块灯位掩码：只在有点光/聚光且灯数不超过掩码容量时启用，
    // 否则关掉宏走原来的全灯循环，保证画面与不剔除时完全一致。
    this._updateTileCulling(camera, shaderData, tileSize);

    Blitter.blitTexture(
      camera.engine,
      <Texture2D>gBufferTarget.getColorTexture(0),
      colorTarget,
      0,
      colorViewport,
      material
    );
  }

  /**
   * 开关光照 shader 里的聚光灯阴影采样。
   * @remarks
   * 宏挂在光照材质上，与聚光灯阴影图是否真的生成本帧一致，避免采样到上一帧的图。
   */
  protected _enableSpotShadowMacro(enabled: boolean, camera: Camera): void {
    const material = this._getLightingMaterial();
    if (!material) {
      return;
    }
    if (enabled) {
      material.shaderData.enableMacro("SCENE_SPOT_SHADOW");
    } else {
      material.shaderData.disableMacro("SCENE_SPOT_SHADOW");
      // 关掉后不再采样，把深度图从场景数据上摘掉，避免绑着已释放的纹理。
      camera.scene!.shaderData.setTexture(DeferredRenderPipeline._spotShadowMapProperty, null);
    }
  }

  /**
   * 设备能力与 shader 可用性检查，结果缓存一次，失败原因只警告一次。
   */
  private _checkSupport(): boolean {
    if (this._supportChecked) {
      return this._supported;
    }
    this._supportChecked = true;

    const rhi = this._engine._hardwareRenderer;
    const attachmentCount = DeferredRenderPipeline._gBufferFormats.length;
    let reason = "";

    if (!rhi.isWebGL2) {
      reason = "WebGL2 is required for an MRT G-buffer";
    } else if (!rhi.canIUse(GLCapabilityType.colorBufferFloat) && !rhi.canIUse(GLCapabilityType.colorBufferHalfFloat)) {
      // 世界坐标附件是 R16G16B16A16，WebGL2 下是 16F 纹理，必须能当颜色附件才可渲染。
      reason = "the half-float world position attachment needs EXT_color_buffer_float or EXT_color_buffer_half_float";
    } else {
      const gl = rhi.gl;
      const maxDrawBuffers: number = gl.getParameter(gl.MAX_DRAW_BUFFERS);
      if (maxDrawBuffers < attachmentCount) {
        reason = `the device exposes ${maxDrawBuffers} draw buffers, ${attachmentCount} are needed`;
      } else if (!this._getLightingMaterial()) {
        // _getLightingMaterial 自己已经打过警告，这里不再重复。
        this._supported = false;
        return false;
      }
    }

    if (reason) {
      Logger.warn(`DeferredRenderPipeline: falling back to the forward path, ${reason}.`);
    }
    this._supported = !reason;
    return this._supported;
  }

  private _getLightingMaterial(): Material | null {
    if (this._lightingMaterial || this._lightingShaderMissing) {
      return this._lightingMaterial;
    }

    const shader = Shader.find(DeferredRenderPipeline._lightingShaderName);
    if (!shader) {
      this._lightingShaderMissing = true;
      Logger.warn(`DeferredRenderPipeline: shader "${DeferredRenderPipeline._lightingShaderName}" is not registered.`);
      return null;
    }

    const material = new Material(this._engine, shader);
    material._addReferCount(1);
    this._lightingMaterial = material;
    return material;
  }
}

