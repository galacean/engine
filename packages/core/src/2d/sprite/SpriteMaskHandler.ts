import type { RenderStateElementMap } from "../../shader/enums/RenderStateElementKey";
import { maskReadStates, maskWriteStates } from "../../RenderPipeline/MaskRenderStates";
import { SpriteMaskLayer } from "../../enums/SpriteMaskLayer";
import type { MaskDrawState, MaskHandler } from "../../RenderPipeline/MaskManager";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import { RenderQueue } from "../../RenderPipeline/RenderQueue";
import { CompareFunction } from "../../shader/enums/CompareFunction";
import { RenderQueueType } from "../../shader/enums/RenderQueueType";
import { StencilOperation } from "../../shader/enums/StencilOperation";
import { SpriteMaskInteraction } from "../enums/SpriteMaskInteraction";
import type { SpriteMask } from "./SpriteMask";
import type { SpriteRenderer } from "./SpriteRenderer";
import type { TextRenderer } from "../text/TextRenderer";

/** @internal Maintains the overlap count for the active SpriteMask layers. */
export class SpriteMaskHandler implements MaskHandler {
  private static readonly _inside: MaskDrawState = { stencilStates: maskReadStates(CompareFunction.LessEqual, 1) };
  private static readonly _outside: MaskDrawState = { stencilStates: maskReadStates(CompareFunction.Greater, 1) };
  private static readonly _increment = maskWriteStates(StencilOperation.IncrementSaturate);
  private static readonly _decrement = maskWriteStates(StencilOperation.DecrementSaturate);

  private readonly _incrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _decrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private _preMaskLayer = SpriteMaskLayer.Nothing;
  readonly masks = new Set<SpriteMask>();

  prepare(_context: RenderContext, element: RenderElement): MaskDrawState {
    const inside =
      (element.component as SpriteRenderer | TextRenderer).maskInteraction === SpriteMaskInteraction.VisibleInsideMask;
    return inside ? SpriteMaskHandler._inside : SpriteMaskHandler._outside;
  }

  drawStencil(context: RenderContext, stage: string, element: RenderElement): void {
    this._setLayer(context, stage, (element.component as SpriteRenderer | TextRenderer).maskLayer);
  }

  clearStencil(context: RenderContext, stage: string): void {
    this._setLayer(context, stage, SpriteMaskLayer.Nothing);
  }

  resetStencil(): void {
    this._preMaskLayer = SpriteMaskLayer.Nothing;
  }

  private _setLayer(context: RenderContext, stage: string, layer: SpriteMaskLayer): void {
    const previous = this._preMaskLayer;
    if (previous === layer) return;
    for (const mask of this.masks) {
      const wasVisible = !!(mask.influenceLayers & previous);
      const visible = !!(mask.influenceLayers & layer);
      if (visible === wasVisible) continue;
      this._queueMask(mask, visible ? this._incrementQueue : this._decrementQueue);
    }
    this._drawQueue(context, stage, this._incrementQueue, SpriteMaskHandler._increment);
    this._drawQueue(context, stage, this._decrementQueue, SpriteMaskHandler._decrement);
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

  private _drawQueue(context: RenderContext, stage: string, queue: RenderQueue, states: RenderStateElementMap): void {
    if (!queue.elements.length) return;
    const batcher = context.camera.engine._batcherManager;
    queue.batch(batcher);
    batcher.primitiveChunkManagerMask.uploadBuffer();
    queue.render(context, stage, states);
    queue.clear();
  }
}
