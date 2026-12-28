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

/** @internal The queue borrows the selected overrides for one draw. */
export interface MaskOverrides {
  scissor?: Readonly<Vector4>;
  customRenderStates?: Readonly<RenderStateElementMap>;
}

/** @internal One instance per scene and renderer mask type. */
export interface MaskHandler {
  /** Set the overrides needed by this pass. Return false to skip it. */
  prepare(context: RenderContext, element: RenderElement, pass: ShaderPass, out: MaskOverrides): boolean;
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
  private _replaceStates?: RenderStateElementMap;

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

  drawMask(context: RenderContext, element: RenderElement, pass: ShaderPass, out: MaskOverrides): boolean {
    const type = element.component._maskType;
    const handler = this.getMaskHandler(type);
    out.scissor = undefined;
    out.customRenderStates = undefined;
    if (!handler.prepare(context, element, pass, out)) return false;
    if (!out.customRenderStates) return true;
    if (!handler.drawMask) {
      throw new Error(`Mask handler for type ${type} requested a draw without implementing drawMask`);
    }

    if (this._maskHandler !== handler) {
      this.exitMask(context);
      this._maskHandler = handler;
    }
    handler.drawMask(context, element);
    return true;
  }

  /** Replace only the selected stencil bits without writing color or depth. */
  applyStencilWrite(pass: ShaderPass, data: ShaderData, writeMask: number, reference: number): void {
    const customRenderStates = (this._replaceStates ??= maskWriteStates(StencilOperation.Replace));
    customRenderStates[Key.StencilStateWriteMask] = writeMask;
    customRenderStates[Key.StencilStateReferenceValue] = reference;
    pass._renderState._applyStates(this._engine, false, pass._renderStateDataMap, data, customRenderStates, data);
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

/** @internal Mask geometry writes stencil for both faces while preserving the color buffer. */
export function maskWriteStates(operation: StencilOperation): RenderStateElementMap {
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

/** @internal Material writes can precede the first mask and rule out a full clear for the rest of the view. */
export function prepareMaterialStencil(
  context: RenderContext,
  pass: ShaderPass,
  data: ShaderData,
  customRenderStates?: Readonly<RenderStateElementMap>
): void {
  // Mask geometry and its receivers supply their own test. Other overrides leave the material test intact.
  if (!context.hasStencil || customRenderStates?.[Key.StencilStateEnabled] !== undefined) return;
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
