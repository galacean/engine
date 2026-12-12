import { RenderStateElementKey as Key, type RenderStateElementMap } from "../../shader/enums/RenderStateElementKey";
import { maskReadStates, maskWriteStates } from "../../RenderPipeline/MaskRenderStates";
import { SpriteMaskLayer } from "../../enums/SpriteMaskLayer";
import type { MaskDrawState, MaskHandler } from "../../RenderPipeline/MaskManager";
import { RenderContext } from "../../RenderPipeline/RenderContext";
import type { ShaderMacroCollection } from "../../shader/ShaderMacroCollection";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import { RenderQueue } from "../../RenderPipeline/RenderQueue";
import { CompareFunction } from "../../shader/enums/CompareFunction";
import { RenderQueueType } from "../../shader/enums/RenderQueueType";
import { StencilOperation } from "../../shader/enums/StencilOperation";
import { SpriteMaskInteraction } from "../enums/SpriteMaskInteraction";
import { SpriteMaskCoverage } from "./SpriteMaskCoverage";
import type { SpriteMask } from "./SpriteMask";
import type { SpriteMaskReceiver } from "./SpriteMaskReceiver";

/** @internal Accumulates registered SpriteMasks using the existing 8-bit stencil counter. */
export class SpriteMaskHandler implements MaskHandler {
  private static readonly _inside = maskReadStates(CompareFunction.LessEqual, 1);
  private static readonly _outside = maskReadStates(CompareFunction.Greater, 1);
  private static readonly _increment = maskWriteStates(StencilOperation.IncrementSaturate);
  private static readonly _decrement = maskWriteStates(StencilOperation.DecrementSaturate);

  private readonly _incrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _decrementQueue = new RenderQueue(RenderQueueType.Transparent);
  private readonly _unionRead = maskReadStates(CompareFunction.Equal, 0, 0);
  private readonly _unionWrite = maskWriteStates(StencilOperation.Replace);
  private _unionBit = 0;
  private _coverage?: SpriteMaskCoverage;
  private _preMaskLayer = SpriteMaskLayer.Nothing;
  readonly masks = new Set<SpriteMask>();
  private readonly _state: MaskDrawState = {};

  prepare(
    context: RenderContext,
    element: RenderElement,
    passIndex: number,
    available: number,
    macros: ShaderMacroCollection
  ): MaskDrawState | false {
    const inside =
      (element.component as SpriteMaskReceiver).maskInteraction === SpriteMaskInteraction.VisibleInsideMask;
    if (!available && context.hasStencil) {
      const layer = (element.component as SpriteMaskReceiver).maskLayer;
      if (!layer || !this.masks.size) return inside ? false : SpriteMaskCoverage.unmasked;
      const stage = element.subShader.passes[passIndex].getTagValue(RenderContext.pipelineStageKey) as string;
      const coverage = (this._coverage ??= new SpriteMaskCoverage(context.camera.engine));
      return coverage.prepare(context, element.subShader.passes[passIndex], macros, stage, layer, inside, () =>
        this._drawUnion(context, stage, layer, SpriteMaskCoverage.writeStates)
      );
    }
    if (available && available !== 0xff) {
      const bit = available & -available;
      this._unionRead[Key.StencilStateMask] = bit;
      this._unionRead[Key.StencilStateReferenceValue] = inside ? bit : 0;
      this._state.stencilBits = bit;
      this._state.renderStates = this._unionRead;
    } else {
      this._state.stencilBits = context.hasStencil ? 0xff : 0;
      this._state.renderStates = inside ? SpriteMaskHandler._inside : SpriteMaskHandler._outside;
    }
    return this._state;
  }

  drawStencil(context: RenderContext, stage: string, element: RenderElement, bits: number): void {
    const layer = (element.component as SpriteMaskReceiver).maskLayer;
    if (this._preMaskLayer === layer) return;
    if (bits === 0xff) {
      this._setLayer(context, stage, layer);
    } else {
      this._clearUnion(context);
      this._unionBit = bits;
      this._unionWrite[Key.StencilStateReferenceValue] = this._unionWrite[Key.StencilStateWriteMask] = bits;
      this._drawUnion(context, stage, layer, this._unionWrite);
      this._preMaskLayer = layer;
    }
  }

  clearStencil(context: RenderContext, stage: string): void {
    if (this._unionBit) {
      this._clearUnion(context);
      this.resetStencil();
    } else {
      this._setLayer(context, stage, SpriteMaskLayer.Nothing);
    }
  }

  resetStencil(): void {
    this._preMaskLayer = SpriteMaskLayer.Nothing;
    this._unionBit = 0;
  }

  endView(): void {
    this._coverage?.release();
  }

  destroy(): void {
    this._coverage?.destroy();
  }

  private _drawUnion(
    context: RenderContext,
    stage: string,
    layer: SpriteMaskLayer,
    states: RenderStateElementMap
  ): void {
    for (const mask of this.masks) {
      if (mask.influenceLayers & layer) this._queueMask(mask, this._incrementQueue);
    }
    this._drawQueue(context, stage, this._incrementQueue, states);
  }

  private _clearUnion(context: RenderContext): void {
    const bit = this._unionBit;
    if (!bit) return;
    const engine = context.camera.engine;
    const gl = engine._hardwareRenderer.gl;
    gl.stencilMask(bit);
    engine._lastRenderState.stencilState.writeMask = bit;
    gl.clear(gl.STENCIL_BUFFER_BIT);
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
