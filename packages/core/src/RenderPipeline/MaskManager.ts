import { BasicResources, RenderStateElementMap } from "../BasicResources";
import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import type { SpriteMask } from "../2d";
import { CompareFunction, type ShaderData, type ShaderMacro } from "../shader";
import type { ShaderPass } from "../shader";
import type { StencilState } from "../shader/state/StencilState";
import { RenderStateElementKey as Key } from "../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../shader/enums/StencilOperation";
import type { RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import { SpriteMaskHandler } from "./SpriteMaskHandler";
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
  clear(context: RenderContext, stage: string): void;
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
 * Coordinates mask preparation and stencil ownership across built-in SpriteMask and external mask handlers.
 * @internal
 */
export class MaskManager {
  private readonly _spriteMask = new SpriteMaskHandler();
  private readonly _drawState: MaskDrawState = {};
  private _activeStencil?: StencilMask;
  private _releaseMaskShaderData?: () => void;

  addSpriteMask(mask: SpriteMask): void {
    this._spriteMask.add(mask);
  }

  removeSpriteMask(mask: SpriteMask): void {
    this._spriteMask.remove(mask);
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
    // SpriteMask's increment/decrement draws must leave the outer mask preparation alone.
    if (maskType !== RenderQueueMaskType.No) {
      this._drawState.renderStates = BasicResources.getMaskTypeRenderStates(maskType);
      return this._drawState;
    }

    const mask = element._mask?.getPass(passIndex);
    if (mask === false) return false;

    const stencil = mask
      ? mask.stencil
      : element.maskInteraction !== SpriteMaskInteraction.None
        ? this._spriteMask
        : undefined;

    if (stencil) {
      if (context.hasStencil && this._activeStencil && this._activeStencil !== stencil) {
        this._clearActiveStencil(context, stage);
      }
      const prepared = mask ? mask.prepare(context, element) : this._spriteMask.prepare(context, stage, element);
      if (prepared !== false) this._activeStencil = stencil;
      return prepared;
    }

    if (pass._renderState.stencilState.enabled || pass._renderStateDataMap[Key.StencilStateEnabled]) {
      const data = element.material.shaderData;
      const enabledStencil = getEnabledStencil(pass, data);
      if (enabledStencil) {
        if (this._activeStencil && (this._activeStencil !== this._spriteMask || isReadStencil(enabledStencil))) {
          this._clearActiveStencil(context, stage);
        }
        context.stencilAttachment._hasStencilWritten ||= isStencilWritten(enabledStencil);
      }
    }

    if (!mask) return;
    const prepared = mask.prepare(context, element);
    if (prepared && prepared.releaseShaderData) this._releaseMaskShaderData = prepared.releaseShaderData;
    return prepared;
  }

  /** The bound target keeps its Stencil contents after this view. */
  _finishMasks(context: RenderContext, stage: string): void {
    this._clearActiveStencil(context, stage);
    this._releaseMaskShaderData?.();
    this._releaseMaskShaderData = undefined;
  }

  /** The caller discards the bound attachment, so only the CPU state needs resetting. */
  _discardMaskStencil(): void {
    this._activeStencil?.reset();
    this._activeStencil = undefined;
  }

  destroy(): void {
    this._spriteMask.destroy();
    this._discardMaskStencil();
    this._releaseMaskShaderData?.();
    this._releaseMaskShaderData = undefined;
  }

  private _clearActiveStencil(context: RenderContext, stage: string): void {
    this._activeStencil?.clear(context, stage);
    this._activeStencil = undefined;
  }
}

function getEnabledStencil(pass: ShaderPass, data: ShaderData): StencilState | null {
  const stencil = pass._renderState.stencilState;
  const dataMap = pass._renderStateDataMap;
  const enabled = dataMap[Key.StencilStateEnabled];
  if (!(enabled ? data.getFloat(enabled) : stencil.enabled)) return null;
  stencil._applyShaderDataValue(dataMap, data);
  return stencil;
}

function isStencilWritten(stencil: StencilState): boolean {
  if (!(stencil.writeMask & 0xff)) return false;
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

function isReadStencil(stencil: StencilState): boolean {
  if (!(stencil.mask & 0xff)) return false;
  const { Always, Never } = CompareFunction;
  return (
    (stencil.compareFunctionFront !== Always && stencil.compareFunctionFront !== Never) ||
    (stencil.compareFunctionBack !== Always && stencil.compareFunctionBack !== Never)
  );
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
