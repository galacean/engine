import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import { BasicResources, RenderStateElementMap } from "../BasicResources";
import { Utils } from "../Utils";
import type { ShaderData, ShaderPass } from "../shader";
import {
  BlendFactor,
  BlendOperation,
  ColorWriteMask,
  RenderQueueType,
  RenderStateElementKey,
  Shader,
  ShaderMacro
} from "../shader";
import { ConstantBufferBindingPoint } from "../shader/enums/ConstantBufferBindingPoint";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { BatcherManager } from "./BatcherManager";
import { InstanceBuffer } from "./InstanceBuffer";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { RenderElement } from "./RenderElement";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";

/**
 * @internal
 */
export class RenderQueue {
  private static readonly _uiMaskMacro = ShaderMacro.getByName("RENDERER_UI_MASK");
  private static readonly _disabledStencil = {
    [RenderStateElementKey.StencilStateEnabled]: false
  } as RenderStateElementMap;

  static compareForOpaque(a: RenderElement, b: RenderElement): number {
    return (
      a.priority - b.priority ||
      a.material.instanceId - b.material.instanceId ||
      a.primitive.instanceId - b.primitive.instanceId
    );
  }

  static compareForTransparent(a: RenderElement, b: RenderElement): number {
    return (
      a.priority - b.priority || b.distanceForSort - a.distanceForSort || a.subDistancePriority - b.subDistancePriority
    );
  }

  readonly elements = new Array<RenderElement>();
  readonly batchedElements = new Array<RenderElement>();
  rendererUpdateFlag = ContextRendererUpdateFlag.None;
  constructor(public renderQueueType: RenderQueueType) {}

  pushRenderElement(element: RenderElement): void {
    this.elements.push(element);
  }

  sortBatch(compareFunc: Function, batcherManager: BatcherManager): void {
    Utils._quickSort(this.elements, 0, this.elements.length, compareFunc);
    this.batch(batcherManager);
  }

  batch(batcherManager: BatcherManager): void {
    batcherManager.batch(this.elements, this.batchedElements);
  }

  needsUIStencil(stage: string, element: RenderElement, firstPass = 0, endPass = Infinity): boolean {
    if (!element._uiClip?.planes.length) return false;
    const passes = element.subShader.passes;
    for (let i = firstPass; i < Math.min(endPass, passes.length); i++) {
      const pass = passes[i];
      if (this._matchesPass(pass, stage, element.material.shaderData) && element._needsUIStencil(pass)) return true;
    }
    return false;
  }

  isSourceOver(
    element: RenderElement,
    stage: string,
    firstPass = 0,
    endPass = element.subShader.passes.length
  ): boolean {
    const data = element.material.shaderData;
    const passes = element.subShader.passes;
    for (let i = firstPass; i < endPass; i++) {
      const pass = passes[i];
      if (!this._matchesPass(pass, stage, data)) continue;
      const blend = pass._renderState.blendState;
      blend._applyShaderDataValue(
        pass._renderStateDataMap,
        data,
        element.shaderData ?? element._uiClip?.shaderData ?? undefined
      );
      const target = blend.targetBlendState;
      if (
        !target.enabled ||
        target.colorWriteMask !== ColorWriteMask.All ||
        target.colorBlendOperation !== BlendOperation.Add ||
        target.alphaBlendOperation !== BlendOperation.Add ||
        target.destinationColorBlendFactor !== BlendFactor.OneMinusSourceAlpha ||
        target.sourceAlphaBlendFactor !== BlendFactor.One ||
        target.destinationAlphaBlendFactor !== BlendFactor.OneMinusSourceAlpha ||
        // BlendFactor.One does not bound the source RGB by its alpha.
        target.sourceColorBlendFactor !== BlendFactor.SourceAlpha
      )
        return false;
    }
    return true;
  }

  render(
    context: RenderContext,
    pipelineStageTagValue: string,
    maskType: RenderQueueMaskType = RenderQueueMaskType.No,
    start = 0,
    end = this.batchedElements.length,
    ignoreMaterialStencil = false,
    firstPass = 0,
    endPass = Infinity
  ): void {
    const batchedElements = this.batchedElements;
    if (start >= end) {
      return;
    }

    const { engine, instanceId: cameraId, shaderData: cameraData } = context.camera;
    const scene = context.camera.scene!;
    const { instanceId: sceneId, shaderData: sceneData, _maskManager: maskManager } = scene;
    const renderCount = engine._renderCount;
    const rhi = engine._hardwareRenderer;
    const needMaskType = maskType !== RenderQueueMaskType.No;
    for (let i = start; i < end; i++) {
      const curElement = batchedElements[i];
      const { component, material } = curElement;
      const isInstanced = curElement.instancedRenderers.length > 0;

      // Update transform shader data
      // Instancing packs per-renderer transforms into the instance UBO at draw time, so skip here
      if (!isInstanced) {
        if (this.rendererUpdateFlag & ContextRendererUpdateFlag.WorldViewMatrix) {
          component._updateTransformShaderData(context, false);
        } else if (this.rendererUpdateFlag & ContextRendererUpdateFlag.ProjectionMatrix) {
          component._updateTransformShaderData(context, true);
        }
      }

      // A text draw supplies its glyph atlas; the scope supplies shared mask uniforms.
      const clipData = curElement._uiClip?.shaderData;
      const inheritedData = curElement.shaderData ? (clipData ?? undefined) : undefined;
      const renderElementShaderData = curElement.shaderData ?? clipData ?? undefined;
      const shaderPasses = curElement.subShader.passes;
      const { shaderData: rendererData, instanceId: rendererId } = component;
      const { shaderData: materialData, instanceId: materialId } = material;

      const compileMacros = Shader._compileMacros;

      const passEnd = i === end - 1 ? Math.min(endPass, shaderPasses.length) : shaderPasses.length;
      for (let j = i === start ? firstPass : 0; j < passEnd; j++) {
        const shaderPass = shaderPasses[j];
        if (!this._matchesPass(shaderPass, pipelineStageTagValue, materialData, needMaskType)) continue;
        const renderState = shaderPass._renderState;
        let customStates: RenderStateElementMap | null = null;
        // Resolve mask render states
        const maskInteraction = component._maskInteraction;
        const needMaskInteraction = maskInteraction !== SpriteMaskInteraction.None;

        if (needMaskType) {
          customStates = BasicResources.getMaskTypeRenderStates(maskType);
        } else if (curElement._needsUIStencil(shaderPass)) {
          customStates = maskManager.drawUIMasks(context, pipelineStageTagValue, curElement, shaderPass);
          if (!customStates) continue;
        } else {
          if (curElement._uiClip === null && needMaskInteraction) {
            maskManager.drawMask(context, pipelineStageTagValue, component._maskLayer);
            customStates = BasicResources.getMaskInteractionRenderStates(maskInteraction);
          } else {
            maskManager.clearUIMasks(context);
            if (!ignoreMaterialStencil && maskManager.isReadStencil(shaderPass, materialData)) {
              maskManager.clearMask(context, pipelineStageTagValue);
            }
          }
          context.stencilAttachment._hasStencilWritten ||=
            !ignoreMaterialStencil && maskManager.isStencilWritten(shaderPass, materialData);
        }

        // Build compile macros
        ShaderMacroCollection.unionCollection(
          component._globalShaderMacro,
          materialData._macroCollection,
          compileMacros
        );
        ShaderMacroCollection.unionCollection(compileMacros, engine._macroCollection, compileMacros);

        if (clipData && shaderPass.getTagValue(RenderElement._uiMaskTag) === "Shader") {
          compileMacros.enable(RenderQueue._uiMaskMacro);
        }
        if (isInstanced) {
          compileMacros.enable(InstanceBuffer.gpuInstanceMacro);
        }

        const program = shaderPass._getShaderProgram(engine, compileMacros);
        if (!program.isValid) {
          continue;
        }

        const switchProgram = program.bind();
        const switchRenderCount = renderCount !== program._uploadRenderCount;

        // Upload uniforms (cache-aware per block). Renderer block carries plain samplers/arrays
        // even on the instanced path (GLSL forbids them in UBOs); `_canBatch` ensures the whole
        // batch agrees on those, so the leader's values are correct for the draw call
        if (switchRenderCount) {
          program.regroupUniformBlocks();
          program.uploadAll(program.sceneUniformBlock, sceneData);
          program.uploadAll(program.cameraUniformBlock, cameraData);
          program.uploadAll(program.rendererUniformBlock, rendererData);
          program._uploadRendererId = isInstanced ? -1 : rendererId;
          program.uploadAll(program.materialUniformBlock, materialData);
          renderElementShaderData &&
            program.uploadAll(program.renderElementUniformBlock, renderElementShaderData, inheritedData);
          // UnGroup textures should upload default value, texture uint maybe change by logic of texture bind
          program.uploadUnGroupTextures();
          program._uploadSceneId = sceneId;
          program._uploadCameraId = cameraId;
          program._uploadMaterialId = materialId;
          program._uploadRenderCount = renderCount;
        } else {
          if (program._uploadSceneId !== sceneId) {
            program.uploadAll(program.sceneUniformBlock, sceneData);
            program._uploadSceneId = sceneId;
          } else if (switchProgram) {
            program.uploadTextures(program.sceneUniformBlock, sceneData);
          }

          if (program._uploadCameraId !== cameraId) {
            program.uploadAll(program.cameraUniformBlock, cameraData);
            program._uploadCameraId = cameraId;
          } else if (switchProgram) {
            program.uploadTextures(program.cameraUniformBlock, cameraData);
          }

          if (isInstanced) {
            // Different batches may have different leaders, re-upload every time
            program.uploadAll(program.rendererUniformBlock, rendererData);
            program._uploadRendererId = -1;
          } else if (program._uploadRendererId !== rendererId) {
            program.uploadAll(program.rendererUniformBlock, rendererData);
            program._uploadRendererId = rendererId;
          } else if (switchProgram) {
            program.uploadTextures(program.rendererUniformBlock, rendererData);
          }

          if (program._uploadMaterialId !== materialId) {
            program.uploadAll(program.materialUniformBlock, materialData);
            program._uploadMaterialId = materialId;
          } else if (switchProgram) {
            program.uploadTextures(program.materialUniformBlock, materialData);
          }

          renderElementShaderData &&
            program.uploadAll(program.renderElementUniformBlock, renderElementShaderData, inheritedData);

          // We only consider switchProgram case, because UnGroup texture's value is always default
          if (switchProgram) {
            program.uploadUnGroupTextures();
          }
        }
        program.uploadMultiGroupUniforms(
          sceneData,
          cameraData,
          rendererData,
          materialData,
          renderElementShaderData,
          inheritedData
        );

        // Apply render state
        renderState._applyStates(
          engine,
          component._isFrontFaceInvert(),
          shaderPass._renderStateDataMap,
          material.shaderData,
          customStates ?? (ignoreMaterialStencil ? RenderQueue._disabledStencil : null),
          renderElementShaderData
        );
        // Draw
        const layout = program._instanceLayout;
        if (isInstanced && layout) {
          const { primitive, subPrimitive, instancedRenderers } = curElement;
          const totalCount = instancedRenderers.length;
          const maxCount = layout.instanceMaxCount;
          const instanceBuffer = engine._batcherManager.instanceBuffer;

          instanceBuffer.setLayout(layout);
          rhi.bindUniformBufferBase(ConstantBufferBindingPoint.RendererInstance, instanceBuffer.buffer._platformBuffer);
          for (let start = 0; start < totalCount; start += maxCount) {
            const count = Math.min(maxCount, totalCount - start);
            instanceBuffer.upload(instancedRenderers, start, count);
            primitive.instanceCount = count;
            rhi.drawPrimitive(primitive, subPrimitive, program);
          }
          primitive.instanceCount = 0;
        } else {
          rhi.drawPrimitive(curElement.primitive, curElement.subPrimitive, program);
        }
      }
    }

    this.rendererUpdateFlag = ContextRendererUpdateFlag.None;
  }

  private _matchesPass(pass: ShaderPass, stage: string, materialData: ShaderData, maskWriter = false): boolean {
    return (
      pass.getTagValue(RenderContext.pipelineStageKey) === stage &&
      (maskWriter ||
        pass._renderState._getRenderQueueByShaderData(pass._renderStateDataMap, materialData) === this.renderQueueType)
    );
  }

  clear(): void {
    this.elements.length = 0;
    this.batchedElements.length = 0;
  }

  destroy(): void {}
}
