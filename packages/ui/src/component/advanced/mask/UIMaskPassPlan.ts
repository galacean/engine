import { Engine, PipelineStage, RenderQueueType, ShaderTagKey } from "@galacean/engine";
import type { Material, RenderElement, ShaderPass, SubShader } from "@galacean/engine";
import type { UIMaskChain } from "./UIMaskChain";
export { maxUIMaskDepth } from "./UIMaskShaderData";

const pipelineStageTag = ShaderTagKey.getByName("pipelineStage");
const uiMaskTag = ShaderTagKey.getByName("uiMask");

/** Ordered by the attachment a camera must prepare for its most demanding Forward pass. */
export enum UIMaskPassPlan {
  None,
  Skip,
  Shader,
  /** Built-in Forward pass for chains exceeding compact shader capacity. */
  PreferStencil,
  /** Direct overlays leave the screen stencil untouched. */
  Extended,
  /** Final modes for multisampled overlays without a stencil attachment. */
  AlphaPair,
  ClipPair,
  Coverage
}

export enum UIClipSupport {
  None = 0,
  Shader = 1,
  Stencil = 2
}

/** The UI-specific mask plan attached to a submitted element. */
export interface UIMaskDraw {
  readonly clip: UIMaskChain;
  readonly forwardPlan: UIMaskPassPlan;
  readonly passPlans?: readonly UIMaskPassPlan[];
}

export function getForwardMaskPlan(element: RenderElement): UIMaskPassPlan {
  return (element._mask as UIMaskDraw | undefined)?.forwardPlan ?? UIMaskPassPlan.None;
}

function selectPlan(support: UIClipSupport, hasShaderClip: boolean): UIMaskPassPlan {
  if (hasShaderClip && support & UIClipSupport.Shader) return UIMaskPassPlan.Shader;
  return support & UIClipSupport.Stencil ? UIMaskPassPlan.PreferStencil : UIMaskPassPlan.Skip;
}

function getPassSupport(pass: ShaderPass, forward = true): UIClipSupport {
  let support = pass.getTagValue(uiMaskTag) === "Shader" ? UIClipSupport.Shader : UIClipSupport.None;
  if (!forward) return support;
  const { ui, text } = Engine._builtinShaders;
  if (pass === ui.subShaders[0].passes[0] || pass === text.subShaders[0].passes[0]) support |= UIClipSupport.Stencil;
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
    const passSupport = getPassSupport(pass);
    support = support === undefined ? passSupport : overlay ? support & passSupport : support | passSupport;
    if (overlay && !support) break;
  }
  return support ?? UIClipSupport.None;
}

/** Select masking after the canvas resolves the draw's SubShader. */
export function prepareUIMask(element: RenderElement, clip: UIMaskChain, overlay: boolean): UIMaskDraw | undefined {
  if (!clip.planes.length) return;
  const { subShader, material } = element;
  const hasShaderClip = !!clip.shaderData;
  if (overlay) {
    return clip.forForward(selectPlan(getForwardUIClipSupport(subShader, material, true), hasShaderClip));
  }
  const { passes } = subShader;
  if (passes.length === 1 && passes[0].getTagValue(pipelineStageTag) === PipelineStage.Forward) {
    return clip.forForward(selectPlan(getPassSupport(passes[0]), hasShaderClip));
  }
  const passPlans: UIMaskPassPlan[] = [];
  let forwardPlan = UIMaskPassPlan.None;
  for (const pass of passes) {
    const stage = pass.getTagValue(pipelineStageTag);
    const forward = stage === PipelineStage.Forward;
    let mode = selectPlan(getPassSupport(pass, forward), hasShaderClip);
    if (forward) {
      // Any Forward pass that prefers stencil requests the attachment for this camera.
      forwardPlan = Math.max(forwardPlan, mode);
    } else if (mode === UIMaskPassPlan.Skip && stage !== PipelineStage.DepthOnly) {
      mode = UIMaskPassPlan.None;
    }
    passPlans.push(mode);
  }
  return { clip, forwardPlan, passPlans };
}
