import { Engine, PipelineStage, RenderQueueType, ShaderTagKey } from "@galacean/engine";
import type { Material, Matrix, RenderElement, ShaderData, ShaderPass, SubShader, Vector4 } from "@galacean/engine";
import type { ResolvedUIMask } from "./ResolvedUIMask";
import { prepareUIMaskShaderData, type UIShaderMaskCache } from "./UIMaskShaderData";

export const maxUIMaskDepth = 8;

const pipelineStageTag = ShaderTagKey.getByName("pipelineStage");
const uiMaskTag = ShaderTagKey.getByName("uiMask");

/** Chosen once when the canvas submits an element. At draw time the handler uses the stencil bits available on the bound attachment. */
export enum UIMaskPassPlan {
  None,
  Shader,
  /** Built-in Forward pass. Use extended shader clipping if the attachment bits are already occupied. */
  PreferStencil,
  Skip
}

export enum UIClipSupport {
  None = 0,
  Shader = 1,
  Stencil = 2
}

/** The UI-specific mask plan attached to a submitted element. */
export interface UIMaskDraw {
  readonly clip: UIMaskRenderData;
  readonly forwardPlan: UIMaskPassPlan;
  readonly passPlans?: readonly UIMaskPassPlan[];
}

/** Resolved clip data shared by receivers of the same mask chain. */
export class UIMaskRenderData {
  readonly planes: ResolvedUIMask[] = [];
  shaderData: ShaderData | null = null;
  shaderCache?: UIShaderMaskCache;
  private readonly _forwardDraws: UIMaskDraw[] = [];

  constructor(readonly id: number) {}

  get hasShaderClip(): boolean {
    return this.shaderData !== null;
  }

  prepareShaderData(bounds: Vector4, vp: Matrix | null): void {
    const cache = prepareUIMaskShaderData(this.planes, bounds, vp, this.shaderCache);
    if (cache) this.shaderCache = cache;
    this.shaderData = cache?.shaderData ?? null;
  }

  forForward(mode: UIMaskPassPlan): UIMaskDraw {
    return (this._forwardDraws[mode] ??= { clip: this, forwardPlan: mode });
  }
}

export function getForwardMaskPlan(element: RenderElement): UIMaskPassPlan {
  return (element._mask as UIMaskDraw | undefined)?.forwardPlan ?? UIMaskPassPlan.None;
}

function selectPlan(support: UIClipSupport, hasShaderClip: boolean): UIMaskPassPlan {
  if (hasShaderClip && support & UIClipSupport.Shader) return UIMaskPassPlan.Shader;
  return support & UIClipSupport.Stencil ? UIMaskPassPlan.PreferStencil : UIMaskPassPlan.Skip;
}

function getPassSupport(pass: ShaderPass, forward: boolean): UIClipSupport {
  let support = pass.getTagValue(uiMaskTag) === "Shader" ? UIClipSupport.Shader : UIClipSupport.None;
  if (forward) {
    const { ui, text } = Engine._builtinShaders;
    if (pass === ui.subShaders[0].passes[0] || pass === text.subShaders[0].passes[0]) support |= UIClipSupport.Stencil;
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
  const { subShader, material } = element;
  const { hasShaderClip } = clip;
  if (overlay) {
    return clip.forForward(selectPlan(getForwardUIClipSupport(subShader, material, true), hasShaderClip));
  }
  const { passes } = subShader;
  if (passes.length === 1 && passes[0].getTagValue(pipelineStageTag) === PipelineStage.Forward) {
    return clip.forForward(selectPlan(getPassSupport(passes[0], true), hasShaderClip));
  }
  const passPlans: UIMaskPassPlan[] = [];
  let forwardPlan = UIMaskPassPlan.None;
  for (const pass of passes) {
    const stage = pass.getTagValue(pipelineStageTag);
    const forward = stage === PipelineStage.Forward;
    let mode = selectPlan(getPassSupport(pass, forward), hasShaderClip);
    if (forward) {
      if (
        mode === UIMaskPassPlan.PreferStencil ||
        forwardPlan === UIMaskPassPlan.None ||
        (forwardPlan === UIMaskPassPlan.Skip && mode === UIMaskPassPlan.Shader)
      ) {
        forwardPlan = mode;
      }
    } else if (mode === UIMaskPassPlan.Skip && stage !== PipelineStage.DepthOnly) {
      mode = UIMaskPassPlan.None;
    }
    passPlans.push(mode);
  }
  return { clip, forwardPlan, passPlans };
}
