import type { Engine } from "../Engine";
import { ShaderMacro } from "../shader/ShaderMacro";
import type { ShaderData, ShaderPass } from "../shader";
import { ColorWriteMask } from "../shader/enums/ColorWriteMask";
import { CompareFunction } from "../shader/enums/CompareFunction";
import { CullMode } from "../shader/enums/CullMode";
import { RenderStateElementKey as Key, type RenderStateElementMap } from "../shader/enums/RenderStateElementKey";
import { StencilOperation } from "../shader/enums/StencilOperation";
import type { RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import { MaskType } from "./enums/MaskType";

/** @internal One instance per scene and renderer mask type. */
export interface MaskHandler {
  /** Return a pass-local macro, receiver states for mask geometry, false to skip, or nothing for a normal draw. */
  prepare(
    context: RenderContext,
    element: RenderElement,
    pass: ShaderPass
  ): ShaderMacro | RenderStateElementMap | false | undefined;
  enter?(context: RenderContext, stage: string): void;
  drawMask?(context: RenderContext, stage: string, element: RenderElement): void;
  exit?(context: RenderContext, stage: string): void;
  /** Forget retained work without drawing when the target is discarded. */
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

  _drawMask(
    context: RenderContext,
    stage: string,
    element: RenderElement,
    pass: ShaderPass
  ): ShaderMacro | RenderStateElementMap | false | undefined {
    const type = element.component._maskType;
    if (type === MaskType.None) return;
    const handler = this.getMaskHandler(type);
    const result = handler.prepare(context, element, pass);
    if (!result || result instanceof ShaderMacro) return result;
    if (!handler.drawMask) {
      throw new Error(`Mask handler for type ${type} requested a draw without implementing drawMask`);
    }

    if (this._maskHandler !== handler) {
      this._exitMask(context, stage);
      handler.enter?.(context, stage);
      this._maskHandler = handler;
    }
    handler.drawMask(context, stage, element);
    return result;
  }

  _exitMask(context: RenderContext, stage: string): void {
    const handler = this._maskHandler;
    this._maskHandler = undefined;
    handler?.exit?.(context, stage);
  }

  _discardMasks(): void {
    this._maskHandler?.discard?.();
    this._maskHandler = undefined;
  }

  destroy(): void {
    this._discardMasks();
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
  stage: string,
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
  const enabled = bindings[Key.StencilStateEnabled];
  if (!(enabled ? data.getFloat(enabled) : state.enabled)) return;
  state._applyShaderDataValue(bindings, data);
  let writes = false;
  if (state.writeMask) {
    depthState._applyShaderDataValue(bindings, data);
    writes = state._canWrite(depthState, context.renderTarget!._hasDepth);
  }
  if (writes || state._canRead()) masks._exitMask(context, stage);
  if (writes) context.canClearStencil = false;
}
