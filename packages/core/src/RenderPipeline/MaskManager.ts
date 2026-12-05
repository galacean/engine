import { Matrix } from "@galacean/engine-math";
import { BasicResources, RenderStateElementMap } from "../BasicResources";
import { Logger } from "../base/Logger";
import type { RenderElement, UIStencilPlane } from "./RenderElement";
import type { SpriteMask } from "../2d";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { SpriteMaskLayer } from "../enums/SpriteMaskLayer";
import { CompareFunction, Shader, ShaderData, ShaderDataGroup, ShaderMacro } from "../shader";
import type { ShaderPass } from "../shader";
import type { StencilState } from "../shader/state/StencilState";
import { RenderStateElementKey as Key } from "../shader/enums/RenderStateElementKey";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { StencilOperation } from "../shader/enums/StencilOperation";
import { DisorderedArray } from "../utils/DisorderedArray";
import { RenderContext } from "./RenderContext";
import { RenderQueue } from "./RenderQueue";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";

/**
 * @internal
 */
export class MaskManager {
  private static readonly _spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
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
  private readonly _uiMasks: UIStencilPlane[] = [];
  private _activeUIBits = 0;
  private readonly _uiData = new ShaderData(ShaderDataGroup.RenderElement);
  private readonly _maskMVP = new Matrix();
  private readonly _receiverStates = {} as RenderStateElementMap;
  private _warnedWriteMask = false;
  private _warnedReceiver = false;
  private _warnedLimit = false;
  private _warnedAttachment = false;

  addSpriteMask(mask: SpriteMask): void {
    mask._maskIndex = this._allSpriteMasks.length;
    this._allSpriteMasks.add(mask);
  }

  removeSpriteMask(mask: SpriteMask): void {
    const replaced = this._allSpriteMasks.deleteByIndex(mask._maskIndex);
    replaced && (replaced._maskIndex = mask._maskIndex);
    mask._maskIndex = -1;
  }

  /** A set bit means the sample passes that ancestor. Retain the common prefix across draws. */
  drawUIMasks(
    context: RenderContext,
    stage: string,
    receiver: RenderElement,
    pass: ShaderPass
  ): RenderStateElementMap | null {
    const planes = receiver._uiClip!.planes;
    if ((receiver._uiClip!.stencilOverflow || planes.length > 8) && !this._warnedLimit) {
      Logger.warn("UI stencil supports 8 active mask planes. Additional ancestors are ignored.");
      this._warnedLimit = true;
    }
    if (!context.hasStencil) {
      if (!this._warnedAttachment) {
        Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
        this._warnedAttachment = true;
      }
      return null;
    }
    if (this._preMaskLayer !== SpriteMaskLayer.Nothing) this.clearMask(context, stage);

    const previous = this._uiMasks;
    const count = Math.min(8, planes.length);
    let common = 0;
    while (common < previous.length && common < count && previous[common] === planes[common]) common++;
    const prefix = (1 << common) - 1;
    const bits = (1 << count) - 1;
    let outsideBits = 0;
    for (let i = common; i < count; i++) {
      if (planes[i].outside) outsideBits |= 1 << i;
    }
    const suffix = (this._activeUIBits | bits) & ~prefix;
    if (suffix) this._drawUIBits(context, suffix, outsideBits);
    for (let i = common; i < count; i++) {
      const plane = (previous[i] = planes[i]);
      const bit = 1 << i;
      this._drawUIBits(context, bit, plane.outside ? 0 : bit, plane);
    }
    previous.length = count;
    this._activeUIBits = bits;
    return this._getReceiverStates(context, pass, receiver.material.shaderData, bits);
  }

  private _getReceiverStates(
    context: RenderContext,
    pass: ShaderPass,
    data: ShaderData,
    bits: number
  ): RenderStateElementMap {
    const stencil = this._getEnabledStencil(pass, data);
    if (!stencil) return BasicResources.getUIMaskReadStates(bits);

    const combinable = this._mergeReceiverStencil(stencil, bits);
    const states = this._receiverStates;
    if (stencil.writeMask & bits && !this._warnedWriteMask) {
      Logger.warn("UI mask stencil bits are reserved. Receiver writes to those bits are ignored.");
      this._warnedWriteMask = true;
    }
    if (!combinable && !this._warnedReceiver) {
      Logger.warn(
        "Receiver stencil comparison or operations cannot be safely combined with UIMask. UI clipping takes precedence."
      );
      this._warnedReceiver = true;
    }
    if (
      states[Key.StencilStateWriteMask] &&
      ((states[Key.StencilStateCompareFunctionFront] !== CompareFunction.Never &&
        (stencil.passOperationFront !== StencilOperation.Keep ||
          stencil.zFailOperationFront !== StencilOperation.Keep)) ||
        (states[Key.StencilStateCompareFunctionBack] !== CompareFunction.Never &&
          (stencil.passOperationBack !== StencilOperation.Keep ||
            stencil.zFailOperationBack !== StencilOperation.Keep)))
    ) {
      context.stencilAttachment._hasStencilWritten = true;
    }
    return states;
  }

  private _mergeReceiverStencil(stencil: StencilState, bits: number): boolean {
    const writeMask = stencil.writeMask & ~bits & 0xff;
    const userMask = stencil.mask & 0xff;
    const front = normalizeCompare(stencil.compareFunctionFront, userMask);
    const back = normalizeCompare(stencil.compareFunctionBack, userMask);
    const { Always, Equal, Never } = CompareFunction;
    const compare = front === Never ? back : front;
    const sharedCompare = front === back || front === Never || back === Never;
    const keep = StencilOperation.Keep;
    const combinable =
      sharedCompare &&
      (compare === Always || compare === Never || (compare === Equal && !(userMask & bits))) &&
      (!writeMask ||
        (stencil.failOperationFront === keep &&
          stencil.failOperationBack === keep &&
          isBitIndependent(stencil.passOperationFront) &&
          isBitIndependent(stencil.passOperationBack) &&
          isBitIndependent(stencil.zFailOperationFront) &&
          isBitIndependent(stencil.zFailOperationBack)));
    const mask = combinable && compare === Equal ? bits | userMask : bits;
    const writable = combinable ? writeMask : 0;
    const states = this._receiverStates;
    states[Key.StencilStateMask] = mask;
    states[Key.StencilStateWriteMask] = writable;
    const userRef = Math.max(0, Math.min(255, stencil.referenceValue | 0));
    states[Key.StencilStateReferenceValue] = bits | (userRef & (mask | writable) & ~bits);
    states[Key.StencilStateCompareFunctionFront] = front === Never ? Never : Equal;
    states[Key.StencilStateCompareFunctionBack] = back === Never ? Never : Equal;
    states[Key.StencilStateFailOperationFront] = states[Key.StencilStateFailOperationBack] = keep;
    states[Key.StencilStatePassOperationFront] = writable ? stencil.passOperationFront : keep;
    states[Key.StencilStatePassOperationBack] = writable ? stencil.passOperationBack : keep;
    states[Key.StencilStateZFailOperationFront] = writable ? stencil.zFailOperationFront : keep;
    states[Key.StencilStateZFailOperationBack] = writable ? stencil.zFailOperationBack : keep;
    return combinable;
  }

  resetUIMasks(): void {
    this._uiMasks.length = 0;
    this._activeUIBits = 0;
  }

  clearUIMasks(context: RenderContext): void {
    if (this._activeUIBits) {
      this._drawUIBits(context, this._activeUIBits, 0);
      this.resetUIMasks();
    }
  }

  /** Draw either the mask's effective quad or a fullscreen triangle initializing the suffix bits. */
  private _drawUIBits(context: RenderContext, bits: number, reference: number, plane?: UIStencilPlane): void {
    const engine = context.camera.engine;
    const resources = engine._basicResources;
    const material = resources.uiMaskStencilMaterial;
    const pass = material.shader.subShaders[0].passes[plane ? 0 : 1];
    const data = this._uiData;
    const macros = Shader._compileMacros;
    ShaderMacroCollection.unionCollection(material.shaderData._macroCollection, engine._macroCollection, macros);
    if (plane) {
      Matrix.multiply(context.overlayMaskViewProjection ?? context.viewProjectionMatrix, plane.world, this._maskMVP);
      data.setMatrix("renderElement_MaskMVP", this._maskMVP);
      if (plane.texture) {
        macros.enable(MaskManager._spriteMacro);
        data.setVector4("renderElement_MaskUV", plane.uv);
        data.setVector4("renderElement_MaskSampling", plane.sampling);
        data.setTexture("renderElement_MaskTexture", plane.texture);
      }
    }
    const program = pass._getShaderProgram(engine, macros);
    if (!program.isValid) return;
    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.renderElementUniformBlock, data);
    program.uploadMultiGroupUniforms(undefined, undefined, undefined, material.shaderData, data);
    pass._renderState._applyStates(
      engine,
      false,
      pass._renderStateDataMap,
      material.shaderData,
      BasicResources.getUIMaskWriteStates(bits, reference),
      data
    );
    const mesh = plane ? resources.uiMaskQuad : resources.blitMesh;
    engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
    if (plane?.texture) data.setTexture("renderElement_MaskTexture", null);
  }

  drawMask(context: RenderContext, pipelineStageTagValue: string, maskLayer: SpriteMaskLayer): void {
    this.clearUIMasks(context);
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
    this.clearUIMasks(context);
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

  depthOnlyHasEffect(pass: ShaderPass, data: ShaderData): boolean {
    const depth = pass._renderState.depthState;
    depth._applyShaderDataValue(pass._renderStateDataMap, data);
    const compare = depth.enabled ? depth.compareFunction : CompareFunction.Always;
    return (
      (depth.enabled && depth.writeEnabled && compare !== CompareFunction.Never) ||
      this.isStencilWritten(pass, data, compare)
    );
  }

  isStencilWritten(pass: ShaderPass, data: ShaderData, depthCompare?: CompareFunction): boolean {
    const stencil = this._getEnabledStencil(pass, data);
    if (!stencil || !(stencil.writeMask & 0xff)) return false;
    const mask = stencil.mask & 0xff;
    return (
      canWriteStencil(
        normalizeCompare(stencil.compareFunctionFront, mask),
        stencil.failOperationFront,
        stencil.zFailOperationFront,
        stencil.passOperationFront,
        depthCompare
      ) ||
      canWriteStencil(
        normalizeCompare(stencil.compareFunctionBack, mask),
        stencil.failOperationBack,
        stencil.zFailOperationBack,
        stencil.passOperationBack,
        depthCompare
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
    this._uiMasks.length = 0;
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
  pass: StencilOperation,
  depthCompare?: CompareFunction
): boolean {
  const keep = StencilOperation.Keep;
  return (
    (compare !== CompareFunction.Always && fail !== keep) ||
    (compare !== CompareFunction.Never &&
      ((depthCompare !== CompareFunction.Always && zFail !== keep) ||
        (depthCompare !== CompareFunction.Never && pass !== keep)))
  );
}

function isBitIndependent(op: StencilOperation): boolean {
  return (
    op === StencilOperation.Keep ||
    op === StencilOperation.Zero ||
    op === StencilOperation.Replace ||
    op === StencilOperation.Invert
  );
}
