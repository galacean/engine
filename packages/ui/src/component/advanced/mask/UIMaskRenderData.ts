import type { Engine, MaskPass, RenderMask, ShaderData } from "@galacean/engine";
import type { ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskClipMode } from "./UIMaskClipMode";
import { UIShaderMaskHandler } from "./UIShaderMaskHandler";
import { UIStencilMaskHandler } from "./UIStencilMaskHandler";

/** The UI-specific mask plan attached to a submitted element. */
export interface UIMaskDraw extends RenderMask {
  readonly forwardMode: UIMaskClipMode;
}

export class UIMaskRenderData {
  readonly planes: ResolvedUIMask[] = [];
  shaderData: ShaderData | null = null;
  private readonly _cameraMasks: UIMaskDraw[] = [];
  private readonly _overlayMasks: UIMaskDraw[] = [];
  private _cameraShaderPass?: MaskPass;
  private _overlayShaderPass?: MaskPass;
  private _stencilPass?: MaskPass;

  constructor(readonly id: number) {}

  forForward(engine: Engine, mode: UIMaskClipMode, overlay: boolean): UIMaskDraw {
    const plans = overlay ? this._overlayMasks : this._cameraMasks;
    let plan = plans[mode];
    if (!plan) {
      const pass = this._getPass(engine, mode, overlay);
      plans[mode] = plan = { id: this.id, forwardMode: mode, getPass: () => pass };
    }
    return plan;
  }

  forCameraPasses(engine: Engine, forwardMode: UIMaskClipMode, modes: readonly UIMaskClipMode[]): UIMaskDraw {
    const passes = modes.map((mode) => this._getPass(engine, mode, false));
    return { id: this.id, forwardMode, getPass: (index) => passes[index] };
  }

  private _getPass(engine: Engine, mode: UIMaskClipMode, overlay: boolean): MaskPass | false | undefined {
    switch (mode) {
      case UIMaskClipMode.Shader:
        if (overlay) return (this._overlayShaderPass ??= this._createShaderPass(true));
        return (this._cameraShaderPass ??= this._createShaderPass(false));
      case UIMaskClipMode.Stencil:
        if (!this._stencilPass) {
          const stencil = UIStencilMaskHandler.get(engine);
          this._stencilPass = { stencil, prepare: (context) => stencil.prepare(context, this.planes) };
        }
        return this._stencilPass;
      case UIMaskClipMode.Skip:
        return false;
    }
  }

  private _createShaderPass(overlay: boolean): MaskPass {
    return {
      prepare: (context, element) =>
        UIShaderMaskHandler.get(context.camera.engine).prepare(context, element, this.shaderData!, overlay)
    };
  }
}
