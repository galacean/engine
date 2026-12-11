import type { RenderStateElementMap } from "../../shader/enums/RenderStateElementKey";
import { SpriteMaskLayer } from "../../enums/SpriteMaskLayer";
import type { MaskDrawState, MaskHandler } from "../../RenderPipeline/MaskManager";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import { RenderQueue } from "../../RenderPipeline/RenderQueue";
import { ColorWriteMask } from "../../shader/enums/ColorWriteMask";
import { CompareFunction } from "../../shader/enums/CompareFunction";
import { CullMode } from "../../shader/enums/CullMode";
import { RenderQueueType } from "../../shader/enums/RenderQueueType";
import { RenderStateElementKey as Key } from "../../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../../shader/enums/StencilOperation";
import { DisorderedArray } from "../../utils/DisorderedArray";
import { SpriteMaskInteraction } from "../enums/SpriteMaskInteraction";
import type { SpriteMask } from "./SpriteMask";
import type { SpriteMaskReceiver } from "./SpriteMaskReceiver";

function readState(compare: CompareFunction): RenderStateElementMap {
  return {
    [Key.StencilStateEnabled]: true,
    [Key.StencilStateWriteMask]: 0,
    [Key.StencilStateReferenceValue]: 1,
    [Key.StencilStateCompareFunctionFront]: compare,
    [Key.StencilStateCompareFunctionBack]: compare
  };
}

function counterState(operation: StencilOperation): RenderStateElementMap {
  return {
    [Key.StencilStateEnabled]: true,
    [Key.StencilStatePassOperationFront]: operation,
    [Key.StencilStatePassOperationBack]: operation,
    [Key.StencilStateCompareFunctionFront]: CompareFunction.Always,
    [Key.StencilStateCompareFunctionBack]: CompareFunction.Always,
    [Key.StencilStateFailOperationFront]: StencilOperation.Keep,
    [Key.StencilStateFailOperationBack]: StencilOperation.Keep,
    [Key.StencilStateZFailOperationFront]: StencilOperation.Keep,
    [Key.StencilStateZFailOperationBack]: StencilOperation.Keep,
    [Key.BlendStateColorWriteMask0]: ColorWriteMask.None,
    [Key.DepthStateEnabled]: false,
    [Key.RasterStateCullMode]: CullMode.Off
  };
}

/** @internal Accumulates registered SpriteMasks using the existing 8-bit stencil counter. */
export class SpriteMaskHandler implements MaskHandler {
  private static readonly _inside = readState(CompareFunction.LessEqual);
  private static readonly _outside = readState(CompareFunction.Greater);
  private static readonly _increment = counterState(StencilOperation.IncrementSaturate);
  private static readonly _decrement = counterState(StencilOperation.DecrementSaturate);

  private readonly _incrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _decrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private _preMaskLayer = SpriteMaskLayer.Nothing;
  private readonly _allSpriteMasks = new DisorderedArray<SpriteMask>();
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

  prepare(context: RenderContext, element: RenderElement): MaskDrawState {
    const renderer = element.component as SpriteMaskReceiver;
    this._state.stencilBits = context.hasStencil ? 0xff : 0;
    this._state.renderStates =
      renderer.maskInteraction === SpriteMaskInteraction.VisibleInsideMask
        ? SpriteMaskHandler._inside
        : SpriteMaskHandler._outside;
    return this._state;
  }

  clearStencil(context: RenderContext, stage: string): void {
    const preMaskLayer = this._preMaskLayer;
    if (preMaskLayer === SpriteMaskLayer.Nothing) return;

    const decrementMaskQueue = this._decrementQueue;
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
    decrementMaskQueue.render(context, stage, SpriteMaskHandler._decrement);
    decrementMaskQueue.clear();

    this._preMaskLayer = SpriteMaskLayer.Nothing;
  }

  resetStencil(): void {
    this._preMaskLayer = SpriteMaskLayer.Nothing;
  }

  destroy(): void {
    const allSpriteMasks = this._allSpriteMasks;
    allSpriteMasks.length = 0;
    allSpriteMasks.garbageCollection();
    this.resetStencil();
  }

  drawStencil(context: RenderContext, stage: string, element: RenderElement): void {
    const { maskLayer } = element.component as SpriteMaskReceiver;
    const incrementMaskQueue = this._incrementQueue;
    const decrementMaskQueue = this._decrementQueue;

    this._buildMaskRenderElement(maskLayer, incrementMaskQueue, decrementMaskQueue);

    const batcherManager = context.camera.engine._batcherManager;
    incrementMaskQueue.batch(batcherManager);
    batcherManager.primitiveChunkManagerMask.uploadBuffer();
    incrementMaskQueue.render(context, stage, SpriteMaskHandler._increment);
    incrementMaskQueue.clear();
    decrementMaskQueue.batch(batcherManager);
    batcherManager.primitiveChunkManagerMask.uploadBuffer();
    decrementMaskQueue.render(context, stage, SpriteMaskHandler._decrement);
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
