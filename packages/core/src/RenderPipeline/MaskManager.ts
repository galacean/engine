import type { IMaskHandler } from "@galacean/engine-design";
import { SpriteMaskHandler } from "../2d/sprite/SpriteMaskHandler";
import { BasicResources, RenderStateElementMap } from "../BasicResources";
import type { Engine } from "../Engine";
import type { ShaderPass } from "../shader";
import { CompareFunction, type ShaderData, type ShaderMacro } from "../shader";
import { RenderStateElementKey as Key } from "../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../shader/enums/StencilOperation";
import type { StencilState } from "../shader/state/StencilState";
import type { RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import { MaskType } from "./enums/MaskType";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";

interface ElementStencil {
  /** Clear before a material uses its own Stencil state, even if it only writes. */
  readonly clearBeforeMaterialStencil?: boolean;
  /** Remove the mask from the still-bound attachment and reset its CPU tracking. */
  clear(context: RenderContext, stage: string): void;
  /** Reset CPU tracking after the attachment contents are discarded. */
  reset(): void;
}

/** @internal Consumed immediately by the current draw. */
export interface MaskDrawState {
  renderStates?: RenderStateElementMap;
  shaderData?: ShaderData;
  shaderMacro?: ShaderMacro;
  releaseShaderData?: () => void;
}

type MaskHandler = IMaskHandler<RenderContext, RenderElement, ShaderPass, MaskDrawState>;

/**
 * Routes scene SpriteMask and element masks, and clears their state when they use the same attachment in turn.
 * @internal
 */
export class MaskManager {
  /** @internal */
  static readonly _maskHandlerFactories = new Map<MaskType, (engine: Engine) => MaskHandler>([
    [MaskType.Sprite, () => new SpriteMaskHandler()]
  ]);

  private readonly _drawState: MaskDrawState = {};
  private readonly _maskHandlers = new Map<MaskType, MaskHandler>();
  private _activeElementStencil?: ElementStencil;
  private _releaseMaskShaderData?: () => void;

  constructor(private readonly _engine: Engine) {}

  getMaskHandler(type: MaskType): MaskHandler {
    let handler = this._maskHandlers.get(type);
    if (!handler) {
      const create = MaskManager._maskHandlerFactories.get(type);
      if (!create) throw new Error(`No MaskHandler registered for ${type}`);
      handler = create(this._engine);
      this._maskHandlers.set(type, handler);
    }
    return handler;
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

    // 【Mask】 Stencil 导读 05 · 按接收者的遮罩类型交给已注册的 handler。
    const type = element.component._maskType;
    if (type !== MaskType.None) {
      const prepared = this.getMaskHandler(type).prepare(context, stage, element, pass, passIndex);
      if (prepared !== undefined) {
        if (prepared && prepared.releaseShaderData) this._releaseMaskShaderData = prepared.releaseShaderData;
        return prepared;
      }
    }

    this._prepareMaterialStencil(context, stage, pass, element.material.shaderData);
  }

  /** Take over the currently bound attachment before writing the element's mask. */
  _prepareElementStencil(context: RenderContext, stage: string, stencil: ElementStencil): void {
    if (this._activeElementStencil === stencil) return;
    this._clearElementStencil(context, stage);
    this._activeElementStencil = stencil;
  }

  /** Apply the stencil handoff for a pass that uses its material's own state. */
  _prepareMaterialStencil(context: RenderContext, stage: string, pass: ShaderPass, data: ShaderData): void {
    if (pass._renderState.stencilState.enabled || pass._renderStateDataMap[Key.StencilStateEnabled]) {
      const enabledStencil = getEnabledStencil(pass, data);
      if (enabledStencil) {
        const activeStencil = this._activeElementStencil;
        if (activeStencil && (activeStencil.clearBeforeMaterialStencil || isReadStencil(enabledStencil))) {
          this._clearElementStencil(context, stage);
        }
        context.stencilAttachment._hasStencilWritten ||= isStencilWritten(enabledStencil);
      }
    }
  }

  /** The bound target keeps its Stencil contents after this view. */
  _finishMasks(context: RenderContext, stage: string): void {
    this._clearElementStencil(context, stage);
    this._releaseMaskShaderData?.();
    this._releaseMaskShaderData = undefined;
  }

  /** The caller discards the bound attachment, so only the CPU state needs resetting. */
  _discardMaskStencil(): void {
    this._activeElementStencil?.reset();
    this._activeElementStencil = undefined;
  }

  destroy(): void {
    this._discardMaskStencil();
    const maskHandlers = this._maskHandlers;
    for (const handler of maskHandlers.values()) {
      handler.destroy?.();
    }
    maskHandlers.clear();
    this._releaseMaskShaderData?.();
    this._releaseMaskShaderData = undefined;
  }

  private _clearElementStencil(context: RenderContext, stage: string): void {
    this._activeElementStencil?.clear(context, stage);
    this._activeElementStencil = undefined;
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

/** @internal */
export function registerMaskHandler(type: MaskType, create: (engine: Engine) => MaskHandler): void {
  MaskManager._maskHandlerFactories.set(type, create);
}
