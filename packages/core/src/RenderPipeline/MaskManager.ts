import type { Vector4 } from "@galacean/engine-math";
import type { RenderStateElementMap } from "../shader/enums/RenderStateElementKey";
import type { Engine } from "../Engine";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import type { ShaderData, ShaderMacro, ShaderPass } from "../shader";
import { RenderStateElementKey } from "../shader/enums/RenderStateElementKey";
import type { RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import { MaskType } from "./enums/MaskType";

/** @internal Overrides consumed immediately by the receiver draw. */
export interface MaskDrawState {
  /** Stencil receivers override the material test. Shader-only draws leave it intact. */
  stencilStates?: RenderStateElementMap;
  shaderData?: ShaderData;
  shaderMacro?: ShaderMacro;
  /** Equal keys promise identical mask uniforms for consecutive draws of the same program. */
  uniformKey?: object;
  /** Limit this draw to the region represented in the handler's coverage texture. */
  scissor?: Vector4;
}

/** @internal One instance per scene and renderer mask type. */
export interface MaskHandler {
  /** Select the draw state without writing to the attachment. Return false to skip this pass. */
  prepare(context: RenderContext, element: RenderElement, passIndex: number): MaskDrawState | false | undefined;
  /** The previous stencil owner has released the attachment before this call. */
  drawStencil(context: RenderContext, stage: string, element: RenderElement, canClearStencil: boolean): void;
  /** Undo this handler's writes while its attachment and viewport are still bound. */
  clearStencil(context: RenderContext, stage: string): void;
  /** Forget transient state when the caller discards the stencil contents. */
  resetStencil(): void;
  endView?(): void;
  destroy?(): void;
}

const factories = new Map<MaskType, (engine: Engine) => MaskHandler>();

/** @internal */
export function registerMaskHandler(type: MaskType, create: (engine: Engine) => MaskHandler): void {
  factories.set(type, create);
}

/** @internal Dispatches mask draws and arbitrates material and mask access to the bound stencil attachment. */
export class MaskManager {
  private readonly _handlers = new Map<MaskType, MaskHandler>();
  private _stencilOwner?: MaskHandler;
  /** Only a view that cleared stencil and has no material writes can use a full clear. */
  canClearStencil = false;

  constructor(private readonly _engine: Engine) {}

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

  _prepareMask(
    context: RenderContext,
    stage: string,
    element: RenderElement,
    pass: ShaderPass,
    passIndex: number
  ): MaskDrawState | false | undefined {
    let draw: MaskDrawState | undefined;
    const type = element.component._maskType;
    if (type !== MaskType.None) {
      const handler = this.getMaskHandler(type);
      const prepared = handler.prepare(context, element, passIndex);
      if (prepared === false) return false;
      draw = prepared;
      if (draw?.stencilStates && context.hasStencil) {
        if (this._stencilOwner !== handler) {
          this._releaseStencil(context, stage);
          this._stencilOwner = handler;
        }
        handler.drawStencil(context, stage, element, this.canClearStencil);
        return draw;
      }
    }

    this._prepareMaterialStencil(context, stage, pass, element.material.shaderData);
    return draw;
  }

  /** Ordinary draws and shader-clipped draws both use their material's stencil state. */
  _prepareMaterialStencil(context: RenderContext, stage: string, pass: ShaderPass, data: ShaderData): void {
    if (!this._stencilOwner && !this.canClearStencil) return;
    const { stencilState: state, depthState } = pass._renderState;
    const bindings = pass._renderStateDataMap;
    const enabled = bindings[RenderStateElementKey.StencilStateEnabled];
    if (!(enabled ? data.getFloat(enabled) : state.enabled)) return;
    state._applyShaderDataValue(bindings, data);
    let writes = false;
    if (state.writeMask) {
      depthState._applyShaderDataValue(bindings, data);
      writes = state._canWrite(depthState, context.hasDepth);
    }
    if (writes || state._canRead()) this._releaseStencil(context, stage);
    if (writes) this.canClearStencil = false;
  }

  /** Finish while the retained attachment and its view are still bound. */
  _finishMasks(context: RenderContext, stage: string): void {
    this._releaseStencil(context, stage);
    this.canClearStencil = false;
    for (const handler of this._handlers.values()) handler.endView?.();
  }

  _discardMaskStencil(): void {
    this.canClearStencil = false;
    this._stencilOwner?.resetStencil();
    this._stencilOwner = undefined;
  }

  destroy(): void {
    this._discardMaskStencil();
    for (const handler of this._handlers.values()) handler.destroy?.();
    this._handlers.clear();
  }

  /** Flush before a target switch that preserves the current view. */
  _releaseStencil(context: RenderContext, stage: string): void {
    const owner = this._stencilOwner;
    if (!owner) return;
    this._stencilOwner = undefined;
    if (!this.canClearStencil) {
      owner.clearStencil(context, stage);
    } else {
      // This view owns every nonzero bit in its viewport.
      this._engine._hardwareRenderer.clearRenderTarget(this._engine, CameraClearFlags.Stencil, null);
      owner.resetStencil();
    }
  }
}
