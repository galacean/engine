import { Engine, PipelineStage, RenderQueueType, ShaderTagKey } from "@galacean/engine";
import type { Material, RenderElement, ShaderPass, SubShader } from "@galacean/engine";
import type { UIMaskDraw, UIMaskRenderData } from "./UIMaskRenderData";

const pipelineStageTag = ShaderTagKey.getByName("pipelineStage");
const uiMaskTag = ShaderTagKey.getByName("uiMask");

export enum UIMaskClipMode {
  None,
  Shader,
  Stencil,
  Skip
}

export function getForwardMaskMode(element: RenderElement): UIMaskClipMode {
  return (element._mask as UIMaskDraw | undefined)?.forwardMode ?? UIMaskClipMode.None;
}

export enum UIClipSupport {
  None = 0,
  Shader = 1,
  Stencil = 2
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
