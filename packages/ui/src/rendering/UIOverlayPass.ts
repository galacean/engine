import {
  Blitter,
  CameraClearFlags,
  Color,
  ContextRendererUpdateFlag,
  Engine,
  EngineObject,
  Layer,
  MaskType,
  Matrix,
  PipelineStage,
  RenderBufferStoreAction,
  RenderQueue,
  RenderQueueType,
  RenderTarget,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderMacroCollection,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  Vector4,
  VirtualCamera
} from "@galacean/engine";
import type { Camera, Material, Scene } from "@galacean/engine";
import type { UICanvas } from "../component/UICanvas";
import { getForwardMaskMode, UIMaskClipMode } from "../component/advanced/mask/UIMaskClipMode";
import type { UIMaskHandler } from "../component/advanced/mask/UIMaskHandler";

type RenderContext = Engine["_renderContext"];
interface OverlayLayer {
  target: RenderTarget;
  material: Material;
  lastUsedFrame: number;
}

export class UIOverlayPass {
  private static readonly _shouldSRGBCorrect = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");
  private static readonly _layers = new WeakMap<Engine, OverlayLayer>();
  private static readonly _cameras = new WeakMap<Engine, OverlayCamera>();
  private static readonly _renderQueue = new RenderQueue(RenderQueueType.Transparent);
  private static readonly _virtualCamera = new VirtualCamera();
  private static readonly _viewport = new Vector4(0, 0, 1, 1);
  private static readonly _screenScaleOffset = new Vector4(1, -1, 0, 1);
  private static readonly _transparent = new Color(0, 0, 0, 0);
  private static readonly _maskViewProjection = new Matrix();

  static render(engine: Engine, scene: Scene): void {
    const components = scene._componentsManager;
    const canvases = components._overlayCanvases;
    const { canvas, _hardwareRenderer: rhi, _renderContext: context, _macroCollection: macros } = engine;
    if (!canvases?.length || !rhi.supportsRendering || !canvas.width || !canvas.height) return;
    components.sortOverlayUICanvases();

    let camera = this._cameras.get(engine);
    if (!camera) this._cameras.set(engine, (camera = new OverlayCamera(engine)));
    camera.scene = scene;
    context.camera = camera as unknown as Camera;
    context.flipProjection = false;
    const viewport = this._viewport;
    const masks = scene._maskManager;
    const wasSRGBCorrect = macros.isEnable(this._shouldSRGBCorrect);
    macros.enable(this._shouldSRGBCorrect);

    // 【Mask】 step 02 · Overlay 使用虚拟相机和 Forward 透明队列，null 表示主帧缓冲。
    context.setRenderTarget(null, viewport);
    const { z: width, w: height } = context.pixelViewport;
    const cached = this._layers.get(engine);
    if (cached && (cached.target.width !== width || cached.target.height !== height))
      engine._releaseOverlayResources!();
    if (width && height) {
      // 【Mask】 step 06 · 准备全部 Canvas 并判断是否有元素走 Stencil，随后统一上传一次顶点与索引缓冲。
      let needsStencil = false;
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        this._setCanvasView(context, ui);
        ui._prepareRender(context);
        const elements = ui._batchedRenderElements;
        for (let j = 0; !needsStencil && j < elements.length; j++) {
          needsStencil = getForwardMaskMode(elements[j]) === UIMaskClipMode.Stencil;
        }
      }
      // All canvases can append indices to the same chunk. Upload once before drawing any of them.
      engine._batcherManager.uploadBuffer();

      // 【Mask】 step 07 · 3 路分流：无 Stencil 或主画布自带 >=8 位 Stencil 时直画主画布（0 RT / 0 Blit）；主画布无 Stencil 时才用 1 张精确全屏 RT。
      // 【Mask】 Stencil 导读 08 · 主画布自带 >=8 位 Stencil 时帧末仅清理 UI 占用的模板位；主画布无 Stencil 时全场景画入离屏 RT 后按预乘 SourceOver 统一 Blit 1 次。
      const stencilBits = needsStencil
        ? ((rhi as { getMainFrameBufferStencilBits?(): number }).getMainFrameBufferStencilBits?.() ?? 0)
        : 0;
      const screenHasStencil = stencilBits >= 8;
      const useLayer = needsStencil && !screenHasStencil;
      let layer: OverlayLayer | undefined;
      if (useLayer) {
        layer = this._getLayer(engine, width, height);
        // 【Mask】 step 08 · 离屏分支绑定精确全屏目标并清透明颜色与模板；主画布自带模板分支标记 context.hasStencil = true。
        context.setRenderTarget(layer.target, viewport);
        macros.enable(Engine._outputSRGBCorrectMacro);
        rhi.clearRenderTarget(engine, CameraClearFlags.Color | CameraClearFlags.Stencil, this._transparent);
      } else if (screenHasStencil) {
        context.hasStencil = true;
      }
      // 【Mask】 step 08a · 有 Stencil 需求时，把遮罩平面投影到当前目标的逻辑左下角（循环外设一次即可）。
      const maskHandler = needsStencil ? (masks.getMaskHandler(MaskType.UI) as UIMaskHandler) : undefined;
      if (maskHandler) this._setMaskViewProjection(context, maskHandler);

      const queue = this._renderQueue;
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        const elements = ui._batchedRenderElements;
        this._setCanvasView(context, ui);
        for (let j = 0; j < elements.length; j++) {
          if (getForwardMaskMode(elements[j]) !== UIMaskClipMode.Skip) queue.batchedElements.push(elements[j]);
        }
        if (queue.batchedElements.length) {
          queue.rendererUpdateFlag = ContextRendererUpdateFlag.ProjectionMatrix;
          queue.render(context, PipelineStage.Forward);
          queue.clear();
        }
      }

      if (useLayer) {
        const { target, material } = layer!;
        // 【Mask】 step 12 · 离屏分支：保留颜色并丢弃模板 Tile，复位 CPU 模板状态，再一次性预乘 SourceOver Blit 回主帧缓冲。
        rhi.finishRenderTarget(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
        masks._discardMaskStencil();
        Blitter.blitTexture(
          engine,
          target.getColorTexture(0) as Texture2D,
          null,
          0,
          viewport,
          material,
          0,
          this._screenScaleOffset
        );
      }
      if (maskHandler) maskHandler.overlayViewProjection = null;
    }
    // 【Mask】 step 13 · 结束本场景 Overlay：主画布直画 Stencil 时在此清除 UI 占用的模板位，并释放 Shader 暂存状态。
    masks._finishMasks(context, PipelineStage.Forward);
    context.hasStencil = false;
    context.camera = null!;
    engine._renderCount++;
    if (!wasSRGBCorrect) macros.disable(this._shouldSRGBCorrect);
  }

  // 【Mask】 step 07b · 懒创建与主画布精确同尺寸的 RGBA8 + Stencil 目标，空闲 60 帧、resize 或销毁时自动释放。
  private static _getLayer(engine: Engine, width: number, height: number): OverlayLayer {
    const cached = this._layers.get(engine);
    if (cached) {
      cached.lastUsedFrame = engine.time.frameCount;
      return cached;
    }
    const color = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
    color.wrapModeU = color.wrapModeV = TextureWrapMode.Clamp;
    color.filterMode = TextureFilterMode.Point;
    const target = new RenderTarget(engine, width, height, color, TextureFormat.Stencil, 1);
    const material = engine._basicResources.blitMaterial.clone();
    material.shaderData.setFloat("premultipliedSourceOver", 1);
    target.isGCIgnored = color.isGCIgnored = material.isGCIgnored = true;
    const layer = { target, material, lastUsedFrame: engine.time.frameCount };
    this._layers.set(engine, layer);
    engine._releaseOverlayResources = (onlyIfIdle) => {
      if (onlyIfIdle && engine.time.frameCount - layer.lastUsedFrame < 60) return;
      this._layers.delete(engine);
      engine._releaseOverlayResources = undefined;
      target.destroy(true);
      color.destroy(true);
      material.destroy(true);
    };
    return layer;
  }

  private static _setCanvasView(context: RenderContext, ui: UICanvas): void {
    // 【Mask】 step 02a · 投影使用 Canvas 逻辑尺寸，Shader 参数在接收者绘制前按实际视口准备。
    const { width, height } = context.camera.engine.canvas;
    const { x, y } = ui.entity.transform.worldPosition;
    const camera = this._virtualCamera;
    const p = camera.projectionMatrix.elements;
    p[0] = 2 / width;
    p[5] = 2 / height;
    p[10] = 0;
    const view = camera.viewMatrix.elements;
    view[12] = -x;
    view[13] = -y;
    Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, camera.viewProjectionMatrix);
    context.applyVirtualCamera(camera, false);
    // Each canvas has a different view but shares the overlay camera's uniform cache key.
    context.camera.engine._renderCount++;
  }

  private static _setMaskViewProjection(context: RenderContext, handler: UIMaskHandler): void {
    const maskVP = this._maskViewProjection;
    maskVP.copyFrom(context.projectionMatrix);
    maskVP.elements[12] = maskVP.elements[13] = -1;
    handler.overlayViewProjection = maskVP;
  }
}

class OverlayCamera extends EngineObject {
  scene: Scene;
  shaderData: ShaderData = new ShaderData(ShaderDataGroup.Camera);
  enableFrustumCulling = true;
  cullingMask: Layer = Layer.Everything;
  _globalShaderMacro: ShaderMacroCollection = new ShaderMacroCollection();

  constructor(engine: Engine) {
    super(engine);
    this._globalShaderMacro.enable(ShaderMacro.getByName("CAMERA_UI_OVERLAY"));
  }
}
