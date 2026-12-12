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
import type { Camera, DisorderedArray, Material, Scene } from "@galacean/engine";
import type { UICanvas } from "../component/UICanvas";
import { type UIMaskDraw, UIMaskPassPlan } from "../component/advanced/mask/UIMaskPassPlan";

type RenderContext = Engine["_renderContext"];
interface OverlayLayer {
  target: RenderTarget;
  material?: Material;
  lastUsedFrame: number;
}

export class UIOverlayPass {
  private static readonly _shouldSRGBCorrect = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");
  private static readonly _viewport = new Vector4(0, 0, 1, 1);
  private static readonly _screenScaleOffset = new Vector4(1, -1, 0, 1);
  private static readonly _transparent = new Color(0, 0, 0, 0);

  private readonly _renderQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _virtualCamera = new VirtualCamera();
  private readonly _camera: OverlayCamera;
  private _layer?: OverlayLayer;

  constructor(private readonly _engine: Engine) {
    this._camera = new OverlayCamera(_engine);
  }

  render(scene: Scene, canvases: DisorderedArray<UICanvas>): void {
    const engine = this._engine;
    const { _hardwareRenderer: rhi, _renderContext: context, _macroCollection: macros } = engine;
    scene._componentsManager.sortOverlayUICanvases();
    this._camera.scene = scene;
    context.camera = this._camera as unknown as Camera;
    context.flipProjection = false;
    context.setRenderTarget(null, UIOverlayPass._viewport);
    const { z: width, w: height } = context.pixelViewport;
    const cachedTarget = this._layer?.target;
    if (cachedTarget && (cachedTarget.width > width || cachedTarget.height > height)) {
      this.releaseResources();
    }

    const wasSRGBCorrect = macros.isEnable(UIOverlayPass._shouldSRGBCorrect);
    macros.enable(UIOverlayPass._shouldSRGBCorrect);
    if (width && height) {
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        this._setCanvasView(context, ui);
        ui._prepareRender(context);
      }
      // Different canvases can append indices to the same chunk.
      engine._batcherManager.uploadBuffer();

      let layer: OverlayLayer | undefined;
      const screenHasStencil = context.stencilBits >= 8;
      const screenSamples = context.targetSamples || 1;
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        this._setCanvasView(context, ui);
        for (const element of ui._batchedRenderElements) {
          const mask = element._mask as UIMaskDraw | undefined;
          const mode = mask?.forwardPlan;
          if (mode === UIMaskPassPlan.Skip) continue;
          // Only built-in SourceOver draws can be composited on transparent black.
          // Direct draws must see every preceding group's result in the main framebuffer.
          // Multisampled receivers always blend directly with the original destination samples.
          const needsLayer = mode === UIMaskPassPlan.PreferStencil && !screenHasStencil && screenSamples === 1;
          if (needsLayer !== !!layer) {
            this._flushQueue(context);
            if (layer) {
              this._compositeLayer(scene, layer);
              layer = undefined;
            } else {
              layer = this.getLayer(width, height, screenSamples);
              context.setRenderTarget(layer.target, UIOverlayPass._viewport);
              macros.enable(Engine._outputSRGBCorrectMacro);
              rhi.clearRenderTarget(
                engine,
                CameraClearFlags.Color | CameraClearFlags.Stencil,
                UIOverlayPass._transparent
              );
            }
          }
          this._renderQueue.batchedElements.push(element);
        }
        this._flushQueue(context);
      }
      if (layer) this._compositeLayer(scene, layer);
    }
    scene._maskManager._finishMasks(context, PipelineStage.Forward);
    context.camera = null!;
    this._camera.scene = null;
    engine._renderCount++;
    if (!wasSRGBCorrect) macros.disable(UIOverlayPass._shouldSRGBCorrect);
  }

  releaseResources(onlyIfIdle = false): void {
    const layer = this._layer;
    if (!layer || (onlyIfIdle && this._engine.time.frameCount - layer.lastUsedFrame < 60)) return;
    this._layer = undefined;
    const color = layer.target.getColorTexture(0)!;
    layer.target.destroy(true);
    color.destroy(true);
    layer.material?.destroy(true);
  }

  private _flushQueue(context: RenderContext): void {
    const queue = this._renderQueue;
    if (!queue.batchedElements.length) return;
    queue.rendererUpdateFlag = ContextRendererUpdateFlag.ProjectionMatrix;
    queue.render(context, PipelineStage.Forward);
    queue.clear();
  }

  private _compositeLayer(scene: Scene, layer: OverlayLayer): void {
    const engine = this._engine;
    const { target, material } = layer;
    engine._hardwareRenderer.finishRenderTarget(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
    scene._maskManager._discardMaskStencil();
    Blitter.blitTexture(
      engine,
      target.getColorTexture(0) as Texture2D,
      null,
      0,
      UIOverlayPass._viewport,
      material,
      0,
      UIOverlayPass._screenScaleOffset
    );
  }

  getLayer(width: number, height: number, samples: number): OverlayLayer {
    const engine = this._engine;
    const cached = this._layer;
    if (cached?.target.antiAliasing === samples) {
      const target = cached.target;
      if (target.width >= width && target.height >= height) {
        cached.lastUsedFrame = engine.time.frameCount;
        return cached;
      }
      // Alternating wide and tall clips must not reallocate both renderbuffers on every draw.
      width = Math.max(width, target.width);
      height = Math.max(height, target.height);
    }
    if (cached) this.releaseResources();
    const format =
      samples === 1 ? TextureFormat.R8G8B8A8_UNorm : samples <= 4 ? TextureFormat.R8_UNorm : TextureFormat.R8G8_UNorm;
    const color = new Texture2D(engine, width, height, format, false, false);
    color.wrapModeU = color.wrapModeV = TextureWrapMode.Clamp;
    color.filterMode = TextureFilterMode.Point;
    const target = new RenderTarget(engine, width, height, color, TextureFormat.Stencil, samples);
    const material = samples === 1 ? engine._basicResources.blitMaterial.clone() : undefined;
    if (material) {
      material.shaderData.setFloat("premultipliedSourceOver", 1);
      material.isGCIgnored = true;
    }
    target.isGCIgnored = color.isGCIgnored = true;
    this._layer = { target, material, lastUsedFrame: engine.time.frameCount };
    return this._layer;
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
