import { Engine, PipelineStage, RenderQueueType, ShaderTagKey } from "@galacean/engine";
import type { Material, RenderElement, ShaderPass, SubShader } from "@galacean/engine";
import type { UIRenderer } from "../../UIRenderer";
import type { UIMask } from "../UIMask";

export const maxUIMaskDepth = 8;

const pipelineStageTag = ShaderTagKey.getByName("pipelineStage");
const uiMaskTag = ShaderTagKey.getByName("uiMask");

export enum UIMaskPassPlan {
  None,
  Skip,
  Shader,
  Stencil
}

export enum UIClipSupport {
  None = 0,
  Shader = 1,
  Stencil = 2
}

/** An empty Outside mask has no effect on sorting, batching or clipping. */
export function getEffectiveMask(element: RenderElement): UIMask | null {
  const mask = (element.component as UIRenderer)._mask;
  return mask?._masks.length ? mask : null;
}

function selectPlan(support: UIClipSupport, hasShaderClip: boolean): UIMaskPassPlan {
  if (hasShaderClip && support & UIClipSupport.Shader) return UIMaskPassPlan.Shader;
  return support & UIClipSupport.Stencil ? UIMaskPassPlan.Stencil : UIMaskPassPlan.Skip;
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

/** Only batched draws that exceed the compact shader need to request an attachment. */
export function needsForwardStencil(element: RenderElement): boolean {
  const mask = getEffectiveMask(element);
  if (!mask || mask._shaderData) return false;
  for (const pass of element.subShader.passes) {
    if (getMaskPassPlan(pass, mask) === UIMaskPassPlan.Stencil) return true;
  }
  return false;
}

/** All transparent Forward passes of an overlay draw must agree before it enters the queue. */
export function getOverlayMaskPlan(element: RenderElement): UIMaskPassPlan {
  const mask = getEffectiveMask(element);
  if (!mask) return UIMaskPassPlan.None;
  // A pre-bound mask has already passed the transparent Forward pass check at submission.
  if (mask._shaderData && element.shaderData === mask._shaderData) return UIMaskPassPlan.Shader;
  return selectPlan(getForwardUIClipSupport(element.subShader, element.material, true), !!mask._shaderData);
}

export function getMaskPassPlan(pass: ShaderPass, mask: UIMask): UIMaskPassPlan {
  const stage = pass.getTagValue(pipelineStageTag);
  const forward = stage === PipelineStage.Forward;
  const mode = selectPlan(getPassSupport(pass, forward), !!mask._shaderData);
  if (mode === UIMaskPassPlan.Skip && !forward && stage !== PipelineStage.DepthOnly) return UIMaskPassPlan.None;
  return mode;
}
