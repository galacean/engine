import { Color, Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { type IHardwareRenderer, RenderBufferStoreAction } from "../renderingHardwareInterface";
import { Layer } from "../Layer";
import { RenderQueue } from "./RenderQueue";
import { PipelineStage } from "./enums/PipelineStage";
import { Blitter } from "./Blitter";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { Scene } from "../Scene";
import { VirtualCamera } from "../VirtualCamera";
import { EngineObject, Logger } from "../base";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { ColorWriteMask, RenderQueueType, ShaderData, ShaderDataGroup, ShaderMacro } from "../shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import { DisorderedArray } from "../utils/DisorderedArray";
import { IUICanvas } from "../ui/IUICanvas";
export class OverlayPass {
  private static _shouldSRGBCorrect = ShaderMacro.getByName("ENGINE_SHOULD_SRGB_CORRECT");

  private static _renderQueue: RenderQueue;
  private static _virtualCamera: VirtualCamera;
  private static _viewport: Vector4;
  private static _screenScaleOffset = new Vector4(1, -1, 0, 1);
  private static _overlayCamera: OverlayCamera;

  private static readonly _layerViewport = new Vector4();
  private static readonly _transparent = new Color(0, 0, 0, 0);
  private static readonly _maskViewProjection = new Matrix();
  private static readonly _workViewport = new Vector4();
  private static readonly _workTargets = new WeakMap<Engine, { target: RenderTarget; lastUsedFrame: number }>();
  private static _warnedXR = false;

  static render(engine: Engine, scene: Scene, uiCanvases: DisorderedArray<IUICanvas>): void {
    const { canvas, _hardwareRenderer: rhi, _renderContext: context } = engine;
    if (rhi.supportsRendering === false) return;
    const width = context.mainFrameWidth;
    const height = context.mainFrameHeight;
    if (canvas.width <= 0 || canvas.height <= 0 || width <= 0 || height <= 0) return;

    engine._macroCollection.enable(this._shouldSRGBCorrect);
    const queue = (this._renderQueue ||= new RenderQueue(RenderQueueType.Transparent));
    this._virtualCamera ||= new VirtualCamera();
    const viewport = (this._viewport ||= new Vector4(0, 0, 1, 1));
    const camera = (this._overlayCamera ||= new OverlayCamera());
    camera.engine = engine;
    camera.scene = scene;
    context.camera = camera as unknown as Camera;
    context.flipProjection = false;
    const masks = scene._maskManager;
    const stage = PipelineStage.Forward;
    try {
      context.setRenderTarget(null, viewport);
      for (let i = 0; i < uiCanvases.length; i++) {
        const canvasUI = uiCanvases.get(i);
        if (!canvasUI) continue;
        this._setCanvasView(context, canvasUI, width, height);
        canvasUI._prepareRender(context);
        engine._batcherManager.uploadBuffer();
        const elements = queue.batchedElements;
        for (const element of canvasUI._batchedRenderElements) elements.push(element);
        let first = 0;
        while (first < elements.length && !queue.needsUIStencil(stage, elements[first])) first++;
        queue.render(context, stage, undefined, 0, first);
        if (first < elements.length) {
          let last = elements.length - 1;
          while (!queue.needsUIStencil(stage, elements[last])) last--;
          if (this._cannotCopyExternalScreen(rhi, width, height)) {
            // Keep independent XR draws in order when a background copy is unavailable.
            for (let j = first; j <= last; j++) {
              const element = elements[j];
              for (let p = 0; p < element.subShader.passes.length; p++) {
                if (!queue.needsUIStencil(stage, element, p, p + 1)) {
                  queue.render(context, stage, undefined, j, j + 1, false, p, p + 1);
                } else if (queue.isSourceOver(element, stage, p, p + 1)) {
                  this._renderStencilSpan(engine, canvasUI, j, j, width, height, p, p + 1);
                } else if (!this._warnedXR) {
                  this._warnedXR = true;
                  Logger.warn(
                    "Skipping background-dependent Overlay stencil on a differently sized or multisampled XR framebuffer."
                  );
                }
              }
            }
          } else {
            this._renderStencilSpan(engine, canvasUI, first, last, width, height);
          }
          queue.render(context, stage, undefined, last + 1);
        }
        masks.clearMask(context, stage);
        context.overlayMaskViewProjection = null;
        queue.clear();
        engine._renderCount++;
      }
    } finally {
      queue.clear();
      context.overlayMaskViewProjection = null;
      context.hasStencil = false;
      context.camera = null!;
      engine._macroCollection.disable(this._shouldSRGBCorrect);
    }
  }

  private static _setCanvasView(context: RenderContext, ui: IUICanvas, width: number, height: number): void {
    const { canvas } = context.camera.engine;
    const position = ui.entity.transform.worldPosition;
    this._setView(context, position.x, position.y, canvas.width, canvas.height);
    context.updateOverlayFragCoord(canvas.width / width, canvas.height / height);
  }

  static releaseUnused(engine: Engine): void {
    const work = this._workTargets.get(engine);
    if (
      work &&
      (engine.time.frameCount - work.lastUsedFrame >= 60 ||
        work.target.width > engine._renderContext.mainFrameWidth ||
        work.target.height > engine._renderContext.mainFrameHeight)
    ) {
      this.release(engine);
    }
  }

  static release(engine: Engine): void {
    const work = this._workTargets.get(engine);
    if (!work) return;
    this._workTargets.delete(engine);
    const color = work.target.getColorTexture(0)!;
    // These private attachments have no consumers after compositing. Release both before growing the target.
    const processing = engine._processingPendingDestroys;
    engine._processingPendingDestroys = true;
    try {
      work.target.destroy(true);
      color.destroy(true);
    } finally {
      engine._processingPendingDestroys = processing;
    }
  }

  private static _getWorkTarget(engine: Engine, w: number, h: number, fbWidth: number, fbHeight: number): RenderTarget {
    const cached = this._workTargets.get(engine);
    const oldWidth = cached?.target.width ?? 0;
    const oldHeight = cached?.target.height ?? 0;
    if (cached && oldWidth >= w && oldHeight >= h && oldWidth <= fbWidth && oldHeight <= fbHeight) {
      cached.lastUsedFrame = engine.time.frameCount;
      return cached.target;
    }
    this.release(engine);
    const width = Math.min(fbWidth, Math.max(oldWidth, Math.ceil(w / 64) * 64));
    const height = Math.min(fbHeight, Math.max(oldHeight, Math.ceil(h / 64) * 64));
    const color = new Texture2D(engine, width, height, TextureFormat.R8G8B8A8_UNorm, false, false);
    color.isGCIgnored = true;
    color.wrapModeU = color.wrapModeV = TextureWrapMode.Clamp;
    color.filterMode = TextureFilterMode.Point;
    const target = new RenderTarget(engine, width, height, color, TextureFormat.Stencil, 1);
    target.isGCIgnored = true;
    this._workTargets.set(engine, { target, lastUsedFrame: engine.time.frameCount });
    return target;
  }

  private static _setView(context: RenderContext, x: number, y: number, width: number, height: number): void {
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
    this._renderQueue.rendererUpdateFlag |= ContextRendererUpdateFlag.ProjectionMatrix;
    // Camera ID is stable across subrects. Invalidate cached camera and renderer uniforms.
    context.camera.engine._renderCount++;
  }

  private static _setMaskViewProjection(context: RenderContext, offsetX: number, offsetY: number): void {
    const maskVP = this._maskViewProjection;
    maskVP.copyFrom(context.projectionMatrix);
    // Overlay mask planes are measured from the logical canvas's lower-left corner.
    maskVP.elements[12] = -1 - offsetX;
    maskVP.elements[13] = -1 - offsetY;
    context.overlayMaskViewProjection = maskVP;
  }

  private static _renderStencilSpan(
    engine: Engine,
    ui: IUICanvas,
    first: number,
    last: number,
    width: number,
    height: number,
    firstPass = 0,
    endPass = Infinity
  ): void {
    const { canvas, _hardwareRenderer: rhi, _renderContext: context } = engine;
    const queue = this._renderQueue;
    const stage = PipelineStage.Forward;
    const viewport = this._layerViewport;
    let sourceOver = true;
    for (let i = first; i <= last; i++) {
      const element = queue.batchedElements[i];
      const start = i === first ? firstPass : 0;
      const end = i === last ? Math.min(endPass, element.subShader.passes.length) : element.subShader.passes.length;
      if (!queue.isSourceOver(element, stage, start, end)) {
        sourceOver = false;
        break;
      }
    }
    const screen = rhi as typeof rhi & {
      _mainFrameBuffer?: WebGLFramebuffer;
    };
    let w = width,
      h = height;
    let x0 = 0,
      y0 = 0;
    if (sourceOver) {
      const position = ui.entity.transform.worldPosition;
      ui._getBatchBounds(first, last, viewport);
      const { x: left, y: bottom, z: right, w: top } = viewport;
      const ox = position.x - canvas.width / 2,
        oy = position.y - canvas.height / 2;
      const sx = width / canvas.width,
        sy = height / canvas.height;
      x0 = Math.max(0, Math.floor(left * sx) - 1);
      y0 = Math.max(0, Math.floor(bottom * sy) - 1);
      const x1 = Math.min(width, Math.ceil(right * sx) + 1);
      const y1 = Math.min(height, Math.ceil(top * sy) + 1);
      w = x1 - x0;
      h = y1 - y0;
      if (w <= 0 || h <= 0) return;
      if (w === width && h === height) {
        viewport.copyFrom(this._viewport);
      } else {
        this._setView(context, ox + (x0 + x1) / (2 * sx), oy + (y0 + y1) / (2 * sy), w / sx, h / sy);
        viewport.set(x0 / width, (height - y1) / height, w / width, h / height);
      }
    } else {
      viewport.copyFrom(this._viewport);
    }

    const target = this._getWorkTarget(engine, w, h, width, height);
    const u = w / target.width,
      v = h / target.height;
    this._workViewport.set(0, (target.height - h) / target.height, u, v);
    this._screenScaleOffset.set(u, -v, 0, v);
    const color = target.getColorTexture(0) as Texture2D;
    const masks = context.camera.scene!._maskManager;
    try {
      if (!sourceOver) rhi.copyRenderTargetToSubTexture(null, color, this._viewport);
      context.setRenderTarget(target, this._workViewport);
      context.updateOverlayFragCoord(canvas.width / width, canvas.height / height, x0, y0);
      engine._macroCollection.enable(Engine._outputSRGBCorrectMacro);
      const clearFlags = sourceOver ? CameraClearFlags.Color | CameraClearFlags.Stencil : CameraClearFlags.Stencil;
      rhi.clearRenderTarget(engine, clearFlags, this._transparent);
      if (!sourceOver && !screen._mainFrameBuffer && rhi.gl?.getContextAttributes()?.alpha === false) {
        context.colorWriteMask = ColorWriteMask.All & ~ColorWriteMask.Alpha;
      }
      queue.rendererUpdateFlag |= ContextRendererUpdateFlag.ProjectionMatrix;
      this._setMaskViewProjection(context, (2 * x0) / w, (2 * y0) / h);
      queue.render(context, stage, undefined, first, last + 1, true, firstPass, endPass);
      rhi.finishRenderTarget(target, RenderBufferStoreAction.Store, RenderBufferStoreAction.Discard);
      context.colorWriteMask = ColorWriteMask.All;
      Blitter.blitTexture(
        engine,
        color,
        null,
        0,
        viewport,
        sourceOver ? engine._basicResources.overlayBlitMaterial : null,
        0,
        this._screenScaleOffset
      );
    } finally {
      masks.resetUIMasks();
      context.overlayMaskViewProjection = null;
      context.colorWriteMask = ColorWriteMask.All;
      context.setRenderTarget(null, this._viewport);
      this._setCanvasView(context, ui, width, height);
    }
  }

  private static _cannotCopyExternalScreen(rhi: IHardwareRenderer, width: number, height: number): boolean {
    const { gl, _mainFrameBuffer } = rhi as IHardwareRenderer & { _mainFrameBuffer?: WebGLFramebuffer };
    return (
      !!_mainFrameBuffer &&
      (width !== gl?.drawingBufferWidth || height !== gl?.drawingBufferHeight || gl.getParameter(gl.SAMPLES) > 0)
    );
  }
}

class OverlayCamera {
  // @ts-ignore
  instanceId: number = ++EngineObject._instanceIdCounter;
  engine: Engine;
  scene: Scene;
  shaderData: ShaderData = new ShaderData(ShaderDataGroup.Camera);
  enableFrustumCulling = true;
  cullingMask: Layer = Layer.Everything;
  _globalShaderMacro: ShaderMacroCollection = new ShaderMacroCollection();

  constructor() {
    this._globalShaderMacro.enable(ShaderMacro.getByName("CAMERA_UI_OVERLAY"));
  }
}
