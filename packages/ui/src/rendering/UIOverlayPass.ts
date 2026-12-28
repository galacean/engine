import {
  Blitter,
  CameraClearFlags,
  Color,
  ContextRendererUpdateFlag,
  Engine,
  EngineObject,
  Layer,
  Material,
  Matrix,
  PipelineStage,
  RenderBufferStoreAction,
  RenderQueue,
  RenderQueueFlags,
  RenderQueueType,
  type RenderTarget,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderMacroCollection,
  type Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  Vector4,
  VirtualCamera
} from "@galacean/engine";
import type { Camera, DisorderedArray, Scene } from "@galacean/engine";
import type { UICanvas } from "../component/UICanvas";
import type { UIRenderer } from "../component/UIRenderer";

type RenderContext = Engine["_renderContext"];

export class UIOverlayPass {
  private static readonly _shouldSRGBCorrect = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");
  private static readonly _viewport = new Vector4(0, 0, 1, 1);
  private static readonly _transparent = new Color(0, 0, 0, 0);

  private readonly _renderQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _virtualCamera = new VirtualCamera();
  private readonly _camera: OverlayCamera;
  private _compositeMaterial?: Material;

  constructor(private readonly _engine: Engine) {
    this._camera = new OverlayCamera(_engine);
  }

  render(scene: Scene, canvases: DisorderedArray<UICanvas>): void {
    const engine = this._engine;
    const { _renderContext: context, _macroCollection: macros } = engine;
    scene._componentsManager.sortOverlayUICanvases();
    this._camera.scene = scene;
    context.camera = this._camera as unknown as Camera;
    context.flipProjection = false;
    const wasSRGBCorrect = macros.isEnable(UIOverlayPass._shouldSRGBCorrect);
    let layer: RenderTarget | undefined;
    try {
      context.setRenderTarget(null, UIOverlayPass._viewport);
      const screenHasStencil = context.hasStencil;
      // The screen is shared. Only clear the low bits used by the active mask chain.
      context.canClearStencil = false;
      macros.enable(UIOverlayPass._shouldSRGBCorrect);
      const { z: width, w: height } = context.pixelViewport;
      if (!width || !height) return;
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        this._setCanvasView(context, ui);
        ui._prepareRender(context);
      }
      // Different canvases can append indices to the same chunk.
      engine._batcherManager.uploadBuffer();

      let inLayer = false;
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        this._setCanvasView(context, ui);
        const elements = ui._batchedRenderElements;
        for (let j = 0; j < elements.length; j++) {
          const element = elements[j];
          const renderer = element.component as UIRenderer;
          const needsLayer = !screenHasStencil && renderer._mask?._canUseScissor === false;
          if (
            needsLayer &&
            !renderer._hasRenderPass(
              element.subShader,
              element.material,
              PipelineStage.Forward,
              RenderQueueFlags.Transparent
            )
          )
            continue;
          if (needsLayer !== inLayer) {
            this._flushQueue(context);
            if (needsLayer) {
              layer ??= engine._renderTargetPool.allocateRenderTarget(
                width,
                height,
                TextureFormat.R8G8B8A8_UNorm,
                TextureFormat.Stencil,
                false,
                false,
                false,
                1,
                TextureWrapMode.Clamp,
                TextureFilterMode.Point
              );
              this._beginLayer(context, layer);
              context.canClearStencil = true;
              macros.enable(Engine._outputSRGBCorrectMacro);
            } else {
              this._compositeLayer(scene, layer!);
            }
            inLayer = needsLayer;
          }
          this._renderQueue.batchedElements.push(element);
        }
        this._flushQueue(context);
      }
      if (inLayer) this._compositeLayer(scene, layer!);
    } finally {
      this._renderQueue.clear();
      if (layer && context.renderTarget === layer) {
        // A failed draw left the disposable layer bound. Do not draw cleanup geometry into it.
        scene._maskManager.discardMasks();
        context.canClearStencil = false;
        context.setRenderTarget(null, UIOverlayPass._viewport);
      }
      if (layer) engine._renderTargetPool.freeRenderTarget(layer);
      scene._maskManager.exitMask(context, PipelineStage.Forward);
      context.camera = null!;
      this._camera.scene = null;
      engine._renderCount++;
      if (!wasSRGBCorrect) macros.disable(UIOverlayPass._shouldSRGBCorrect);
    }
  }

  private _flushQueue(context: RenderContext): void {
    const queue = this._renderQueue;
    if (!queue.batchedElements.length) return;
    queue.rendererUpdateFlag = ContextRendererUpdateFlag.ProjectionMatrix;
    queue.render(context, PipelineStage.Forward);
    queue.clear();
  }

  private _beginLayer(context: RenderContext, target: RenderTarget): void {
    context.setRenderTarget(target, UIOverlayPass._viewport);
    const engine = this._engine;
    engine._hardwareRenderer.clearRenderTarget(
      engine,
      CameraClearFlags.Color | CameraClearFlags.Stencil,
      UIOverlayPass._transparent
    );
  }

  private _compositeLayer(scene: Scene, target: RenderTarget): void {
    const engine = this._engine;
    if (!this._compositeMaterial) {
      this._compositeMaterial = new Material(engine, Engine._builtinShaders.uiMaskStencil);
      this._compositeMaterial.isGCIgnored = true;
    }
    engine._hardwareRenderer.finishRenderTarget(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
    scene._maskManager.discardMasks();
    engine._renderContext.canClearStencil = false;
    Blitter.blitTexture(
      engine,
      target.getColorTexture(0) as Texture2D,
      null,
      0,
      UIOverlayPass._viewport,
      this._compositeMaterial,
      2
    );
  }

  private _setCanvasView(context: RenderContext, ui: UICanvas): void {
    const { width, height } = this._engine.canvas;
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
    this._engine._renderCount++;
  }
}

class OverlayCamera extends EngineObject {
  scene: Scene | null = null;
  shaderData: ShaderData = new ShaderData(ShaderDataGroup.Camera);
  enableFrustumCulling = true;
  cullingMask: Layer = Layer.Everything;
  _globalShaderMacro: ShaderMacroCollection = new ShaderMacroCollection();

  constructor(engine: Engine) {
    super(engine);
    this._globalShaderMacro.enable(ShaderMacro.getByName("CAMERA_UI_OVERLAY"));
  }
}
