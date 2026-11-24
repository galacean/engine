import { Vector2, Vector4 } from "@galacean/engine-math";
import { Background } from "../Background";
import { Camera } from "../Camera";
import { BackgroundMode } from "../enums/BackgroundMode";
import { BackgroundTextureFillMode } from "../enums/BackgroundTextureFillMode";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { DepthTextureMode } from "../enums/DepthTextureMode";
import { ReplacementFailureStrategy } from "../enums/ReplacementFailureStrategy";
import { ScalableAmbientObscurancePass } from "../lighting/ambientOcclusion/ScalableAmbientObscurancePass";
import { FinalPass } from "../postProcess";
import { Shader } from "../shader/Shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { SubShader } from "../shader/SubShader";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { CascadedShadowCasterPass } from "../shadow/CascadedShadowCasterPass";
import { ShadowType } from "../shadow/enum/ShadowType";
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
import { PipelineUtils } from "./PipelineUtils";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { RenderElement } from "./RenderElement";
import { PipelineStage } from "./enums/PipelineStage";
import { PipelinePassOrder } from "./enums/PipelinePassOrder";
/**
 * Basic render pipeline.
 */
export class BasicRenderPipeline {
  /** @internal */
  _cullingResults: CullingResults;

  private _camera: Camera;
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

  /**
   * Create a basic render pipeline.
   * @param camera - Camera
   */
  constructor(camera: Camera) {
    this._camera = camera;
    const { engine } = camera;
    this._cullingResults = new CullingResults();
    this._cascadedShadowCasterPass = new CascadedShadowCasterPass(camera);
    this._depthOnlyPass = new DepthOnlyPass(engine);
    this._saoPass = new ScalableAmbientObscurancePass(engine);
    this._opaqueTexturePass = new OpaqueTexturePass(engine);
    this._finalPass = new FinalPass(engine);

    // 给内置 pass 标注默认槽位，便于和自定义 pass 按同一套顺序表管理
    this._cascadedShadowCasterPass.renderOrder = PipelinePassOrder.ShadowCaster;
    this._depthOnlyPass.renderOrder = PipelinePassOrder.DepthPrepass;
    this._saoPass.renderOrder = PipelinePassOrder.AfterDepthPrepass;
    this._opaqueTexturePass.renderOrder = PipelinePassOrder.AfterOpaque;
    this._finalPass.renderOrder = PipelinePassOrder.FinalBlit;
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

    this._camera = null!;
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
  private _runCustomPasses(context: RenderContext, cullingResults: CullingResults, order: number): void {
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
    const independentCanvasEnabled = camera._isIndependentCanvasEnabled();
    const rhi = engine._hardwareRenderer;
    const cullingResults = this._cullingResults;
    const sunlight = scene._lightManager._sunlight;
    const depthOnlyPass = this._depthOnlyPass;
    const ambientOcclusionEnabled = scene.ambientOcclusion._isValid();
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
    this._canUseBlitFrameBuffer = rhi.isWebGL2 && msaaSamples === 1;

    // Because internal render target is linear color space, so we should convert srgb background color to linear color space
    const isSRGBBackground = !renderTarget || renderTarget.getColorTexture(0)!.isSRGBColorSpace;
    this._shouldCopyBackgroundColor =
      independentCanvasEnabled &&
      !(finalClearFlags & CameraClearFlags.Color) &&
      (!this._canUseBlitFrameBuffer || isSRGBBackground);

    if (scene.castShadows && sunlight && sunlight.shadowType !== ShadowType.None) {
      this._cascadedShadowCasterPass.onRender(context);
    }
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.ShadowCaster);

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

    // Check if need to create internal color texture or grab texture
    if (independentCanvasEnabled) {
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
      const viewport = camera.pixelViewport;
      this._internalColorTarget = pool.allocateRenderTarget(
        viewport.width,
        viewport.height,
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
          viewport.width,
          viewport.height,
          colorTexture?.format ?? TextureFormat.R8G8B8A8,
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
      saoPass.onConfig(camera, this._depthOnlyPass.renderTarget!);
      saoPass.onRender(context);
    } else {
      this._saoPass.release();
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
   * 默认绘制流程：设置渲染目标、清除、不透明/背景/不透明纹理/半透明、后处理、终态 blit。
   * @remarks
   * 开放为 protected：自定义管线可以整体覆写（完全不调 super 时，清除与 RT 切换要自己负责），
   * 也可以只覆写下面三个队列方法做局部插入。各阶段已拆成私有方法，顺序与 {@link PipelinePassOrder} 槽位一一对应。
   */
  protected _drawRenderPass(
    context: RenderContext,
    camera: Camera,
    finalClearFlags: CameraClearFlags,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ) {
    const cullingResults = this._cullingResults;
    const internalColorTarget = this._internalColorTarget;

    // 阶段 1：选定颜色目标、校正投影、清屏并回填内部 RT 的背景
    const { colorTarget, colorViewport } = this._setupTargetAndClear(
      context,
      camera,
      finalClearFlags,
      internalColorTarget,
      cubeFace,
      mipLevel
    );

    // 遮罩模板缓冲复位
    const maskManager = camera.scene!._maskManager;
    if (finalClearFlags & CameraClearFlags.Stencil) {
      maskManager.hasStencilWritten = false;
    }

    // 阶段 2：不透明 + AlphaTest 队列
    this._renderOpaqueQueue(context);
    this._renderAlphaTestQueue(context);
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.Opaque);

    // 阶段 3：天空盒 / 背景纹理
    this._renderBackground(context, camera, finalClearFlags);

    // 阶段 4：拷贝不透明纹理（供后处理 / 半透明采样）
    this._renderOpaqueTexture(context, camera, colorTarget!, colorViewport, cubeFace, mipLevel);

    // 阶段 5：半透明队列 + 遮罩模板清理
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.BeforeTransparent);
    this._renderTransparentQueue(context);
    maskManager.clearMask(context, PipelineStage.Forward);
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.AfterTransparent);

    // 阶段 6：后处理
    const { outputTarget, needFinalPass } = this._renderPostProcess(camera, internalColorTarget, colorTarget);
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.PostProcess);

    // 阶段 7：FinalPass（sRGB 转换 / FXAA）
    this._renderFinalPass(context, camera, outputTarget!, needFinalPass);
    this._runCustomPasses(context, cullingResults, PipelinePassOrder.FinalBlit);

    // 阶段 8：把结果 blit 到相机目标并生成 mipmap
    const { engine, renderTarget: cameraRenderTarget } = camera;
    const blitSource = needFinalPass ? cameraRenderTarget : outputTarget;
    if (blitSource !== cameraRenderTarget) {
      Blitter.blitTexture(engine, <Texture2D>blitSource!.getColorTexture(0), cameraRenderTarget, 0, camera.viewport);
    }
    cameraRenderTarget?._blitRenderTarget();
    cameraRenderTarget?.generateMipmaps();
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
        } else {
          // 只能从后台缓冲 blit 颜色缓冲
          const ignoreFlags = CameraClearFlags.DepthStencil;
          rhi.blitInternalRTByBlitFrameBuffer(camera.renderTarget, internalColorTarget, ignoreFlags, camera.viewport);
        }
      }
      context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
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
      // 先 blit 一次以解析 MSAA
      colorTarget._blitRenderTarget();

      const opaqueTexturePass = this._opaqueTexturePass;
      opaqueTexturePass.onConfig(camera, colorTarget.getColorTexture(0)!);
      opaqueTexturePass.onRender(context);

      // 切回原渲染目标
      context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    } else {
      camera.shaderData.setTexture(Camera._cameraOpaqueTextureProperty, null);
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

    if (camera.enablePostProcess && postProcessManager._isValid()) {
      outputTarget = needFinalPass ? postProcessManager._getOutputRenderTarget(camera) : camera.renderTarget;
      postProcessManager._render(camera, internalColorTarget!, outputTarget);
    } else {
      // 可能是内部 RT、相机目标或 null
      outputTarget = colorTarget;
      if (internalColorTarget) {
        internalColorTarget._blitRenderTarget();
      }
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
   * 开放为 protected，供继承 BasicRenderPipeline 的自定义管线复用，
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
