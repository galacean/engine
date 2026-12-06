import { BasicResources } from "../BasicResources";
import type { SpriteMask } from "../2d";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { SpriteMaskLayer } from "../enums/SpriteMaskLayer";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { DisorderedArray } from "../utils/DisorderedArray";
import type { MaskDrawState, StencilMask } from "./MaskManager";
import type { RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import { RenderQueue } from "./RenderQueue";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";

/**
 * Built-in Stencil mask handler for SpriteMask layer counting.
 * @internal
 */
export class SpriteMaskHandler implements StencilMask {
  private static _incrementQueue: RenderQueue;
  private static _decrementQueue: RenderQueue;

  private static _getIncrementQueue(): RenderQueue {
    return (this._incrementQueue ||= new RenderQueue(RenderQueueType.Transparent));
  }

  private static _getDecrementQueue(): RenderQueue {
    return (this._decrementQueue ||= new RenderQueue(RenderQueueType.Transparent));
  }

  private _preMaskLayer = SpriteMaskLayer.Nothing;
  private _allSpriteMasks = new DisorderedArray<SpriteMask>();
  private readonly _state: MaskDrawState = {};

  add(mask: SpriteMask): void {
    mask._maskIndex = this._allSpriteMasks.length;
    this._allSpriteMasks.add(mask);
  }

  remove(mask: SpriteMask): void {
    const replaced = this._allSpriteMasks.deleteByIndex(mask._maskIndex);
    replaced && (replaced._maskIndex = mask._maskIndex);
    mask._maskIndex = -1;
  }

  prepare(context: RenderContext, stage: string, element: RenderElement): MaskDrawState {
    this._drawMask(context, stage, element.maskLayer);
    this._state.renderStates = BasicResources.getMaskInteractionRenderStates(element.maskInteraction);
    return this._state;
  }

  clear(context: RenderContext, stage: string): void {
    const preMaskLayer = this._preMaskLayer;
    if (preMaskLayer === SpriteMaskLayer.Nothing) return;

    if (context.stencilAttachment._hasStencilWritten) {
      const decrementMaskQueue = SpriteMaskHandler._getDecrementQueue();
      const masks = this._allSpriteMasks;
      for (let i = 0, n = masks.length; i < n; i++) {
        const mask = masks.get(i);
        if (mask.influenceLayers & preMaskLayer) {
          this._queueSpriteMask(mask, decrementMaskQueue);
        }
      }

      const batcherManager = context.camera.engine._batcherManager;
      decrementMaskQueue.batch(batcherManager);
      batcherManager.primitiveChunkManagerMask.uploadBuffer();
      decrementMaskQueue.render(context, stage, RenderQueueMaskType.Decrement);
      decrementMaskQueue.clear();
    } else {
      const engine = context.camera.engine;
      engine._hardwareRenderer.clearRenderTarget(engine, CameraClearFlags.Stencil, null);
    }

    this._preMaskLayer = SpriteMaskLayer.Nothing;
  }

  reset(): void {
    this._preMaskLayer = SpriteMaskLayer.Nothing;
  }

  destroy(): void {
    const allSpriteMasks = this._allSpriteMasks;
    allSpriteMasks.length = 0;
    allSpriteMasks.garbageCollection();
    this.reset();
  }

  private _drawMask(context: RenderContext, stage: string, maskLayer: SpriteMaskLayer): void {
    const incrementMaskQueue = SpriteMaskHandler._getIncrementQueue();
    const decrementMaskQueue = SpriteMaskHandler._getDecrementQueue();

    this._buildMaskRenderElement(maskLayer, incrementMaskQueue, decrementMaskQueue);

    const batcherManager = context.camera.engine._batcherManager;
    incrementMaskQueue.batch(batcherManager);
    batcherManager.primitiveChunkManagerMask.uploadBuffer();
    incrementMaskQueue.render(context, stage, RenderQueueMaskType.Increment);
    incrementMaskQueue.clear();
    decrementMaskQueue.batch(batcherManager);
    batcherManager.primitiveChunkManagerMask.uploadBuffer();
    decrementMaskQueue.render(context, stage, RenderQueueMaskType.Decrement);
    decrementMaskQueue.clear();
  }

  private _queueSpriteMask(mask: SpriteMask, queue: RenderQueue): void {
    // SpriteMask keeps its element across frames, even when _render skips an empty mask.
    const element = mask._renderElement;
    if (element.component && mask.sprite?.texture && mask.width && mask.height && mask.getMaterial()) {
      // Each layer transition batches a different subset into the shared mask index buffer.
      element._isBatched = false;
      queue.pushRenderElement(element);
    }
  }

  private _buildMaskRenderElement(
    curMaskLayer: SpriteMaskLayer,
    incrementMaskQueue: RenderQueue,
    decrementMaskQueue: RenderQueue
  ): void {
    const preMaskLayer = this._preMaskLayer;
    if (preMaskLayer !== curMaskLayer) {
      const masks = this._allSpriteMasks;
      const commonLayer = preMaskLayer & curMaskLayer;
      const reduceLayer = preMaskLayer & ~curMaskLayer;
      const maskElements = masks._elements;
      for (let i = 0, n = masks.length; i < n; i++) {
        const mask = maskElements[i];
        const influenceLayers = mask.influenceLayers;

        if (influenceLayers & commonLayer) {
          continue;
        }

        if (influenceLayers & curMaskLayer) {
          this._queueSpriteMask(mask, incrementMaskQueue);
        } else if (influenceLayers & reduceLayer) {
          this._queueSpriteMask(mask, decrementMaskQueue);
        }
      }
      this._preMaskLayer = curMaskLayer;
    }
  }
}
