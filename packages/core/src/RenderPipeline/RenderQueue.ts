import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import { BasicResources, RenderStateElementMap } from "../BasicResources";
import { RenderQueueType, Shader } from "../shader";
import { ConstantBufferBindingPoint } from "../shader/enums/ConstantBufferBindingPoint";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { BatcherManager } from "./BatcherManager";
import { InstanceBuffer } from "./InstanceBuffer";
import { OverlapBatchSorter } from "./OverlapBatchSorter";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { Material } from "../material/Material";
import { RenderElement } from "./RenderElement";
import { RenderQueueMaskType } from "./enums/RenderQueueMaskType";

/**
 * @internal
 */
export class RenderQueue {
  /**
   * 不透明元素在状态键之后，是否再按前后距离排序（近的在前）。
   * @remarks
   * 状态键（priority / material / primitive / subPrimitive）仍是主键，所以合批与实例化分组不受影响；
   * 距离键只在同一状态组内部打破平局，作用是让深度缓冲尽早写入近处几何，
   * 使被遮挡像素在 early-Z 阶段就被丢弃，不进入片元着色器。
   * 默认开启。若项目依赖旧的提交顺序（例如没有显式设置 priority 的自定义模板序列），
   * 可置为 false 恢复「仅按材质排序」的旧行为。
   */
  static sortOpaqueByDistance = true;

  /**
   * 半透明元素在同一 priority 内，是否先按贴图分组，再按距离排序。
   * @remarks
   * 默认关闭，因为它改变绘制顺序语义：开启后，同一 priority 内的前后遮挡关系不再保留。
   * 选择开启的 2D 项目必须把每个 (图层, 贴图) 组合编码成唯一的 priority，
   * 让「层内前后关系」留在同一组内，贴图分组只作用于组与组之间。
   * 开启后，同一 priority 内相邻元素共用贴图的概率明显变高；而 chunk 合批只合并相邻元素，
   * 因此 draw call 数量下降。
   */
  static sortTransparentByTexture = false;

  /**
   * 半透明队列在按距离排好之后，是否再做一次重叠感知排序。
   * @remarks
   * 只调整「包围盒互不重叠」的元素顺序，能带来更少的 draw call：
   * 先说清视觉顺序（priority → 距离 → subDistancePriority），再让同材质同贴图
   * 但不重叠的元素靠到一起。重叠的元素、Spine / 粒子 / 遮罩这类有内部顺序要求的元素
   * 一律保持原位，所以对 alpha 混合结果没有影响。
   * 默认开启。若项目依赖「严格按提交顺序绘制」的特殊效果，可置为 false 关闭。
   */
  static sortTransparentByOverlap = true;

  /**
   * 半透明队列是否用 `RenderElement.sortY`（世界 Y）做同层内排序，即 2.5D 模式。
   * @remarks
   * 由管线每帧按 {@link BaseRenderPipeline.sort2DByY} 写入。关闭时排序键退回
   * `priority → 距离`，也就是改动前的行为。
   */
  static sort2DByY = false;

  static compareForOpaque(a: RenderElement, b: RenderElement): number {
    // 状态键优先：它们决定哪些元素能被合批 / 实例化到一起。
    // subPrimitive.start 放进键里，保证同一网格的多个实例（在 MeshRenderer._canBatch 中按引用比较）
    // 不会被距离键插队打散。
    const stateOrder =
      a.priority - b.priority ||
      a.material.instanceId - b.material.instanceId ||
      a.primitive.instanceId - b.primitive.instanceId ||
      a.subPrimitive.start - b.subPrimitive.start;

    return stateOrder || (RenderQueue.sortOpaqueByDistance ? b.distanceForSort - a.distanceForSort : 0);
  }

  static compareForTransparent(a: RenderElement, b: RenderElement): number {
    // 2D 图层键先于 priority：2D 项目用 (sortLayer, orderInLayer) 表达层级，
    // 3D 与 UI 内容这两个字段恒为 0，排序结果与改动前一致。
    const layerOrder = a.sortLayer - b.sortLayer || a.orderInLayer - b.orderInLayer;
    if (layerOrder) {
      return layerOrder;
    }

    // 2.5D 模式：同层内按世界 Y 排序，Y 小的后画（更靠近镜头，压在上面）
    if (RenderQueue.sort2DByY) {
      const yOrder = b.sortY - a.sortY;
      if (yOrder) {
        return yOrder;
      }
    }

    const priorityOrder = a.priority - b.priority;
    if (priorityOrder) {
      return priorityOrder;
    }

    // 重叠感知排序开着时忽略贴图分组：两者都要改同一段顺序，同时开启会互相破坏
    if (RenderQueue.sortTransparentByTexture && !RenderQueue.sortTransparentByOverlap) {
      // 没有贴图的元素（网格材质）在组内保持排在最前
      const textureOrder = (a.texture?.instanceId ?? -1) - (b.texture?.instanceId ?? -1);
      if (textureOrder) {
        return textureOrder;
      }
    }

    return b.distanceForSort - a.distanceForSort || a.subDistancePriority - b.subDistancePriority;
  }

  readonly elements = new Array<RenderElement>();
  readonly batchedElements = new Array<RenderElement>();
  rendererUpdateFlag = ContextRendererUpdateFlag.None;

  constructor(public renderQueueType: RenderQueueType) {}

  pushRenderElement(element: RenderElement): void {
    this.elements.push(element);
  }

  sortBatch(compareFunc: (a: RenderElement, b: RenderElement) => number, batcherManager: BatcherManager): void {
    // 原生 sort（V8 的 TimSort）是稳定排序，且对逐帧渲染产生的近有序数组退化为 O(n)。
    // 稳定性在这里有用：键相等的元素保持入队顺序，合批边界不再逐帧抖动
    //（原来的自写快排不稳定，键相等的元素可能在帧之间换位）。
    this.elements.sort(compareFunc);
    // 半透明队列再做一次重叠感知排序：视觉顺序已在上面定好，这一步只把不重叠的元素靠拢
    if (this.renderQueueType === RenderQueueType.Transparent && RenderQueue.sortTransparentByOverlap) {
      OverlapBatchSorter.sort(this.elements);
    }
    this.batch(batcherManager);
  }

  batch(batcherManager: BatcherManager): void {
    batcherManager.batch(this.elements, this.batchedElements);
  }

  /**
   * 绘制队列。
   * @param context - 渲染上下文
   * @param pipelineStageTagValue - 只绘制该 stage 的 pass
   * @param maskType - 遮罩绘制模式
   * @param filter - 返回 false 的元素跳过，用于延迟管线把 `forwardOnly` 材质踢出 G-buffer
   */
  render(
    context: RenderContext,
    pipelineStageTagValue: string,
    maskType: RenderQueueMaskType = RenderQueueMaskType.No,
    filter?: (material: Material) => boolean
  ): void {
    const batchedElements = this.batchedElements;
    const length = batchedElements.length;
    if (length === 0) {
      return;
    }

    const { engine, instanceId: cameraId, shaderData: cameraData } = context.camera;
    const scene = context.camera.scene!;
    const { instanceId: sceneId, shaderData: sceneData, _maskManager: maskManager } = scene;
    const renderCount = engine._renderCount;
    const rhi = engine._hardwareRenderer;
    const pipelineStageKey = RenderContext.pipelineStageKey;
    const renderQueueType = this.renderQueueType;
    const needMaskType = maskType !== RenderQueueMaskType.No;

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

      // 过滤只影响是否提交 draw call，不能提前跳过上面的变换刷新：
      // 否则被过滤的元素整帧拿到的还是旧矩阵（延迟管线里 forwardOnly 材质会因此画在原点）
      if (filter && !filter(material)) {
        continue;
      }

      // Resolve mask render states
      const maskInteraction = component._maskInteraction;
      const needMaskInteraction = maskInteraction !== SpriteMaskInteraction.None;
      let customStates: RenderStateElementMap | null = null;

      if (needMaskType) {
        customStates = BasicResources.getMaskTypeRenderStates(maskType);
      } else {
        if (needMaskInteraction) {
          maskManager.drawMask(context, pipelineStageTagValue, component._maskLayer);
          customStates = BasicResources.getMaskInteractionRenderStates(maskInteraction);
        } else {
          maskManager.isReadStencil(material) && maskManager.clearMask(context, pipelineStageTagValue);
        }
        maskManager.isStencilWritten(material) && (maskManager.hasStencilWritten = true);
      }

      const { shaderData: renderElementShaderData } = curElement;
      const shaderPasses = curElement.subShader.passes;
      const { shaderData: rendererData, instanceId: rendererId } = component;
      const { shaderData: materialData, instanceId: materialId } = material;

      // Build compile macros
      const compileMacros = Shader._compileMacros;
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
        if (!needMaskType) {
          const passQueueType = renderState._getRenderQueueByShaderData(shaderPass._renderStateDataMap, materialData);
          if (passQueueType !== renderQueueType) {
            continue;
          }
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
          customStates,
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

  clear(): void {
    this.elements.length = 0;
    this.batchedElements.length = 0;
  }

  destroy(): void {}
}
