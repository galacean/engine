import {
  Blitter,
  CameraClearFlags,
  Color,
  ContextRendererUpdateFlag,
  Engine,
  EngineObject,
  Layer,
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
import { UIStencilMaskHandler } from "../component/advanced/mask/UIStencilMaskHandler";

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

    context.setRenderTarget(null, viewport);
    const { z: width, w: height } = context.pixelViewport;
    const cached = this._layers.get(engine);
    if (cached && (cached.target.width !== width || cached.target.height !== height))
      engine._releaseOverlayResources!();
    if (width && height) {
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

      // 3-case routing:
      // 1) No stencil needed -> draw directly to main framebuffer.
      // 2) Stencil needed & main framebuffer has >= 8 stencil bits -> draw directly to main framebuffer
      //    (Overlay runs at end-of-frame and clears only the UI stencil bits it used).
      // 3) Stencil needed & main framebuffer lacks stencil -> draw the whole scene's Overlay UI into one
      //    exact-size RGBA8 + Stencil layer (standard premultiplied SourceOver contract) and Blit once.
      const stencilBits = needsStencil
        ? ((rhi as { getMainFrameBufferStencilBits?(): number }).getMainFrameBufferStencilBits?.() ?? 0)
        : 0;
      const screenHasStencil = stencilBits >= 8;
      const useLayer = needsStencil && !screenHasStencil;
      let layer: OverlayLayer | undefined;
      if (useLayer) {
        layer = this._getLayer(engine, width, height);
        context.setRenderTarget(layer.target, viewport);
        macros.enable(Engine._outputSRGBCorrectMacro);
        rhi.clearRenderTarget(engine, CameraClearFlags.Color | CameraClearFlags.Stencil, this._transparent);
      } else if (screenHasStencil) {
        context.hasStencil = true;
      }
      if (needsStencil) this._setMaskViewProjection(context);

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
      if (needsStencil) UIStencilMaskHandler.get(engine).overlayViewProjection = null;
    }
    masks._finishMasks(context, PipelineStage.Forward);
    context.hasStencil = false;
    context.camera = null!;
    engine._renderCount++;
    if (!wasSRGBCorrect) macros.disable(this._shouldSRGBCorrect);
  }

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

  private static _setMaskViewProjection(context: RenderContext): void {
    const maskVP = this._maskViewProjection;
    maskVP.copyFrom(context.projectionMatrix);
    maskVP.elements[12] = maskVP.elements[13] = -1;
    UIStencilMaskHandler.get(context.camera.engine).overlayViewProjection = maskVP;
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
