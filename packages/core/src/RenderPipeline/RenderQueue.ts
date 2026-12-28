import { Vector4 } from "@galacean/engine-math";
import { Utils } from "../Utils";
import { RenderQueueType } from "../shader";
import { ConstantBufferBindingPoint } from "../shader/enums/ConstantBufferBindingPoint";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { prepareMaterialStencil, RenderStateOverrideFlags, type RenderStateOverrides } from "./MaskManager";
import { MaskType } from "./enums/MaskType";
import { PipelineStage } from "./enums/PipelineStage";
import { BatcherManager } from "./BatcherManager";
import { InstanceBuffer } from "./InstanceBuffer";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import type { RenderElement } from "./RenderElement";
import type { RenderStateElementMap } from "../shader/enums/RenderStateElementKey";

/**
 * @internal
 */
export class RenderQueue {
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
  private readonly _compileMacros = new ShaderMacroCollection();
  private readonly _overrides: RenderStateOverrides = { scissor: new Vector4(), stencil: {} };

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

  /** A mask geometry draw supplies its own transient states and bypasses receiver dispatch. */
  render(context: RenderContext, pipelineStageTagValue: string, overrideStates?: RenderStateElementMap): void {
    const batchedElements = this.batchedElements;
    const length = batchedElements.length;
    if (length === 0) {
      return;
    }

    const { engine, instanceId: cameraId, shaderData: cameraData } = context.camera;
    const scene = context.camera.scene!;
    const { instanceId: sceneId, shaderData: sceneData } = scene;
    const maskManager = pipelineStageTagValue === PipelineStage.Forward ? scene._maskManager : null;
    const renderCount = engine._renderCount;
    const rhi = engine._hardwareRenderer;
    const pipelineStageKey = RenderContext.pipelineStageKey;
    const renderQueueType = this.renderQueueType;

    for (let i = 0; i < length; i++) {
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

      const { shaderData: renderElementShaderData } = curElement;
      const shaderPasses = curElement.subShader.passes;
      const { shaderData: rendererData, instanceId: rendererId } = component;
      const { shaderData: materialData, instanceId: materialId } = material;

      // Build compile macros once per element using this queue's own scratch collection so nested mask draws cannot clobber it.
      const compileMacros = this._compileMacros;
      ShaderMacroCollection.unionCollection(component._globalShaderMacro, materialData._macroCollection, compileMacros);
      ShaderMacroCollection.unionCollection(compileMacros, engine._macroCollection, compileMacros);
      if (isInstanced) {
        compileMacros.enable(InstanceBuffer.gpuInstanceMacro);
      }

      for (let j = 0, m = shaderPasses.length; j < m; j++) {
        const shaderPass = shaderPasses[j];
        if (shaderPass.getTagValue(pipelineStageKey) !== pipelineStageTagValue) {
          continue;
        }

        const renderState = shaderPass._renderState;
        if (!overrideStates) {
          const passQueueType = renderState._getRenderQueueByShaderData(shaderPass._renderStateDataMap, materialData);
          if (passQueueType !== renderQueueType) {
            continue;
          }
        }

        let states = overrideStates;
        let scissor: Vector4 | undefined;
        if (maskManager) {
          if (!states && component._maskType !== MaskType.None) {
            const overrides = this._overrides;
            const flags = maskManager.drawMask(context, curElement, shaderPass, overrides);
            if (flags === undefined) continue;
            if (flags & RenderStateOverrideFlags.Scissor) scissor = overrides.scissor;
            if (flags & RenderStateOverrideFlags.Stencil) states = overrides.stencil;
          }
          prepareMaterialStencil(context, shaderPass, materialData, states);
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
          renderElementShaderData && program.uploadAll(program.renderElementUniformBlock, renderElementShaderData);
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

          renderElementShaderData && program.uploadAll(program.renderElementUniformBlock, renderElementShaderData);

          // We only consider switchProgram case, because UnGroup texture's value is always default
          if (switchProgram) {
            program.uploadUnGroupTextures();
          }
        }
        program.uploadMultiGroupUniforms(sceneData, cameraData, rendererData, materialData, renderElementShaderData);

        // Apply render state
        renderState._applyStates(
          engine,
          component._isFrontFaceInvert(),
          shaderPass._renderStateDataMap,
          material.shaderData,
          states,
          renderElementShaderData
        );

        // Keep the same clip across all instance batches for this element.
        if (scissor) rhi.scissor(scissor.x, scissor.y, scissor.z, scissor.w);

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

        if (scissor) {
          const viewport = rhi.currentViewport;
          rhi.scissor(viewport.x, viewport.y, viewport.z, viewport.w);
        }
      }
    }

    this.rendererUpdateFlag = ContextRendererUpdateFlag.None;
  }

  clear(): void {
    this.elements.length = 0;
    this.batchedElements.length = 0;
  }

  destroy(): void {}
}
