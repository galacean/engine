import { CameraClearFlags } from "../../enums/CameraClearFlags";
import { SpriteMaskLayer } from "../../enums/SpriteMaskLayer";
import {
  type MaskOverrides,
  type MaskHandler,
  maskWriteStates,
  registerMaskHandler
} from "../../RenderPipeline/MaskManager";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import { RenderQueue } from "../../RenderPipeline/RenderQueue";
import { MaskType } from "../../RenderPipeline/enums/MaskType";
import { PipelineStage } from "../../RenderPipeline/enums/PipelineStage";
import type { ShaderPass } from "../../shader/ShaderPass";
import { CompareFunction } from "../../shader/enums/CompareFunction";
import { RenderQueueType } from "../../shader/enums/RenderQueueType";
import { RenderStateElementKey as Key, type RenderStateElementMap } from "../../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../../shader/enums/StencilOperation";
import { SpriteMaskInteraction } from "../enums/SpriteMaskInteraction";
import type { SpriteMask } from "./SpriteMask";
import type { SpriteRenderer } from "./SpriteRenderer";
import type { TextRenderer } from "../text/TextRenderer";

/** @internal Maintains the overlap count for the active SpriteMask layers. */
export class SpriteMaskHandler implements MaskHandler {
  private static readonly _inside = SpriteMaskHandler._createReadStates(CompareFunction.LessEqual);
  private static readonly _outside = SpriteMaskHandler._createReadStates(CompareFunction.Greater);
  private static readonly _increment = maskWriteStates(StencilOperation.IncrementSaturate);
  private static readonly _decrement = maskWriteStates(StencilOperation.DecrementSaturate);

  private static _createReadStates(compare: CompareFunction): Readonly<RenderStateElementMap> {
    return {
      [Key.StencilStateEnabled]: true,
      [Key.StencilStateWriteMask]: 0,
      [Key.StencilStateReferenceValue]: 1,
      [Key.StencilStateCompareFunctionFront]: compare,
      [Key.StencilStateCompareFunctionBack]: compare
    };
  }

  readonly masks = new Set<SpriteMask>();
  private readonly _incrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _decrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private _preMaskLayer = SpriteMaskLayer.Nothing;

  prepare(context: RenderContext, element: RenderElement, _pass: ShaderPass, out: MaskOverrides): boolean {
    if (!context.hasStencil) return true;
    const inside =
      (element.component as SpriteRenderer | TextRenderer).maskInteraction === SpriteMaskInteraction.VisibleInsideMask;
    out.customRenderStates = inside ? SpriteMaskHandler._inside : SpriteMaskHandler._outside;
    return true;
  }

  drawMask(context: RenderContext, element: RenderElement): void {
    this._setLayer(context, (element.component as SpriteRenderer | TextRenderer).maskLayer);
  }

  exit(context: RenderContext): void {
    if (context.canClearStencil) {
      const { engine } = context.camera;
      engine._hardwareRenderer.clearRenderTarget(engine, CameraClearFlags.Stencil, null);
      this.discard();
    } else {
      this._setLayer(context, SpriteMaskLayer.Nothing);
    }
  }

  discard(): void {
    this._preMaskLayer = SpriteMaskLayer.Nothing;
  }

  private _setLayer(context: RenderContext, layer: SpriteMaskLayer): void {
    const previous = this._preMaskLayer;
    if (previous === layer) return;
    for (const mask of this.masks) {
      const wasVisible = !!(mask.influenceLayers & previous);
      const visible = !!(mask.influenceLayers & layer);
      if (visible === wasVisible) continue;
      this._queueMask(mask, visible ? this._incrementQueue : this._decrementQueue);
    }
    this._drawQueue(context, this._incrementQueue, SpriteMaskHandler._increment);
    this._drawQueue(context, this._decrementQueue, SpriteMaskHandler._decrement);
    this._preMaskLayer = layer;
  }

  private _queueMask(mask: SpriteMask, queue: RenderQueue): void {
    // SpriteMask retains its element across frames, even when _render skips an empty mask.
    const element = mask._renderElement;
    if (element.component && mask.sprite?.texture && mask.width && mask.height && mask.getMaterial()) {
      element._isBatched = false;
      queue.pushRenderElement(element);
    }
  }

  private _drawQueue(context: RenderContext, queue: RenderQueue, customRenderStates: RenderStateElementMap): void {
    if (!queue.elements.length) return;
    const batcher = context.camera.engine._batcherManager;
    queue.batch(batcher);
    batcher.primitiveChunkManagerMask.uploadBuffer();
    queue.render(context, PipelineStage.Forward, customRenderStates);
    queue.clear();
  }
}

registerMaskHandler(MaskType.Sprite, () => new SpriteMaskHandler());
