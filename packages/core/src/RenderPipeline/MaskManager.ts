import type { Vector4 } from "@galacean/engine-math";
import type { Engine } from "../Engine";
import type { ShaderData, ShaderPass } from "../shader";
import { ColorWriteMask } from "../shader/enums/ColorWriteMask";
import { CompareFunction } from "../shader/enums/CompareFunction";
import { CullMode } from "../shader/enums/CullMode";
import { RenderStateElementKey as Key, type RenderStateElementMap } from "../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../shader/enums/StencilOperation";
import type { RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import { MaskType } from "./enums/MaskType";

/** @internal Identifies which overrides apply to the current draw. */
export enum RenderStateOverrideFlags {
  None = 0x0,
  Scissor = 0x1,
  Stencil = 0x2
}

/** @internal Reused by the render queue. Only fields selected by the returned flags are valid. */
export interface RenderStateOverrides {
  readonly scissor: Vector4;
  stencil: RenderStateElementMap;
}

/** @internal One instance per scene and renderer mask type. */
export interface MaskHandler {
  /** Return None to draw unchanged or undefined to skip the pass. */
  prepare(
    context: RenderContext,
    element: RenderElement,
    pass: ShaderPass,
    out: RenderStateOverrides
  ): RenderStateOverrideFlags | undefined;
  drawMask?(context: RenderContext, element: RenderElement): void;
  /** Release the active mask while its render target is still bound. */
  exit?(context: RenderContext): void;
  /** Drop cached mask state without writing to the render target. */
  discard?(): void;
  destroy?(): void;
}

const factories = new Map<MaskType, (engine: Engine) => MaskHandler>();

/** @internal */
export function registerMaskHandler(type: MaskType, create: (engine: Engine) => MaskHandler): void {
  factories.set(type, create);
}

/** @internal Dispatches mask draws and manages handler lifetimes for a scene. */
export class MaskManager {
  private readonly _handlers = new Map<MaskType, MaskHandler>();
  private _maskHandler?: MaskHandler;

  constructor(private readonly _engine: Engine) {}

  get activeHandler(): MaskHandler | undefined {
    return this._maskHandler;
  }

  getMaskHandler(type: MaskType): MaskHandler {
    let handler = this._handlers.get(type);
    if (!handler) {
      const create = factories.get(type);
      if (!create) throw new Error(`No mask handler registered for type ${type}`);
      handler = create(this._engine);
      this._handlers.set(type, handler);
    }
    return handler;
  }

  drawMask(
    context: RenderContext,
    element: RenderElement,
    pass: ShaderPass,
    out: RenderStateOverrides
  ): RenderStateOverrideFlags | undefined {
    const type = element.component._maskType;
    const handler = this.getMaskHandler(type);
    const flags = handler.prepare(context, element, pass, out);
    if (flags === undefined || !(flags & RenderStateOverrideFlags.Stencil)) return flags;
    if (!handler.drawMask) {
      throw new Error(`Mask handler for type ${type} requested a draw without implementing drawMask`);
    }

    if (this._maskHandler !== handler) {
      this.exitMask(context);
      this._maskHandler = handler;
    }
    handler.drawMask(context, element);
    return flags;
  }

  exitMask(context: RenderContext): void {
    const handler = this._maskHandler;
    this._maskHandler = undefined;
    handler?.exit?.(context);
  }

  discardMasks(): void {
    this._maskHandler?.discard?.();
    this._maskHandler = undefined;
  }

  destroy(): void {
    this.discardMasks();
    for (const handler of this._handlers.values()) handler.destroy?.();
    this._handlers.clear();
  }
}

/** @internal Receiver draws compare the stencil without changing its contents. */
export function maskReadStates(compare: CompareFunction, reference: number, mask?: number): RenderStateElementMap {
  return {
    [Key.StencilStateEnabled]: true,
    [Key.StencilStateWriteMask]: 0,
    [Key.StencilStateReferenceValue]: reference,
    [Key.StencilStateMask]: mask,
    [Key.StencilStateCompareFunctionFront]: compare,
    [Key.StencilStateCompareFunctionBack]: compare
  };
}

/** @internal Mask geometry writes stencil for both faces while preserving the color buffer. */
export function maskWriteStates(
  operation: StencilOperation,
  writeMask?: number,
  reference?: number
): RenderStateElementMap {
  return {
    [Key.StencilStateEnabled]: true,
    [Key.StencilStateWriteMask]: writeMask,
    [Key.StencilStateReferenceValue]: reference,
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

/** @internal Material writes can precede the first mask and rule out a full clear for the rest of the view. */
export function prepareMaterialStencil(
  context: RenderContext,
  pass: ShaderPass,
  data: ShaderData,
  overrides?: RenderStateElementMap
): void {
  // Mask geometry and its receivers supply their own test. Other overrides leave the material test intact.
  if (!context.hasStencil || overrides?.[Key.StencilStateEnabled] !== undefined) return;
  const masks = context.camera.scene!._maskManager;
  if (!context.canClearStencil && !masks.activeHandler) return;
  const { stencilState: state, depthState } = pass._renderState;
  const bindings = pass._renderStateDataMap;
  if (!state._isEnabled(bindings, data)) return;
  state._applyShaderDataValue(bindings, data);
  let writes = false;
  if (state.writeMask) {
    depthState._applyShaderDataValue(bindings, data);
    writes = state._canWrite(depthState, context.hasDepth);
  }
  if (writes || state._canRead()) masks.exitMask(context);
  if (writes) context.canClearStencil = false;
}
