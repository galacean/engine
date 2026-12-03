import { Color, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { Material } from "../material";
import { Shader } from "../shader/Shader";
import { ShaderData } from "../shader/ShaderData";
import { ShaderProperty } from "../shader/ShaderProperty";
import { RenderTarget, Texture2D, TextureCubeFace, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { SpotShadowCasterPass } from "../shadow/SpotShadowCasterPass";
import { GLCapabilityType, Logger } from "../base";
import { Blitter } from "./Blitter";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelineStage } from "./enums/PipelineStage";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";
import { TileCullingState } from "./TileCullingState";
import { LightTileCulling } from "./LightTileCulling";
import type { CullingResults } from "./CullingResults";

/**
 * 延迟光照的专属资源与实现。
 * @remarks
 * 延迟路径需要的东西都收在这里：五张附件的 G-buffer、全屏光照材质、设备能力检查、
 * 逐图块剔除状态、聚光灯阴影 pass。管线对象只持有它并按帧调用，不再把这段逻辑写在继承链上，
 * 于是「延迟」成为一种可以被任意管线组合的能力，而不是某条继承链的中间层。
 *
 * 依赖的队列与渲染状态由调用方传入（`CullingResults`、`RenderContext`），因此本类不依赖
 * 具体管线类，装配器（`ModularRenderPipeline`）与 `DeferredRenderPipeline` 共用同一份实现。
 */
export class DeferredLightingFeatures {
  private static readonly _lightingShaderName = "Pipeline/DeferredLighting";

  /** G-buffer 五个附件的格式：albedo+AO / 法线粗糙金属 / 自发光+覆盖率 / 世界坐标 / 渲染层掩码 */
  static readonly gBufferFormats: TextureFormat[] = [
    TextureFormat.R8G8B8A8,
    TextureFormat.R8G8B8A8,
    TextureFormat.R8G8B8A8,
    TextureFormat.R16G16B16A16,
    TextureFormat.R8G8B8A8
  ];

  private static _gBufferProperties: ShaderProperty[] = [
    ShaderProperty.getByName("material_GBuffer0"),
    ShaderProperty.getByName("material_GBuffer1"),
    ShaderProperty.getByName("material_GBuffer2"),
    ShaderProperty.getByName("material_GBuffer3"),
    ShaderProperty.getByName("material_GBuffer4")
  ];

  private static readonly _clearColor = new Color(0, 0, 0, 0);
  private static readonly _spotShadowMapProperty = ShaderProperty.getByName("scene_SpotShadowMap");

  /** 过滤函数：可进 G-buffer 的材质 */
  static readonly keepDeferred = (material: Material): boolean =>
    !material.forwardOnly && DeferredLightingFeatures.hasStagePass(material, PipelineStage.GBuffer);

  /** 过滤函数：只画 forwardOnly 材质，用于光照之后的前向补画 */
  static readonly keepForwardOnly = (material: Material): boolean =>
    material.forwardOnly || !DeferredLightingFeatures.hasStagePass(material, PipelineStage.GBuffer);

  /**
   * 材质是否带某个 stage 的 pass。
   * @remarks
   * 「能不能进 G-buffer」不能只看 `forwardOnly` 开关：只带 Forward / DepthOnly 的
   * 自定义 shader 没有 GBuffer pass，硬塞进 G-buffer 会什么都不写，于是在延迟路径里
   * 整块消失。所以这里按 pass 实际存在与否判定，缺 GBuffer pass 的材质自动当前向处理，
   * 由光照之后的补画接住，仍然受场景灯光照亮、也能正确遮挡。
   */
  static hasStagePass(material: Material, stage: PipelineStage): boolean {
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

  /** 逐图块（Forward+）灯光剔除状态 */
  readonly tileCulling: TileCullingState;

  /** 聚光灯阴影 pass */
  readonly spotShadowCaster: SpotShadowCasterPass;

  private readonly _engine: Engine;
  private _lightingMaterial: Material | null = null;
  private _lightingShaderMissing = false;
  private _supportChecked = false;
  private _supported = false;

  constructor(engine: Engine) {
    this._engine = engine;
    this.tileCulling = new TileCullingState(engine);
    const supportDepthTexture = engine._hardwareRenderer.canIUse(GLCapabilityType.depthTexture);
    this.spotShadowCaster = new SpotShadowCasterPass(supportDepthTexture);
  }

  /**
   * Whether the current device can actually run this deferred lighting.
   * @remarks
   * 检查结果缓存一次；能力不足时调用方应退回前向列表，而不是画黑屏。
   */
  get isSupported(): boolean {
    return this._checkSupport();
  }

  /**
   * 分配一帧用的 G-buffer，设备能力不足或缺少光照 shader 时返回 null 让调用方退回前向。
   * @param camera - 目标相机
   * @param width - G-buffer 宽度，缺省取相机视口宽；`renderScale` 不为 1 时必须传实际渲染宽度
   * @param height - G-buffer 高度，缺省取相机视口高
   */
  prepareGBuffer(camera: Camera, width?: number, height?: number): RenderTarget | null {
    if (!this._checkSupport()) {
      return null;
    }

    return this._engine._renderTargetPool.allocateMRT(
      width ?? camera.pixelViewport.width,
      height ?? camera.pixelViewport.height,
      DeferredLightingFeatures.gBufferFormats,
      TextureFormat.Depth24Stencil8,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );
  }

  /**
   * 绘制 G-buffer：清空所有附件后，让不透明与 AlphaTest 队列走 `GBuffer` stage
   * （材质里由 `UsePass "Pipeline/GBuffer/Default/GBuffer"` 提供对应 pass）。
   */
  renderGBuffer(context: RenderContext, camera: Camera, gBufferTarget: RenderTarget, cullingResults: CullingResults): void {
    context.setRenderTarget(gBufferTarget, PipelineUtils.defaultViewport, 0);
    camera.engine._hardwareRenderer.clearRenderTarget(this._engine, CameraClearFlags.All, DeferredLightingFeatures._clearColor);

    const opaqueQueue = cullingResults.opaqueQueue;
    const alphaTestQueue = cullingResults.alphaTestQueue;
    opaqueQueue.render(context, PipelineStage.GBuffer, RenderQueueMaskType.No, DeferredLightingFeatures.keepDeferred);
    alphaTestQueue.render(context, PipelineStage.GBuffer, RenderQueueMaskType.No, DeferredLightingFeatures.keepDeferred);
  }

  /**
   * 把不透明几何的深度补进颜色目标：只跑 `DepthOnly` pass（ColorWriteMask 为 None），
   * 让天空、半透明与软粒子在延迟管线里也能正确做深度测试。
   */
  renderDepthOnly(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    cullingResults: CullingResults,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): void {
    context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    const opaqueQueue = cullingResults.opaqueQueue;
    const alphaTestQueue = cullingResults.alphaTestQueue;
    opaqueQueue.render(context, PipelineStage.DepthOnly, RenderQueueMaskType.No, DeferredLightingFeatures.keepDeferred);
    alphaTestQueue.render(context, PipelineStage.DepthOnly, RenderQueueMaskType.No, DeferredLightingFeatures.keepDeferred);
  }

  /**
   * 全屏光照：把 G-buffer 的附件绑到光照材质，然后 blit 进颜色目标。
   */
  renderLighting(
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
    const properties = DeferredLightingFeatures._gBufferProperties;
    for (let i = 0; i < properties.length; i++) {
      shaderData.setTexture(properties[i], <Texture2D>gBufferTarget.getColorTexture(i));
    }

    // 逐图块灯位掩码：只在有点光/聚光且灯数不超过掩码容量时启用，
    // 否则关掉宏走原来的全灯循环，保证画面与不剔除时完全一致。
    // 网格尺寸必须跟 G-buffer 一致：shader 用 gl_FragCoord 算图块序号，
    // 用相机视口算会在 renderScale 不为 1 时错位。
    this.tileCulling.update(camera, shaderData, tileSize, gBufferTarget.width, gBufferTarget.height);

    Blitter.blitTexture(this._engine, <Texture2D>gBufferTarget.getColorTexture(0), colorTarget, 0, colorViewport, material);
  }

  /**
   * 重建逐图块灯位掩码，把三个 `scene_LightTile*` uniform 绑到场景数据，并在 `macroTarget` 上开关宏。
   * @remarks
   * 延迟路径把宏开在唯一的光照材质上；前向路径没有单一材质可挂，传 `camera.shaderData`，
   * 由 `Camera._globalShaderMacro` 带进每个 Renderer 的编译宏。
   */
  updateTileCulling(camera: Camera, macroTarget: ShaderData, tileSize: number, width?: number, height?: number): boolean {
    return this.tileCulling.update(camera, macroTarget, tileSize, width, height);
  }

  /**
   * 开关光照 shader 里的聚光灯阴影采样。
   * @remarks
   * 宏挂在光照材质上，与聚光灯阴影图是否真的生成本帧一致，避免采样到上一帧的图。
   */
  enableSpotShadowMacro(enabled: boolean, camera: Camera): void {
    const material = this._getLightingMaterial();
    if (!material) {
      return;
    }
    if (enabled) {
      material.shaderData.enableMacro("SCENE_SPOT_SHADOW");
    } else {
      material.shaderData.disableMacro("SCENE_SPOT_SHADOW");
      // 关掉后不再采样，把深度图从场景数据上摘掉，避免绑着已释放的纹理。
      camera.scene!.shaderData.setTexture(DeferredLightingFeatures._spotShadowMapProperty, null);
    }
  }

  destroy(): void {
    if (this._lightingMaterial) {
      this._lightingMaterial._addReferCount(-1);
      this._lightingMaterial = null;
    }
    this.tileCulling.destroy();
    this.spotShadowCaster.destroy();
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
    const attachmentCount = DeferredLightingFeatures.gBufferFormats.length;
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
      Logger.warn(`DeferredLightingFeatures: falling back to the forward path, ${reason}.`);
    }
    this._supported = !reason;
    return this._supported;
  }

  private _getLightingMaterial(): Material | null {
    if (this._lightingMaterial || this._lightingShaderMissing) {
      return this._lightingMaterial;
    }

    const shader = Shader.find(DeferredLightingFeatures._lightingShaderName);
    if (!shader) {
      this._lightingShaderMissing = true;
      Logger.warn(`DeferredLightingFeatures: shader "${DeferredLightingFeatures._lightingShaderName}" is not registered.`);
      return null;
    }

    const material = new Material(this._engine, shader);
    material._addReferCount(1);
    this._lightingMaterial = material;
    return material;
  }
}
