import { BasicResources, RenderStateElementMap } from "../BasicResources";
import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import type { RenderElement } from "./RenderElement";
import type { SpriteMask } from "../2d";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { SpriteMaskLayer } from "../enums/SpriteMaskLayer";
import { CompareFunction, type ShaderData, type ShaderMacro } from "../shader";
import type { ShaderPass } from "../shader";
import type { StencilState } from "../shader/state/StencilState";
import { RenderStateElementKey as Key } from "../shader/enums/RenderStateElementKey";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { StencilOperation } from "../shader/enums/StencilOperation";
import { DisorderedArray } from "../utils/DisorderedArray";
import { RenderContext } from "./RenderContext";
import { RenderQueue } from "./RenderQueue";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";

/** @internal Mask dependency supplied by the producer of a render element. */
export interface RenderMask {
  readonly id: number;
  getPass(passIndex: number): MaskPass | false | undefined;
}

/** @internal Preparation for the mask used by the selected Shader Pass. */
export interface MaskPass {
  readonly stencil?: StencilMask;
  prepare(context: RenderContext, element: RenderElement): MaskDrawState | false;
}

/** @internal Temporary Stencil state installed by a mask implementation. */
export interface StencilMask {
  clear(context: RenderContext): void;
  reset(): void;
}

/** @internal Consumed immediately by the current draw. */
export interface MaskDrawState {
  renderStates?: RenderStateElementMap;
  shaderData?: ShaderData;
  renderStateData?: ShaderData;
  shaderMacro?: ShaderMacro;
  releaseShaderData?: () => void;
}

/**
 * @internal
 */
export class MaskManager {
  private static _maskIncrementRenderQueue: RenderQueue;
  private static _maskDecrementRenderQueue: RenderQueue;

  static getMaskIncrementRenderQueue(): RenderQueue {
    return (MaskManager._maskIncrementRenderQueue ||= new RenderQueue(RenderQueueType.Transparent));
  }

  static getMaskDecrementRenderQueue(): RenderQueue {
    return (MaskManager._maskDecrementRenderQueue ||= new RenderQueue(RenderQueueType.Transparent));
  }

  private _preMaskLayer = SpriteMaskLayer.Nothing;
  private _allSpriteMasks = new DisorderedArray<SpriteMask>();
  private readonly _drawState: MaskDrawState = {};
  private _activeStencil?: StencilMask;
  private _releaseMaskShaderData?: () => void;

  addSpriteMask(mask: SpriteMask): void {
    mask._maskIndex = this._allSpriteMasks.length;
    this._allSpriteMasks.add(mask);
  }

  removeSpriteMask(mask: SpriteMask): void {
    const replaced = this._allSpriteMasks.deleteByIndex(mask._maskIndex);
    replaced && (replaced._maskIndex = mask._maskIndex);
    mask._maskIndex = -1;
  }

  /** Prepare masking after the queue selects the Shader Pass and before it binds its program. */
  _prepareMask(
    context: RenderContext,
    stage: string,
    element: RenderElement,
    pass: ShaderPass,
    passIndex: number,
    maskType: RenderQueueMaskType
  ): MaskDrawState | false | undefined {
    const state = this._drawState;
    // SpriteMask's increment/decrement draws must leave the outer mask preparation alone.
    if (maskType !== RenderQueueMaskType.No) {
      state.renderStates = BasicResources.getMaskTypeRenderStates(maskType);
      return state;
    }

    const mask = element._mask?.getPass(passIndex);
    if (mask === false) return false;
    const stencil = mask?.stencil;
    if (stencil) {
      if (context.hasStencil && this._activeStencil !== stencil) {
        this.clearMask(context, stage);
      }
      const prepared = mask.prepare(context, element);
      if (prepared !== false) this._activeStencil = stencil;
      return prepared;
    }

    const { maskInteraction } = element;
    if (
      maskInteraction !== SpriteMaskInteraction.None ||
      pass._renderState.stencilState.enabled ||
      pass._renderStateDataMap[Key.StencilStateEnabled]
    ) {
      const data = element.material.shaderData;
      if (maskInteraction !== SpriteMaskInteraction.None) {
        this.drawMask(context, stage, element.maskLayer);
        state.renderStates = BasicResources.getMaskInteractionRenderStates(maskInteraction);
      } else if (this._getEnabledStencil(pass, data)) {
        this._clearActiveStencil(context);
        if (this.isReadStencil(pass, data)) this.clearMask(context, stage);
      }
      context.stencilAttachment._hasStencilWritten ||= this.isStencilWritten(pass, data);
      if (maskInteraction !== SpriteMaskInteraction.None) return state;
    }

    if (!mask) return;
    const prepared = mask.prepare(context, element);
    if (prepared && prepared.releaseShaderData) this._releaseMaskShaderData = prepared.releaseShaderData;
    return prepared;
  }

  /** The bound target keeps its Stencil contents after this view. */
  _finishMasks(context: RenderContext, stage: string): void {
    this.clearMask(context, stage);
    this._releaseMaskShaderData?.();
    this._releaseMaskShaderData = undefined;
  }

  /** The caller discards the bound attachment, so only the CPU state needs resetting. */
  _discardMaskStencil(): void {
    this._activeStencil?.reset();
    this._activeStencil = undefined;
  }

  private _clearActiveStencil(context: RenderContext): void {
    this._activeStencil?.clear(context);
    this._activeStencil = undefined;
  }

  drawMask(context: RenderContext, pipelineStageTagValue: string, maskLayer: SpriteMaskLayer): void {
    this._clearActiveStencil(context);
    const incrementMaskQueue = MaskManager.getMaskIncrementRenderQueue();
    const decrementMaskQueue = MaskManager.getMaskDecrementRenderQueue();

    this._buildMaskRenderElement(maskLayer, incrementMaskQueue, decrementMaskQueue);

    const batcherManager = context.camera.engine._batcherManager;
    incrementMaskQueue.batch(batcherManager);
    batcherManager.primitiveChunkManagerMask.uploadBuffer();
    incrementMaskQueue.render(context, pipelineStageTagValue, RenderQueueMaskType.Increment);
    incrementMaskQueue.clear();
    decrementMaskQueue.batch(batcherManager);
    batcherManager.primitiveChunkManagerMask.uploadBuffer();
    decrementMaskQueue.render(context, pipelineStageTagValue, RenderQueueMaskType.Decrement);
    decrementMaskQueue.clear();
  }

  clearMask(context: RenderContext, pipelineStageTagValue: string): void {
    this._clearActiveStencil(context);
    const preMaskLayer = this._preMaskLayer;
    if (preMaskLayer !== SpriteMaskLayer.Nothing) {
      if (context.stencilAttachment._hasStencilWritten) {
        const decrementMaskQueue = MaskManager.getMaskDecrementRenderQueue();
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
        decrementMaskQueue.render(context, pipelineStageTagValue, RenderQueueMaskType.Decrement);
        decrementMaskQueue.clear();
      } else {
        const engine = context.camera.engine;
        engine._hardwareRenderer.clearRenderTarget(engine, CameraClearFlags.Stencil, null);
      }

      this._preMaskLayer = SpriteMaskLayer.Nothing;
    }
  }

  isStencilWritten(pass: ShaderPass, data: ShaderData): boolean {
    const stencil = this._getEnabledStencil(pass, data);
    if (!stencil || !(stencil.writeMask & 0xff)) return false;
    const mask = stencil.mask & 0xff;
    return (
      canWriteStencil(
        normalizeCompare(stencil.compareFunctionFront, mask),
        stencil.failOperationFront,
        stencil.zFailOperationFront,
        stencil.passOperationFront
      ) ||
      canWriteStencil(
        normalizeCompare(stencil.compareFunctionBack, mask),
        stencil.failOperationBack,
        stencil.zFailOperationBack,
        stencil.passOperationBack
      )
    );
  }

  isReadStencil(pass: ShaderPass, data: ShaderData): boolean {
    const stencil = this._getEnabledStencil(pass, data);
    if (!stencil || !(stencil.mask & 0xff)) return false;
    const { Always, Never } = CompareFunction;
    return (
      (stencil.compareFunctionFront !== Always && stencil.compareFunctionFront !== Never) ||
      (stencil.compareFunctionBack !== Always && stencil.compareFunctionBack !== Never)
    );
  }

  private _getEnabledStencil(pass: ShaderPass, data: ShaderData): StencilState | null {
    const stencil = pass._renderState.stencilState;
    const dataMap = pass._renderStateDataMap;
    const enabled = dataMap[Key.StencilStateEnabled];
    if (!(enabled ? data.getFloat(enabled) : stencil.enabled)) return null;
    stencil._applyShaderDataValue(dataMap, data);
    return stencil;
  }

  destroy(): void {
    const allSpriteMasks = this._allSpriteMasks;
    allSpriteMasks.length = 0;
    allSpriteMasks.garbageCollection();
    this._discardMaskStencil();
    this._releaseMaskShaderData?.();
    this._releaseMaskShaderData = undefined;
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

function normalizeCompare(compare: CompareFunction, mask: number): CompareFunction {
  if (mask) return compare;
  switch (compare) {
    case CompareFunction.Always:
    case CompareFunction.Equal:
    case CompareFunction.LessEqual:
    case CompareFunction.GreaterEqual:
      return CompareFunction.Always;
    default:
      return CompareFunction.Never;
  }
}

function canWriteStencil(
  compare: CompareFunction,
  fail: StencilOperation,
  zFail: StencilOperation,
  pass: StencilOperation
): boolean {
  const keep = StencilOperation.Keep;
  return (
    (compare !== CompareFunction.Always && fail !== keep) ||
    (compare !== CompareFunction.Never && (zFail !== keep || pass !== keep))
  );
}
