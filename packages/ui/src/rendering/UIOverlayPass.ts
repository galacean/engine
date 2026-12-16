import {
  Blitter,
  CameraClearFlags,
  Color,
  ContextRendererUpdateFlag,
  Engine,
  EngineObject,
  GLCapabilityType,
  Layer,
  MaskType,
  Material,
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
  Vector2,
  Vector4,
  VirtualCamera
} from "@galacean/engine";
import type { Camera, DisorderedArray, RenderElement, Scene } from "@galacean/engine";
import type { UICanvas } from "../component/UICanvas";
import type { UIMaskChain } from "../component/advanced/mask/UIMaskChain";
import type { UIMaskHandler } from "../component/advanced/mask/UIMaskHandler";
import { getForwardMaskPlan, type UIMaskDraw, UIMaskPassPlan } from "../component/advanced/mask/UIMaskPassPlan";

type RenderContext = Engine["_renderContext"];
interface OverlayLayer {
  target: RenderTarget;
  material?: Material;
  lastUsedFrame: number;
}

export class UIOverlayPass {
  private static readonly _shouldSRGBCorrect = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");
  private static readonly _viewport = new Vector4(0, 0, 1, 1);
  private static readonly _transparent = new Color(0, 0, 0, 0);

  private readonly _renderQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _virtualCamera = new VirtualCamera();
  private readonly _camera: OverlayCamera;
  private _layer?: OverlayLayer;
  private readonly _tiles = new Set<UIMaskChain>();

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
      const screenSamples = context.targetSamples || 1;
      const composite = context.stencilBits < 8 && screenSamples === 1;
      const multisample =
        !context.hasStencil && screenSamples > 1 && screenSamples <= 8 && rhi.canIUse(GLCapabilityType.sampleVariables);
      for (let i = 0; i < canvases.length; i++) {
        const ui = canvases.get(i);
        this._setCanvasView(context, ui);
        const elements = ui._batchedRenderElements;
        let clipDistance = false;
        for (let j = 0; j < elements.length; j++) {
          const element = elements[j];
          let mode = getForwardMaskPlan(element);
          if (mode === UIMaskPassPlan.PreferStencil && !composite && !multisample) {
            const draw = element._mask as UIMaskDraw;
            element._mask = draw.clip.forForward(UIMaskPassPlan.Extended);
            mode = UIMaskPassPlan.Extended;
          } else if (mode === UIMaskPassPlan.PreferStencil && multisample) {
            this._flushQueue(context, clipDistance);
            this._prepareSamples(context, elements, j, scene._maskManager.getMaskHandler(MaskType.UI) as UIMaskHandler);
            mode = getForwardMaskPlan(element);
          }
          if (mode === UIMaskPassPlan.Skip) continue;
          // Only built-in SourceOver draws can be composited on transparent black.
          // Direct draws must see every preceding group's result in the main framebuffer.
          // Multisampled receivers always blend directly with the original destination samples.
          const needsLayer = composite && mode === UIMaskPassPlan.PreferStencil;
          const needsClip = mode === UIMaskPassPlan.ClipPair;
          if (needsLayer !== !!layer || needsClip !== clipDistance) {
            this._flushQueue(context, clipDistance);
            clipDistance = needsClip;
            if (layer) {
              this._compositeLayer(scene, layer);
              layer = undefined;
            } else if (needsLayer) {
              layer = this._getLayer(width, height, 1);
              this._beginLayer(context, layer.target);
              scene._maskManager.canClearStencil = true;
              macros.enable(Engine._outputSRGBCorrectMacro);
            }
          }
          this._renderQueue.batchedElements.push(element);
        }
        this._flushQueue(context, clipDistance);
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

  private _flushQueue(context: RenderContext, clipDistance: boolean): void {
    const queue = this._renderQueue;
    if (!queue.batchedElements.length) return;
    queue.rendererUpdateFlag = ContextRendererUpdateFlag.ProjectionMatrix;
    const rhi = this._engine._hardwareRenderer;
    if (clipDistance) rhi.setClipDistanceEnabled!(true);
    try {
      queue.render(context, PipelineStage.Forward);
    } finally {
      if (clipDistance) rhi.setClipDistanceEnabled!(false);
      queue.clear();
    }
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

  private _compositeLayer(scene: Scene, layer: OverlayLayer): void {
    const engine = this._engine;
    const { target, material } = layer;
    engine._hardwareRenderer.finishRenderTarget(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
    scene._maskManager._discardMaskStencil();
    Blitter.blitTexture(engine, target.getColorTexture(0) as Texture2D, null, 0, UIOverlayPass._viewport, material, 2);
  }

  /** Prepare a contiguous run of visible batches within one screen-sized coverage atlas. */
  private _prepareSamples(
    context: RenderContext,
    elements: RenderElement[],
    start: number,
    handler: UIMaskHandler
  ): void {
    const engine = this._engine;
    const rhi = engine._hardwareRenderer;
    const clipDistance = rhi.canIUse(GLCapabilityType.clipCullDistance);
    const { z: width, w: height } = context.pixelViewport;
    const sx = width / engine.canvas.width,
      sy = height / engine.canvas.height;
    const tiles = this._tiles;
    let x = 0,
      y = 0,
      usedWidth = 0,
      usedHeight = 0;
    let previous: UIMaskDraw | undefined;
    for (let i = start; i < elements.length; i++) {
      const element = elements[i];
      const mask = element._mask as UIMaskDraw | undefined;
      if (mask?.forwardPlan !== UIMaskPassPlan.PreferStencil) continue;
      const clip = mask.clip;
      if (previous?.clip === clip) {
        element._mask = previous;
        continue;
      }
      const mode = handler.selectSamplePlan(clip, clipDistance, 2 / sx, 2 / sy);
      if (mode === UIMaskPassPlan.Coverage && !tiles.has(clip)) {
        const b = clip.receiverBounds!;
        const left = Math.max(0, Math.floor(b.x * sx) - 1),
          bottom = Math.max(0, Math.floor(b.y * sy) - 1);
        const w = Math.max(1, Math.min(width, Math.ceil(b.z * sx) + 1) - left);
        const h = Math.max(1, Math.min(height, Math.ceil(b.w * sy) + 1) - bottom);
        if (x + w > width) {
          x = 0;
          y = usedHeight;
        }
        if (y + h > height) break;
        (clip.sampleRect ??= new Vector4()).set(left, bottom, w, h);
        (clip.sampleOffset ??= new Vector2()).set(x - left, y - bottom);
        tiles.add(clip);
        x += w;
        usedWidth = Math.max(usedWidth, x);
        usedHeight = Math.max(usedHeight, y + h);
      }
      element._mask = previous = clip.forForward(mode);
    }
    if (!tiles.size) return;
    const samples = context.targetSamples;
    const { target } = this._getLayer(usedWidth, usedHeight, samples);
    try {
      // Drivers can round the sample count up for a particular color format.
      if (target._platformRenderTarget.samples !== samples) return handler.bindCoverage(null);
      this._beginLayer(context, target);
      for (const clip of tiles) {
        // Integer translation preserves screen sample positions.
        const r = clip.sampleRect!,
          offset = clip.sampleOffset!;
        context.pixelViewport.set(offset.x, offset.y, width, height);
        rhi.viewport(offset.x, offset.y, width, height);
        rhi.scissor(offset.x + r.x, offset.y + r.y, r.z, r.w);
        handler.drawCoverage(context, clip, samples);
      }
      rhi.finishRenderTarget(target, RenderBufferStoreAction.Resolve, RenderBufferStoreAction.Discard);
      handler.bindCoverage(target.getColorTexture(0)!);
    } finally {
      tiles.clear();
      context.setRenderTarget(null, UIOverlayPass._viewport);
    }
  }

  private _getLayer(width: number, height: number, samples: number): OverlayLayer {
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
    const material = samples === 1 ? new Material(engine, Engine._builtinShaders.uiMaskStencil) : undefined;
    if (material) material.isGCIgnored = true;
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
