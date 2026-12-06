import { Engine, PipelineStage, RenderQueueType, ShaderTagKey } from "@galacean/engine";
import type {
  MaskPass,
  Material,
  RenderElement,
  RenderMask,
  ShaderData,
  ShaderPass,
  SubShader
} from "@galacean/engine";
import type { ResolvedUIMask } from "./ResolvedUIMask";
import { UIShaderMaskHandler, type UIShaderMaskCache } from "./UIShaderMaskHandler";
import { UIStencilMaskHandler } from "./UIStencilMaskHandler";

const pipelineStageTag = ShaderTagKey.getByName("pipelineStage");
const uiMaskTag = ShaderTagKey.getByName("uiMask");

export enum UIMaskClipMode {
  None,
  Shader,
  Stencil,
  Skip
}

export enum UIClipSupport {
  None = 0,
  Shader = 1,
  Stencil = 2
}

/** The UI-specific mask plan attached to a submitted element. */
export interface UIMaskDraw extends RenderMask {
  readonly forwardMode: UIMaskClipMode;
}

/** Per-chain resolved clip data and cached MaskPass adapters for core's RenderMask protocol. */
export class UIMaskRenderData {
  readonly planes: ResolvedUIMask[] = [];
  shaderData: ShaderData | null = null;
  shaderCache?: UIShaderMaskCache;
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
        if (overlay) return (this._overlayShaderPass ??= this._createShaderPass(engine, true));
        return (this._cameraShaderPass ??= this._createShaderPass(engine, false));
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

  private _createShaderPass(engine: Engine, overlay: boolean): MaskPass {
    const handler = UIShaderMaskHandler.get(engine);
    return {
      prepare: (context, element) => handler.prepare(context, element, this.shaderData!, overlay)
    };
  }
}

export function getForwardMaskMode(element: RenderElement): UIMaskClipMode {
  return (element._mask as UIMaskDraw | undefined)?.forwardMode ?? UIMaskClipMode.None;
}

function selectUIClipMode(support: UIClipSupport, hasShaderClip: boolean): UIMaskClipMode {
  if (hasShaderClip && support & UIClipSupport.Shader) return UIMaskClipMode.Shader;
  return support & UIClipSupport.Stencil ? UIMaskClipMode.Stencil : UIMaskClipMode.Skip;
}

function getPassSupport(pass: ShaderPass, forward: boolean): UIClipSupport {
  let support = pass.getTagValue(uiMaskTag) === "Shader" ? UIClipSupport.Shader : UIClipSupport.None;
  if (forward) {
    const { ui, text } = Engine._builtinShaders;
    if (pass === ui.subShaders[0].passes[0] || pass === text.subShaders[0].passes[0]) {
      support |= UIClipSupport.Stencil;
    }
  }
  return support;
}

/** Overlay uses a shared mode. Camera picking checks whether any Forward pass can draw. */
export function getForwardUIClipSupport(subShader: SubShader, material: Material, overlay: boolean): UIClipSupport {
  let support: UIClipSupport | undefined;
  for (const pass of subShader.passes) {
    if (pass.getTagValue(pipelineStageTag) !== PipelineStage.Forward) continue;
    if (
      overlay &&
      pass._renderState._getRenderQueueByShaderData(pass._renderStateDataMap, material.shaderData) !==
        RenderQueueType.Transparent
    )
      continue;
    const passSupport = getPassSupport(pass, true);
    support = support === undefined ? passSupport : overlay ? support & passSupport : support | passSupport;
    if (overlay && !support) break;
  }
  return support ?? UIClipSupport.None;
}

/** Select masking after the canvas resolves the draw's SubShader. */
export function prepareUIMask(
  element: RenderElement,
  clip: UIMaskRenderData,
  overlay: boolean
): UIMaskDraw | undefined {
  if (!clip.planes.length) return;
  const { component, subShader, material } = element;
  const { engine } = component;
  const hasShaderClip = !!clip.shaderData;
  if (overlay) {
    const mode = selectUIClipMode(getForwardUIClipSupport(subShader, material, true), hasShaderClip);
    return clip.forForward(engine, mode, true);
  }

  const { passes } = subShader;
  if (passes.length === 1 && passes[0].getTagValue(pipelineStageTag) === PipelineStage.Forward) {
    const mode = selectUIClipMode(getPassSupport(passes[0], true), hasShaderClip);
    return clip.forForward(engine, mode, false);
  }

  const passModes: UIMaskClipMode[] = [];
  let forwardMode = UIMaskClipMode.None;
  for (const pass of passes) {
    const stage = pass.getTagValue(pipelineStageTag);
    const forward = stage === PipelineStage.Forward;
    let mode = selectUIClipMode(getPassSupport(pass, forward), hasShaderClip);
    if (forward) {
      if (
        mode === UIMaskClipMode.Stencil ||
        forwardMode === UIMaskClipMode.None ||
        (forwardMode === UIMaskClipMode.Skip && mode === UIMaskClipMode.Shader)
      ) {
        forwardMode = mode;
      }
    } else if (mode === UIMaskClipMode.Skip && stage !== PipelineStage.DepthOnly) {
      mode = UIMaskClipMode.None;
    }
    passModes.push(mode);
  }
  return clip.forCameraPasses(engine, forwardMode, passModes);
}
