import { Vector2, Vector4 } from "@galacean/engine-math";
import { Background } from "../Background";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { RenderBufferLoadAction, RenderBufferStoreAction } from "../renderingHardwareInterface";
import { BackgroundMode } from "../enums/BackgroundMode";
import { BackgroundTextureFillMode } from "../enums/BackgroundTextureFillMode";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { DepthTextureMode } from "../enums/DepthTextureMode";
import { ReplacementFailureStrategy } from "../enums/ReplacementFailureStrategy";
import { ScalableAmbientObscurancePass } from "../lighting/ambientOcclusion/ScalableAmbientObscurancePass";
import { FinalPass } from "../postProcess";
import { LightTileCulling } from "./LightTileCulling";
import { Shader } from "../shader/Shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { SubShader } from "../shader/SubShader";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { CascadedShadowCasterPass } from "../shadow/CascadedShadowCasterPass";
import { ShadowType } from "../shadow/enum/ShadowType";
import { overlayUIRenderer } from "./OverlayUIRenderer";
import {
  RenderTarget,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../texture";
import { Blitter } from "./Blitter";
import { CullingResults } from "./CullingResults";
import { DepthOnlyPass } from "./DepthOnlyPass";
import { OpaqueTexturePass } from "./OpaqueTexturePass";
import { PipelinePass } from "./PipelinePass";
import { PipelineStep } from "./PipelineStep";
import { RenderFrameContext } from "./RenderFrameContext";
import { RenderPipelineAsset } from "./RenderPipelineAsset";
import { PipelineUtils } from "./PipelineUtils";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { RenderElement } from "./RenderElement";
import { RenderQueue } from "./RenderQueue";
import { PipelineStage } from "./enums/PipelineStage";
import { PipelinePassOrder } from "./enums/PipelinePassOrder";
/**
 * 渲染管线抽象基类。
 */
export abstract class BaseRenderPipeline {
  /** @internal */
  _cullingResults: CullingResults;

  protected _camera: Camera;
  private _asset: RenderPipelineAsset;
  private _lastCanvasSize = new Vector2();

  /** 帧内颜色目标，后处理 / HDR / sRGB 转换时由基类持有；子类管线可直接复用或自行覆写。 */
  protected _internalColorTarget: RenderTarget | null = null;
  private _cascadedShadowCasterPass: CascadedShadowCasterPass;
  private _depthOnlyPass: DepthOnlyPass;
  private _saoPass: ScalableAmbientObscurancePass;
  private _opaqueTexturePass: OpaqueTexturePass;
  private _finalPass: FinalPass;
  private _copyBackgroundTexture: Texture2D | null;
  private _canUseBlitFrameBuffer = false;
  private _shouldCopyBackgroundColor = false;
  /** 外部注册的自定义 pass，按槽位在默认流程的对应阶段执行 */
  private _customPasses: PipelinePass[] = [];
  /** 本帧的步骤列表：内置步骤 + 继承者插入的步骤，按 order 排序执行 */
  protected _steps: PipelineStep[] = [];

  private _renderScale = 1;
  /** 本帧实际渲染分辨率（像素），`renderScale` 不为 1 时小于相机视口 */
  private _renderWidth = 0;
  private _renderHeight = 0;
  private _sort2DByY = false;
  private _castShadows = true;
  private _ambientOcclusionEnabled = true;
  /** 相机还没挂到场景上时挂起的 asset，等首次渲染时再写入场景与相机 */
  private _pendingAsset: RenderPipelineAsset | null = null;

  /**
   * 本管线是否渲染阴影贴图。
   * @remarks
   * 与 `scene.castShadows` 是「与」关系：场景级开关控制整个场景，管线级开关用来给纯 2D
   * preset 这类不需要阴影的流程省掉一次 shadow map 生成。默认开启。
   */
  get castShadows(): boolean {
    return this._castShadows;
  }

  set castShadows(value: boolean) {
    this._castShadows = value;
  }

  /**
   * 本管线是否允许环境光遮蔽（AO 会强制打开深度预通道）。默认开启。
   */
  get ambientOcclusionEnabled(): boolean {
    return this._ambientOcclusionEnabled;
  }

  set ambientOcclusionEnabled(value: boolean) {
    this._ambientOcclusionEnabled = value;
  }

  /**
   * 半透明队列是否在 2D 图层内按世界 Y 排序（2.5D 模式）。
   * @remarks
   * 开启后，同一 `(sortLayer, orderInLayer)` 下的元素按 `RenderElement.sortY` 从大到小绘制，
   * 也就是「站得越低越靠前」，斜 45° 视角的 2D 角色能正确互相遮挡。默认关闭，
   * 由 {@link PipelinePreset.TwoPointFiveD} 的资产打开。
   */
  get sort2DByY(): boolean {
    return this._sort2DByY;
  }

  set sort2DByY(value: boolean) {
    this._sort2DByY = value;
  }

  /**
   * 内部渲染分辨率相对相机视口的缩放系数，取值 0.1~2，默认 1。
   * @remarks
   * 小于 1 用于降分辨率换帧率（内部颜色目标、G-buffer、图块剔除都按缩放后的尺寸走，
   * 最后由 FinalBlit 放大回视口）；大于 1 用于超采样。设成 1 以外的值会强制要求内部颜色目标，
   * 因为直接往后台缓冲画没法放大回去。
   */
  get renderScale(): number {
    return this._renderScale;
  }

  set renderScale(value: number) {
    this._renderScale = Math.min(2, Math.max(0.1, value));
  }

  /** 本帧实际渲染宽度（像素），`renderScale` 为 1 时等于相机视口宽度；步骤里分配 RT 应取它。 */
  get renderWidth(): number {
    return this._renderWidth || this._camera.pixelViewport.width;
  }

  /** 本帧实际渲染高度（像素），`renderScale` 为 1 时等于相机视口高度。 */
  get renderHeight(): number {
    return this._renderHeight || this._camera.pixelViewport.height;
  }

  /**
   * Create a basic render pipeline.
   * @param camera - Camera
   * @param asset - Quality settings applied when the pipeline is installed, defaults to a new asset
   */
  constructor(camera: Camera, asset?: RenderPipelineAsset) {
    this._camera = camera;
    this._asset = asset ?? new RenderPipelineAsset();
    // 只有调用方显式传入 asset 才写入场景与相机：默认 asset 只是配置容器，
    // 在构造时无条件 apply 会把 Camera 自己的 enableHDR / msaaSamples 覆盖掉。
    // 克隆等流程里相机尚未挂到场景上（camera.scene 为 undefined），此时先挂起，
    // 等第一次真正渲染时再应用。
    if (asset) {
      const scene = camera.scene;
      if (scene) {
        asset.applyTo(scene, camera);
      } else {
        this._pendingAsset = asset;
      }
    }
    const { engine } = camera;
    const shaders = Engine._builtinShaders;
    this._cullingResults = new CullingResults();
    this._cascadedShadowCasterPass = new CascadedShadowCasterPass(camera);
    this._depthOnlyPass = new DepthOnlyPass(engine);
    this._saoPass = new ScalableAmbientObscurancePass(engine, shaders.scalableAmbientOcclusion);
    this._opaqueTexturePass = new OpaqueTexturePass(engine);
    this._finalPass = new FinalPass(engine, shaders.finalSRGB, shaders.finalAntiAliasing);

    // 给内置 pass 标注默认槽位，便于和自定义 pass 按同一套顺序表管理
    this._cascadedShadowCasterPass.renderOrder = PipelinePassOrder.ShadowCaster;
    this._depthOnlyPass.renderOrder = PipelinePassOrder.DepthPrepass;
    this._saoPass.renderOrder = PipelinePassOrder.AfterDepthPrepass;
    this._opaqueTexturePass.renderOrder = PipelinePassOrder.AfterOpaque;
    this._finalPass.renderOrder = PipelinePassOrder.FinalBlit;

    this._steps = this._createSteps();
  }

  /**
   * Destroy internal resources.
   */
  destroy(): void {
    this._cullingResults.destroy();

    const pool = this._camera.engine._renderTargetPool;

    if (this._internalColorTarget) {
      pool.freeRenderTarget(this._internalColorTarget);
      this._internalColorTarget = null;
    }

    if (this._copyBackgroundTexture) {
      pool.freeTexture(this._copyBackgroundTexture);
      this._copyBackgroundTexture = null;
    }

    for (const pass of this._customPasses) {
      pass.release?.();
    }
    this._customPasses.length = 0;

    // 内置 pass 也要一并销毁：它们各自持有材质、临时 RT 与场景级 shaderData 绑定，
    // 相机销毁后不清理会让阴影图、AO 纹理继续留在场景的 shaderData 里，
    // 对应材质也不会释放，下一次 gc 收不回来。
    if (this._camera) {
      this._finalPass.destroy();
      this._saoPass.destroy(this._camera);
      this._cascadedShadowCasterPass.release();
      this._depthOnlyPass.release();
      this._opaqueTexturePass.release();
    }

    this._camera = null!;
  }

  /**
   * Quality settings of this pipeline.
   * @remarks
   * Assigning a new asset applies it to the scene and the camera immediately and takes effect on
   * the next frame, so a preset can be swapped at runtime without recreating the pipeline.
   */
  get asset(): RenderPipelineAsset {
    return this._asset;
  }

  set asset(value: RenderPipelineAsset) {
    if (this._asset === value) {
      return;
    }
    this._asset = value;
    const scene = this._camera?.scene;
    if (scene) {
      value.applyTo(scene, this._camera);
      this._pendingAsset = null;
    } else {
      this._pendingAsset = value;
    }
  }

  /**
   * 本帧流程的步骤列表（按 order 排序）。
   * @remarks
   * 返回的是内部数组本身，便于调试时检查顺序与启停状态；要增删请走
   * {@link insertStep} / {@link removeStep}，直接改写数组不会重新排序。
   */
  get steps(): readonly PipelineStep[] {
    return this._steps;
  }

  /**
   * 把一个步骤插进帧流程，按 `order` 落到对应槽位。
   * @param step - 步骤对象；`order` 决定执行位置，同名步骤不会被自动替换
   */
  insertStep(step: PipelineStep): void {
    this._steps.push(step);
    this._sortSteps();
  }

  /**
   * 按名字取一个步骤。
   * @param name - 步骤名
   */
  getStep(name: string): PipelineStep | undefined {
    return this._steps.find((step) => step.name === name);
  }

  /**
   * 从帧流程里移除一个步骤。
   * @param step - 步骤对象或步骤名
   * @returns 移除成功返回 true；不存在返回 false
   */
  removeStep(step: PipelineStep | string): boolean {
    const name = typeof step === "string" ? step : step.name;
    const index = this._steps.findIndex((item) => item.name === name);
    if (index < 0) {
      return false;
    }
    this._steps.splice(index, 1);
    return true;
  }

  /**
   * 注册一个自定义管线 pass，对标 URP 的 RendererFeature。
   * @remarks
   * 自定义 pass 不会替换默认流程，而是在 {@link PipelinePassOrder} 指定的槽位插入执行；
   * 需要整条替换流程时改用 `camera.renderPipeline` 挂自定义管线。
   * 同一个 pass 实例重复注册只会更新它的槽位，不会在列表里留两份。
   * @param pass - 自定义 pass 实例
   * @param order - 插入槽位，见 {@link PipelinePassOrder}
   */
  registerPass(pass: PipelinePass, order: PipelinePassOrder | number): void {
    pass.renderOrder = order;
    if (!this._customPasses.includes(pass)) {
      this._customPasses.push(pass);
    }
  }

  /**
   * 注销之前注册的自定义 pass，立即从调度列表移除并归还它申请的帧资源。
   * @param pass - 要移除的 pass 实例
   * @returns 找到并移除返回 true；未注册过返回 false
   */
  unregisterPass(pass: PipelinePass): boolean {
    const index = this._customPasses.indexOf(pass);
    if (index < 0) {
      return false;
    }
    this._customPasses.splice(index, 1);
    pass.release?.();
    return true;
  }

  /**
   * 跑指定槽位上注册的全部自定义 pass：先 onConfig 再 onRender。
   * @param context - 渲染上下文
   * @param cullingResults - 本帧剔除结果
   * @param order - 目标槽位
   */
  protected _runCustomPasses(context: RenderContext, cullingResults: CullingResults, order: number): void {
    for (let i = 0, n = this._customPasses.length; i < n; ++i) {
      const pass = this._customPasses[i];
      if (pass.renderOrder !== order) {
        continue;
      }
      pass.onConfig?.(this._camera);
      pass.onRender(context, cullingResults);
    }
  }

  /**
   * Perform scene rendering.
   * @param context - Render context
   * @param cubeFace - Render surface of cube texture
   * @param mipLevel - Set mip level the data want to write
   * @param ignoreClear - Ignore clear flag
   */
  render(context: RenderContext, cubeFace?: TextureCubeFace, mipLevel?: number, ignoreClear?: CameraClearFlags) {
    this._cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.All);

    const camera = this._camera;
    const { engine, renderTarget } = camera;
    const scene = camera.scene!;
    // 挂起的 asset 在这里落地：此时相机一定已经属于某个场景
    if (this._pendingAsset) {
      this._pendingAsset.applyTo(scene, camera);
      this._pendingAsset = null;
    }
    const independentCanvasEnabled = camera._isIndependentCanvasEnabled();
    const rhi = engine._hardwareRenderer;
    const cullingResults = this._cullingResults;
    const sunlight = scene._lightManager._sunlight;
    const depthOnlyPass = this._depthOnlyPass;
    const ambientOcclusionEnabled = this._ambientOcclusionEnabled && scene.ambientOcclusion._isValid();
    const supportDepthTexture = depthOnlyPass.supportDepthTexture;

    // Ambient occlusion enable will force enable depth prepass
    const depthPassEnabled =
      (camera.depthTextureMode === DepthTextureMode.PrePass || ambientOcclusionEnabled) && supportDepthTexture;
    const finalClearFlags = camera.clearFlags & ~(ignoreClear ?? CameraClearFlags.None);
    const msaaSamples = renderTarget ? renderTarget.antiAliasing : camera.msaaSamples;

    // Check whether can use `blitFramebuffer` to blit internal render target, source maybe screen canvas or camera's render target
    // Our screen canvas's anti-aliasing is always disable, so blit source and dest is always same by below rules:
    // 1. Only support blitFramebuffer in webgl2 context
    // 2. Can't blit normal FBO to MSAA FBO
    // 3. Can't blit screen MSAA FBO to normal FBO in mac safari platform and mobile, but mac chrome and firfox is OK
    this._canUseBlitFrameBuffer = msaaSamples === 1;

    // Because internal render target is linear color space, so we should convert srgb background color to linear color space
    const isSRGBBackground = !renderTarget || renderTarget.getColorTexture(0)!.isSRGBColorSpace;
    this._shouldCopyBackgroundColor =
      independentCanvasEnabled &&
      !(finalClearFlags & CameraClearFlags.Color) &&
      (!this._canUseBlitFrameBuffer || isSRGBBackground);

    if (this._castShadows && scene.castShadows && sunlight && sunlight.shadowType !== ShadowType.None) {
      this._cascadedShadowCasterPass.onRender(context);
    } else {
      // 阴影关掉后必须把上帧的阴影图还给池，否则它一直占着显存且不会被 gc 回收
      this._cascadedShadowCasterPass.release();
    }
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.ShadowCaster);

    // 排序发生在 cullingResults.reset() 内部的 sortBatch 里，必须在那之前就把本管线的
    // 排序开关写进队列级静态状态：叠加相机与基相机各自持有独立的管线实例，
    // 晚一步设置会让这台相机沿用上一台相机留下的 sort2DByY。
    RenderQueue.sort2DByY = this._sort2DByY;
    cullingResults.reset();

    // Depth use camera's view and projection matrix
    this._cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.viewProjectionMatrix);
    context.applyVirtualCamera(camera._virtualCamera, depthPassEnabled);
    this._prepareRender(context);

    const batcherManager = engine._batcherManager;
    cullingResults.sortBatch(batcherManager);
    batcherManager.uploadBuffer();

    if (depthPassEnabled) {
      depthOnlyPass.onConfig(camera);
      depthOnlyPass.onRender(context, cullingResults);
    } else {
      depthOnlyPass.release();
      camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, engine._basicResources.whiteTexture2D);
    }
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.DepthPrepass);

    const pool = engine._renderTargetPool;

    // 本帧渲染分辨率：renderScale 为 1 时就是相机视口，否则按比例缩小/放大。
    // 所有内部 RT（颜色、G-buffer、图块剔除网格）都必须用这份尺寸，
    // 只有最终 blit 回相机视口时才换算回屏像素。
    const pixelViewport = camera.pixelViewport;
    this._renderWidth = Math.max(1, Math.round(pixelViewport.width * this._renderScale));
    this._renderHeight = Math.max(1, Math.round(pixelViewport.height * this._renderScale));
    const scaleActive = this._renderWidth !== Math.round(pixelViewport.width) || this._renderHeight !== Math.round(pixelViewport.height);
    context.renderWidth = this._renderWidth;
    context.renderHeight = this._renderHeight;

    // 灯数据纹理每帧上传一次，三条路径（前向 / 前向+ / 延迟）共用同一份，
    // 与图块剔除解耦，因此纯前向也能跑满 MAX_LIGHT_DATA 盏灯。
    LightTileCulling.updateLightData(camera);

    // Check if need to create internal color texture or grab texture
    // 非 1 的 renderScale 必须走内部目标，否则放大这一步没有来源
    if (independentCanvasEnabled || scaleActive) {
      let depthFormat: TextureFormat | null;
      if (camera.renderTarget) {
        depthFormat = camera.renderTarget._depthFormat;
      } else if (rhi._options.depth && rhi._options.stencil) {
        depthFormat = TextureFormat.Depth24Stencil8;
      } else if (rhi._options.depth) {
        depthFormat = TextureFormat.Depth24;
      } else if (rhi._options.stencil) {
        depthFormat = TextureFormat.Stencil;
      } else {
        depthFormat = null;
      }
      this._internalColorTarget = pool.allocateRenderTarget(
        this._renderWidth,
        this._renderHeight,
        camera._getInternalColorTextureFormat(),
        depthFormat,
        false,
        false,
        !camera.enableHDR,
        msaaSamples,
        TextureWrapMode.Clamp,
        TextureFilterMode.Bilinear
      );

      if (this._shouldCopyBackgroundColor) {
        const colorTexture = camera.renderTarget?.getColorTexture(0);
        this._copyBackgroundTexture = pool.allocateTexture(
          this._renderWidth,
          this._renderHeight,
          colorTexture?.format ?? TextureFormat.R8G8B8A8_UNorm,
          false,
          colorTexture?.isSRGBColorSpace ?? false,
          TextureWrapMode.Clamp,
          TextureFilterMode.Bilinear
        );
      }
    }

    // Scalable ambient obscurance pass
    // Before opaque pass so materials can sample ambient occlusion in BRDF
    const saoPass = this._saoPass;
    if (ambientOcclusionEnabled && supportDepthTexture && saoPass.isSupported) {
      saoPass.onRender(context, this._depthOnlyPass.renderTarget!);
    } else {
      this._saoPass.release(camera);
    }
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.AfterDepthPrepass);

    this._drawRenderPass(context, camera, finalClearFlags, cubeFace, mipLevel);

    // Return the per-frame leases so the next camera with matching shape can reuse them
    if (this._internalColorTarget) {
      pool.freeRenderTarget(this._internalColorTarget);
      this._internalColorTarget = null;
    }
    if (this._copyBackgroundTexture) {
      pool.freeTexture(this._copyBackgroundTexture);
      this._copyBackgroundTexture = null;
    }

    // 归还自定义 pass 本帧申请的资源
    for (let i = 0, n = this._customPasses.length; i < n; ++i) {
      this._customPasses[i].release?.();
    }
  }

  /**
   * 默认帧流程：按 {@link PipelineStep} 列表的顺序执行本帧的每个步骤。
   * @remarks
   * 步骤全部注册在 `_steps` 里（默认列表见 {@link _createSteps}），顺序、启停、插入点只有一处，
   * 因此自定义管线只要重建这张列表就能换掉流程，不必覆写整个方法。
   * 完全不调 super 而覆写本方法时，清除与渲染目标切换需要自己负责。
   */
  protected _drawRenderPass(
    context: RenderContext,
    camera: Camera,
    finalClearFlags: CameraClearFlags,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): void {
    const frame = new RenderFrameContext(camera);
    frame.finalClearFlags = finalClearFlags;
    frame.cubeFace = cubeFace;
    frame.mipLevel = mipLevel;
    // 排序开关已在 _render 里、cullingResults.reset() 之前同步过，这里不再重复设置：
    // 顺序一旦挪到这里就晚于 sortBatch，等于不起作用。
    this._runSteps(context, frame);
  }

  /**
   * 构建本管线的帧流程步骤列表。
   * @remarks
   * 基类只规定「有哪些步骤」这件事必须由子类决定，不提供任何默认流程：前向、延迟、
   * Forward+ 各实现一份，装配器（{@link ModularRenderPipeline}）则按 preset 取用对应工厂。
   * 返回普通数组，子类可以按 `name` 过滤内置步骤后再插入自己的步骤。
   */
  protected abstract _createSteps(): PipelineStep[];

  /**
   * 构建前向帧流程的步骤列表。
   * @remarks
   * 做成静态工厂而不是只留在 `_createSteps` 里：继承者原本只能靠 `super._createSteps()` 拿到这份
   * 列表，装配器需要在不改继承关系的前提下按 preset 直接取用某一份步骤组合，所以把
   * 「列表内容」和「谁在用它」拆开。每条步骤的行为与拆分前逐条一致，
   * 只是把 `this` 换成了传进来的管线实例。
   * @param pipeline - 步骤要操作的管线实例
   */
  protected static createForwardSteps(pipeline: BaseRenderPipeline): PipelineStep[] {
    return [
      {
        name: "SetupTarget",
        order: PipelinePassOrder.SetupTarget,
        enabled: true,
        run: (context, frame) => {
          const { colorTarget, colorViewport } = pipeline._setupTargetAndClear(
            context,
            frame.camera,
            frame.finalClearFlags,
            pipeline._internalColorTarget,
            frame.cubeFace,
            frame.mipLevel
          );
          frame.colorTarget = colorTarget;
          frame.colorViewport = colorViewport;

          // 遮罩模板缓冲复位
          const maskManager = frame.camera.scene!._maskManager;
          if (frame.finalClearFlags & CameraClearFlags.Stencil) {
            maskManager.hasStencilWritten = false;
          }
          // 颜色目标已就绪、清屏已完成的插入点：适合画自己的全屏底图或改视口
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.SetupTarget);
        }
      },
      {
        name: "OpaqueQueue",
        order: PipelinePassOrder.Opaque,
        enabled: true,
        run: (context) => {
          pipeline._renderOpaqueQueue(context);
          pipeline._renderAlphaTestQueue(context);
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.Opaque);
        }
      },
      {
        name: "Background",
        order: PipelinePassOrder.Background,
        enabled: true,
        run: (context, frame) => {
          pipeline._renderBackground(context, frame.camera, frame.finalClearFlags);
          // 天空盒画完的插入点：可以叠一层远景、或者换掉背景后做颜色校正
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.Background);
        }
      },
      {
        name: "OpaqueTextureCopy",
        order: PipelinePassOrder.AfterOpaque,
        enabled: true,
        run: (context, frame) => {
          const { colorTarget, colorViewport } = frame;
          if (colorTarget) {
            pipeline._renderOpaqueTexture(
              context,
              frame.camera,
              colorTarget,
              colorViewport,
              frame.cubeFace,
              frame.mipLevel
            );
          }
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.AfterOpaque);
        }
      },
      {
        name: "TransparentQueue",
        order: PipelinePassOrder.Transparent,
        enabled: true,
        run: (context, frame) => {
          // 透明队列固定走前向，这是管线的硬约定：透明材质不写 G-buffer、也不参与延迟光照，
          // 所以粒子、Spine、半透明面板这类内容只需要 Forward pass，永远不必准备 GBuffer pass。
          // 延迟路径复用的就是这个步骤，因此这里不需要任何分支。
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.BeforeTransparent);
          pipeline._renderTransparentQueue(context);
          // 透明队列本身占的就是 Transparent(60) 这一档：队列画完立刻分发一次，
          // 让注册在该槽位的 pass 能紧接透明内容执行（此时掩码尚未清理）。
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.Transparent);
          frame.camera.scene!._maskManager.clearMask(context, PipelineStage.Forward);
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.AfterTransparent);
        }
      },
      {
        name: "PostProcess",
        order: PipelinePassOrder.PostProcess,
        enabled: true,
        run: (context, frame) => {
          const { outputTarget, needFinalPass } = pipeline._renderPostProcess(
            frame.camera,
            pipeline._internalColorTarget,
            frame.colorTarget
          );
          frame.outputTarget = outputTarget;
          frame.needFinalPass = needFinalPass;
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.PostProcess);
        }
      },
      {
        name: "FinalBlit",
        order: PipelinePassOrder.FinalBlit,
        enabled: true,
        run: (context, frame) => {
          const { camera } = frame;
          if (frame.outputTarget) {
            pipeline._renderFinalPass(context, camera, frame.outputTarget, frame.needFinalPass);
          }
          pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.FinalBlit);

          // 把结果 blit 到相机目标并生成 mipmap
          const { engine, renderTarget: cameraRenderTarget } = camera;
          const blitSource = frame.needFinalPass ? cameraRenderTarget : frame.outputTarget;
          if (blitSource && blitSource !== cameraRenderTarget) {
            // 全视口输出会覆盖整个目标，可以直接丢弃旧内容；部分视口必须保留视口外的像素
            const colorLoadAction = PipelineUtils.isDefaultViewport(camera.viewport)
              ? RenderBufferLoadAction.DontCare
              : RenderBufferLoadAction.Load;
            Blitter._blitTexture(
              engine,
              <Texture2D>blitSource.getColorTexture(0),
              cameraRenderTarget,
              0,
              camera.viewport,
              null,
              0,
              undefined,
              colorLoadAction
            );
          }
          // 解析相机目标的 MSAA 并保留结果；这一步同时把深度/模板声明为不再需要
          if (cameraRenderTarget) {
            engine._hardwareRenderer.finishRenderTarget(
              cameraRenderTarget,
              RenderBufferStoreAction.StoreAndResolve,
              RenderBufferStoreAction.StoreAndResolve
            );
            cameraRenderTarget.generateMipmaps();
          }
        }
      },
      BaseRenderPipeline.createUIRenderStep(pipeline)
    ];
  }

  /**
   * Overlay UI 绘制步骤。
   * @remarks
   * 原来这段逻辑写死在 `Engine._render` 里（所有相机渲染完之后直接调 `UIUtils.renderOverlay`），
   * 管线完全管不到它：不能关闭、不能换实现、也不出现在 `steps` 里。
   *
   * 现在它是一个普通步骤，规则只有两条：
   * - **只在最后一台相机上执行**。Overlay Canvas 不属于任何相机，若每台相机都画一次就会重复绘制；
   *   用 `_cameraIndex === 活动相机数 - 1` 判定，多相机场景与改动前结果一致。
   * - **排在 FinalBlit 之后**（`PipelinePassOrder.UIRender`）。UI 直接画到画布，提前会被 blit 覆盖。
   *
   * 想关闭整体 UI 绘制：`getStep("UIRender")!.enabled = false`，或把名字放进
   * `RenderPipelineAsset.disabledSteps`。想换实现（例如把 UI 画进内部 RT 以参与后处理）：
   * 用 `insertStep` 插一个同名步骤替换即可。
   */
  static createUIRenderStep(pipeline: BaseRenderPipeline): PipelineStep {
    return {
      name: "UIRender",
      order: PipelinePassOrder.UIRender,
      enabled: true,
      run: (context, frame) => {
        const camera = frame.camera;
        const scene = camera.scene;
        if (scene) {
          const componentsManager = scene._componentsManager;
          const canvases = componentsManager._overlayCanvases;
          // `_activeCameras` 是 DisorderedArray，只有 get(i)，没有数字索引：
          // 写成 `cameras[length - 1]` 会恒拿到 undefined，判定永远不成立，UI 一个都不画。
          const cameras = componentsManager._activeCameras;
          const isLastCamera = cameras.length !== 0 && cameras.get(cameras.length - 1) === camera;
          // 只在最后渲染的那台相机上画一次
          if (canvases.length !== 0 && isLastCamera) {
            componentsManager.sortOverlayUICanvases();
            overlayUIRenderer.render?.(camera.engine, scene, canvases);
          }
        }
        // UI 画完同样要分发一次：UIRender 是公开槽位，注册在这里的 pass 不能被前面的
        // 早退分支一起跳过，否则重绘 UI 或做全屏叠加的 pass 会静默失效。
        pipeline._runCustomPasses(context, pipeline._cullingResults, PipelinePassOrder.UIRender);
      }
    };
  }

  /**
   * 按 order 排序本帧步骤列表，同 order 保持插入先后。
   */
  protected _sortSteps(): void {
    this._steps.sort((a, b) => a.order - b.order);
  }

  /**
   * 顺序执行当前启用的步骤。
   */
  protected _runSteps(context: RenderContext, frame: RenderFrameContext): void {
    const steps = this._steps;
    for (let i = 0, n = steps.length; i < n; ++i) {
      const step = steps[i];
      if (step.enabled) {
        step.run(context, frame);
      }
    }
  }

  /** 内部颜色目标与相机视口是否同尺寸（`renderScale` 为 1 时为真）。 */
  private _isInternalTargetSameSizeAsViewport(camera: Camera): boolean {
    const viewport = camera.pixelViewport;
    return (
      this._renderWidth === Math.round(viewport.width) && this._renderHeight === Math.round(viewport.height)
    );
  }

  /**
   * 阶段 1：根据是否启用内部 RT 选择颜色目标，校正投影翻转，清色，并把相机目标背景回填到内部 RT。
   * @returns 本帧颜色目标与其视口
   */
  protected _setupTargetAndClear(
    context: RenderContext,
    camera: Camera,
    finalClearFlags: CameraClearFlags,
    internalColorTarget: RenderTarget | null,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): { colorTarget: RenderTarget | null; colorViewport: Vector4 } {
    const { engine } = camera;
    const scene = camera.scene!;
    const { background } = scene;
    const rhi = engine._hardwareRenderer;
    const colorTarget = internalColorTarget || camera.renderTarget;
    const colorViewport = internalColorTarget ? PipelineUtils.defaultViewport : camera.viewport;
    const needFlipProjection = !!internalColorTarget || (camera.renderTarget && cubeFace == undefined);

    if (context.flipProjection !== needFlipProjection) {
      // 只需标记投影矩阵需要更新
      this._cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.ProjectionMatrix);
      context.applyVirtualCamera(camera._virtualCamera, needFlipProjection);
    }

    context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);

    // 保留颜色时先把相机目标已有的画面搬进内部 RT，再执行清屏。
    // 顺序不能反：清屏会清掉刚搬进来的内容；而两者互斥（blit 只在不清颜色时发生）。
    if (internalColorTarget) {
      const keepColorFlag = ~finalClearFlags & CameraClearFlags.Color;
      if (keepColorFlag) {
        if (this._shouldCopyBackgroundColor) {
          // 先把相机目标颜色缓冲拷到抓取纹理，再 blit 回内部 RT
          rhi.copyRenderTargetToSubTexture(camera.renderTarget, this._copyBackgroundTexture!, camera.viewport);
          Blitter.blitTexture(
            engine,
            this._copyBackgroundTexture!,
            internalColorTarget,
            0,
            undefined,
            camera.renderTarget ? undefined : engine._basicResources.blitScreenMaterial
          );
        } else if (this._canUseBlitFrameBuffer && this._isInternalTargetSameSizeAsViewport(camera)) {
          // 只能从后台缓冲 blit 颜色缓冲
          const ignoreFlags = CameraClearFlags.DepthStencil;
          rhi.blitInternalRTByBlitFrameBuffer(camera.renderTarget, internalColorTarget, ignoreFlags, camera.viewport);
        }
        // 内部目标被 renderScale 缩放过时，后台缓冲与它尺寸不一致，
        // blitFramebuffer 在这种尺寸下是非法操作，背景直接交给本帧的 Background 步骤重画。
        context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
      }
    }

    // 清颜色
    if (finalClearFlags !== CameraClearFlags.None) {
      const premultiplyColor = Background._premultiplySolidColor;
      const { solidColor } = background;
      const { a } = solidColor;
      premultiplyColor.set(solidColor.r * a, solidColor.g * a, solidColor.b * a, a);
      rhi.clearRenderTarget(engine, finalClearFlags, premultiplyColor);
    }

    if (internalColorTarget) {
      // 内部 RT 缺失深度/模板缓冲（后处理、HDR、sRGB 转换等原因），强制补清
      const keepDSFlags = ~finalClearFlags & CameraClearFlags.DepthStencil;
      if (keepDSFlags) {
        rhi.clearRenderTarget(engine, keepDSFlags);
      }
    }

    return { colorTarget, colorViewport };
  }

  /**
   * 阶段 3：按背景模式渲染天空盒或背景纹理。
   */
  protected _renderBackground(context: RenderContext, camera: Camera, finalClearFlags: CameraClearFlags): void {
    const { background } = camera.scene!;
    if (finalClearFlags & CameraClearFlags.Color) {
      if (background.mode === BackgroundMode.Sky) {
        background.sky._render(context);
      } else if (background.mode === BackgroundMode.Texture && background.texture) {
        this._drawBackgroundTexture(camera, background);
      }
    }
  }

  /**
   * 阶段 4：把当前颜色目标拷贝成不透明纹理，供材质采样；未开启时清空对应纹理槽位。
   */
  protected _renderOpaqueTexture(
    context: RenderContext,
    camera: Camera,
    colorTarget: RenderTarget,
    colorViewport: Vector4,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): void {
    if (camera.opaqueTextureEnabled) {
      // 先解析 MSAA（保留 MSAA 缓冲供透明阶段继续使用），再拷成不透明纹理
      camera.engine._hardwareRenderer.finishRenderTarget(
        colorTarget,
        RenderBufferStoreAction.StoreAndResolve,
        RenderBufferStoreAction.StoreAndResolve
      );

      const opaqueTexturePass = this._opaqueTexturePass;
      opaqueTexturePass.onConfig(camera, colorTarget.getColorTexture(0)!);
      opaqueTexturePass.onRender(context);

      // 切回原渲染目标
      context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    } else {
      // 结果没画出来
      camera.shaderData.setTexture(Camera._cameraOpaqueTextureProperty, null);
      // 不透明纹理关掉后同样要把上一帧的临时 RT 还回池里
      this._opaqueTexturePass.release();
    }
  }

  /**
   * 阶段 6：执行后处理，返回输出目标与是否需要 FinalPass。
   */
  protected _renderPostProcess(
    camera: Camera,
    internalColorTarget: RenderTarget | null,
    colorTarget: RenderTarget | null
  ): { outputTarget: RenderTarget | null; needFinalPass: boolean } {
    let outputTarget: RenderTarget | null = null;
    const needFinalPass = camera._needFinalPass();
    const { postProcessManager } = camera.scene!;

    // 透明阶段画完先解析内部目标并丢弃临时的深度/模板，后处理与最终 blit 都拿它当源图。
    // 这一步同时负责向驱动声明深度/模板不再需要（invalidate），省掉一次无用的回写。
    if (internalColorTarget) {
      camera.engine._hardwareRenderer.finishRenderTarget(
        internalColorTarget,
        RenderBufferStoreAction.Resolve,
        RenderBufferStoreAction.Discard
      );
    }

    // 内部颜色目标还没建出来时不能进后处理链：
    // 首帧 RT 尚未分配就把 null 当源图去采样，会得到整帧全黑。
    if (camera.enablePostProcess && internalColorTarget && postProcessManager._isValid()) {
      outputTarget = needFinalPass ? postProcessManager._getOutputRenderTarget(camera) : camera.renderTarget;
      postProcessManager._render(camera, internalColorTarget!, outputTarget);
    } else {
      // 可能是内部 RT、相机目标或 null
      outputTarget = colorTarget;
      postProcessManager._releaseSwapRenderTarget();
      postProcessManager._releaseOutputRenderTarget();
    }

    return { outputTarget, needFinalPass };
  }

  /**
   * 阶段 7：需要 FinalPass 时执行 sRGB 转换 / FXAA，否则释放其持有的临时 RT。
   */
  protected _renderFinalPass(
    context: RenderContext,
    camera: Camera,
    outputTarget: RenderTarget,
    needFinalPass: boolean
  ): void {
    const finalPass = this._finalPass;
    if (needFinalPass) {
      finalPass.onConfig(camera, outputTarget);
      finalPass.onRender(context);
    } else {
      finalPass.release();
    }
  }

  /**
   * 绘制不透明队列。覆写它可以把自定义 pass 插进不透明阶段
   * （例如 2D 项目的 instanced sprite 批处理），需要默认行为时再调用 super。
   */
  protected _renderOpaqueQueue(context: RenderContext): void {
    this._cullingResults.opaqueQueue.render(context, PipelineStage.Forward);
  }

  /**
   * 绘制 AlphaTest 队列。
   */
  protected _renderAlphaTestQueue(context: RenderContext): void {
    this._cullingResults.alphaTestQueue.render(context, PipelineStage.Forward);
  }

  /**
   * 绘制半透明队列。覆写它可以让自定义管线接管半透明阶段，例如按图集页顺序分组提交。
   */
  protected _renderTransparentQueue(context: RenderContext): void {
    this._cullingResults.transparentQueue.render(context, PipelineStage.Forward);
  }

  /**
   * Push render data to render queue.
   * @param context - Render context
   * @param renderElement - Render element
   */
  pushRenderElement(context: RenderContext, renderElement: RenderElement): void {
    const { material } = renderElement;
    const materialSubShader = material.shader.subShaders[0];
    const replacementShader = context.replacementShader;
    if (replacementShader) {
      const replacementSubShaders = replacementShader.subShaders;
      const { replacementTag } = context;
      if (replacementTag) {
        let replacementSuccess = false;
        for (let j = 0, m = replacementSubShaders.length; j < m; j++) {
          const subShader = replacementSubShaders[j];
          if (subShader.getTagValue(replacementTag) === materialSubShader.getTagValue(replacementTag)) {
            this._pushRenderElementByType(renderElement, subShader);
            replacementSuccess = true;
          }
        }

        if (
          !replacementSuccess &&
          context.replacementFailureStrategy === ReplacementFailureStrategy.KeepOriginalShader
        ) {
          this._pushRenderElementByType(renderElement, materialSubShader);
        }
      } else {
        this._pushRenderElementByType(renderElement, replacementSubShaders[0]);
      }
    } else {
      this._pushRenderElementByType(renderElement, materialSubShader);
    }
  }

  private _pushRenderElementByType(renderElement: RenderElement, subShader: SubShader): void {
    const shaderPasses = subShader.passes;
    const cullingResults = this._cullingResults;
    renderElement.subShader = subShader;
    let pushedQueueFlags = RenderQueueFlags.None;
    for (let i = 0, n = shaderPasses.length; i < n; i++) {
      const shaderPass = shaderPasses[i];
      const renderState = shaderPass._renderState;
      const renderQueueType = renderState._getRenderQueueByShaderData(
        shaderPass._renderStateDataMap,
        renderElement.material.shaderData
      );

      const flag = 1 << renderQueueType;
      if (pushedQueueFlags & flag) {
        continue;
      }

      // First queue keeps the original element; subsequent queues each get an isolated
      // clone so per-queue batch state (`_isBatched`, `instancedRenderers`) doesn't
      // leak across queues for multi-pass materials (e.g. Opaque + Transparent)
      let elementForQueue: RenderElement;
      if (pushedQueueFlags === RenderQueueFlags.None) {
        elementForQueue = renderElement;
      } else {
        elementForQueue = renderElement.component.engine._renderElementPool.get();
        elementForQueue._cloneFrom(renderElement);
      }

      switch (renderQueueType) {
        case RenderQueueType.Opaque:
          cullingResults.opaqueQueue.pushRenderElement(elementForQueue);
          break;
        case RenderQueueType.AlphaTest:
          cullingResults.alphaTestQueue.pushRenderElement(elementForQueue);
          break;
        case RenderQueueType.Transparent:
          cullingResults.transparentQueue.pushRenderElement(elementForQueue);
          break;
      }
      pushedQueueFlags |= flag;
    }
  }

  private _drawBackgroundTexture(camera: Camera, background: Background) {
    const engine = camera.engine;
    const rhi = engine._hardwareRenderer;
    const { canvas } = engine;
    const { _material: material, _mesh: mesh } = background;

    if (
      (this._lastCanvasSize.x !== canvas.width || this._lastCanvasSize.y !== canvas.height) &&
      background._textureFillMode !== BackgroundTextureFillMode.Fill
    ) {
      this._lastCanvasSize.set(canvas.width, canvas.height);
      background._resizeBackgroundTexture();
    }

    const pass = material.shader.subShaders[0].passes[0];
    const compileMacros = Shader._compileMacros;
    ShaderMacroCollection.unionCollection(compileMacros, engine._macroCollection, compileMacros);
    const program = pass._getShaderProgram(engine, compileMacros);
    program.bind();
    program.uploadAll(program.materialUniformBlock, material.shaderData);
    program.uploadAll(program.cameraUniformBlock, camera.shaderData);
    program.uploadUnGroupTextures();

    const renderState = pass._renderState;
    renderState._applyStates(engine, false, pass._renderStateDataMap, material.shaderData);
    rhi.drawPrimitive(mesh._primitive, mesh.subMesh, program);
  }

  /**
   * 剔除与 renderer 准备：按相机的 cullingMask 与视锥过滤 renderer 和 canvas，
   * 再让它们把绘制元素推进 _cullingResults 的三个队列。
   * @remarks
   * 开放为 protected，供自定义管线继承后复用，
   * 避免自己重写一遍剔除逻辑（对标 Unity SRP 里 context.Cull 提供的公共剔除服务）。
   */
  protected _prepareRender(context: RenderContext): void {
    const camera = context.camera;
    const { engine, enableFrustumCulling, cullingMask, _frustum: frustum } = camera;
    const { _renderers: renderers, _canvases: canvases } = camera.scene!._componentsManager;

    const rendererElements = renderers._elements;
    for (let i = renderers.length - 1; i >= 0; --i) {
      const renderer = rendererElements[i];
      // Filter by camera culling mask
      if (!(cullingMask & renderer._entity.layer)) {
        continue;
      }

      // Filter by camera frustum
      if (enableFrustumCulling) {
        if (!frustum.intersectsBox(renderer.bounds)) {
          continue;
        }
      }
      renderer._prepareRender(context);
      renderer._renderFrameCount = engine.time.frameCount;
    }

    const canvasesElements = canvases._elements;
    for (let i = canvases.length - 1; i >= 0; i--) {
      const canvas = canvasesElements[i];
      // Filter by camera culling mask
      if (!(cullingMask & canvas.entity.layer)) {
        continue;
      }
      if (!canvas._canRender(camera)) {
        continue;
      }
      canvas._prepareRender(context);
      const canvasElements = canvas._batchedRenderElements;
      for (let j = 0, m = canvasElements.length; j < m; j++) {
        this.pushRenderElement(context, canvasElements[j]);
      }
    }
  }
}

export enum RenderQueueFlags {
  None = 0x0,
  Opaque = 0x1,
  AlphaTest = 0x2,
  Transparent = 0x4,
  All = 0x7
}

