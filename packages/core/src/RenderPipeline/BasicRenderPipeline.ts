import { Vector2 } from "@galacean/engine-math";
import { Background } from "../Background";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Logger } from "../base/Logger";
import { BackgroundMode } from "../enums/BackgroundMode";
import { BackgroundTextureFillMode } from "../enums/BackgroundTextureFillMode";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { CameraEnvironmentFlags } from "../enums/CameraEnvironmentFlags";
import { DepthTextureMode } from "../enums/DepthTextureMode";
import { ReplacementFailureStrategy } from "../enums/ReplacementFailureStrategy";
import { FogMode } from "../environment/enums/FogMode";
import { FogVolumetricPass } from "../environment/FogVolumetricPass";
import { ScalableAmbientObscurancePass } from "../lighting/ambientOcclusion/ScalableAmbientObscurancePass";
import { FinalPass } from "../postProcess";
import { RenderBufferLoadAction, RenderBufferStoreAction } from "../renderingHardwareInterface";
import { Shader } from "../shader/Shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { ShaderProperty } from "../shader/ShaderProperty";
import { SubShader } from "../shader/SubShader";
import { RenderQueueType } from "../shader/enums/RenderQueueType";
import { CascadedShadowCasterPass } from "../shadow/CascadedShadowCasterPass";
import { ShadowType } from "../shadow/enum/ShadowType";
import {
  RenderTarget,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../texture";
import { Blitter } from "./Blitter";
import { CullingResults } from "./CullingResults";
import { DepthOnlyPass } from "./DepthOnlyPass";
import { OpaqueTexturePass } from "./OpaqueTexturePass";
import { PipelineUtils } from "./PipelineUtils";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { RenderElement } from "./RenderElement";
import { PipelineStage } from "./enums/PipelineStage";
/**
 * Basic render pipeline.
 */
export class BasicRenderPipeline {
  private static _backgroundColorProperty = ShaderProperty.getByName("material_BaseColor");

  /** @internal */
  _cullingResults: CullingResults;

  private _camera: Camera;
  private _lastCanvasSize = new Vector2();

  private _internalColorTarget: RenderTarget | null = null;
  private _copyDepthTarget: RenderTarget | null = null;
  private _cascadedShadowCasterPass: CascadedShadowCasterPass;
  private _depthOnlyPass: DepthOnlyPass;
  private _saoPass: ScalableAmbientObscurancePass;
  private _fogVolumetricPass: FogVolumetricPass | null = null;
  private _opaqueTexturePass: OpaqueTexturePass;
  private _finalPass: FinalPass;
  private _copyBackgroundTexture: Texture2D | null;
  private _shouldCopyBackgroundColor = false;
  private _effectiveDepthMode = DepthTextureMode.None;
  private _hasWarnedCopyDepth = false;

  /**
   * Create a basic render pipeline.
   * @param camera - Camera
   */
  constructor(camera: Camera) {
    this._camera = camera;
    const { engine } = camera;
    const shaders = Engine._builtinShaders;
    this._cullingResults = new CullingResults();
    this._cascadedShadowCasterPass = new CascadedShadowCasterPass(camera);
    this._depthOnlyPass = new DepthOnlyPass(engine);
    this._saoPass = new ScalableAmbientObscurancePass(engine, shaders.scalableAmbientOcclusion);
    this._opaqueTexturePass = new OpaqueTexturePass(engine);
    this._finalPass = new FinalPass(engine, shaders.finalSRGB, shaders.finalAntiAliasing);
  }

  /**
   * Destroy internal resources.
   */
  destroy(): void {
    this._cullingResults.destroy();
    this._cascadedShadowCasterPass.release();
    const shaderData = this._camera.shaderData;
    shaderData.setTexture(Camera._cameraDepthTextureProperty, null);
    shaderData.setTexture(Camera._cameraOpaqueTextureProperty, null);
    this._depthOnlyPass.release();
    this._camera.engine._renderTargetPool.freeRenderTarget(this._copyDepthTarget);
    this._copyDepthTarget = null;
    this._saoPass.destroy(this._camera);
    this._fogVolumetricPass?.destroy(this._camera);
    this._fogVolumetricPass = null;
    this._opaqueTexturePass.release();
    this._finalPass.destroy();

    this._releaseFrameTargets();
    this._camera = null!;
  }

  /**
   * Perform scene rendering.
   * @param context - Render context
   * @param cubeFace - Render surface of cube texture
   * @param mipLevel - Set mip level the data want to write
   * @param ignoreClear - Ignore clear flag
   */
  render(context: RenderContext, cubeFace?: TextureCubeFace, mipLevel?: number, ignoreClear?: CameraClearFlags) {
    this._cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.All);

    const camera = this._camera;
    const { engine, renderTarget } = camera;
    const scene = camera.scene!;
    const independentCanvasEnabled = camera._isIndependentCanvasEnabled();
    const rhi = engine._hardwareRenderer;
    const cullingResults = this._cullingResults;
    const sunlight = scene._lightManager._sunlight;
    const depthOnlyPass = this._depthOnlyPass;
    const ambientOcclusionEnabled = scene.ambientOcclusion._isValid();

    // Pre-pass modes (including SAO's pre-opaque depth requirement) take precedence over CopyAfterOpaque
    const effectiveDepthMode = ambientOcclusionEnabled ? DepthTextureMode.PrePass : camera.depthTextureMode;
    this._effectiveDepthMode = effectiveDepthMode;
    const depthPassEnabled = effectiveDepthMode === DepthTextureMode.PrePass;
    const finalClearFlags = camera.clearFlags & ~(ignoreClear ?? CameraClearFlags.None);
    const msaaSamples = Math.min(
      renderTarget ? renderTarget.antiAliasing : camera.msaaSamples,
      rhi.capability.maxAntiAliasing
    );

    // Copy the background when MSAA prevents a direct blit or sRGB needs conversion to linear.
    const isSRGBBackground = !renderTarget || renderTarget.getColorTexture(0)!.isSRGBColorSpace;
    this._shouldCopyBackgroundColor =
      independentCanvasEnabled &&
      !(finalClearFlags & CameraClearFlags.Color) &&
      (msaaSamples !== 1 || isSRGBBackground);

    if (scene.castShadows && sunlight && sunlight.shadowType !== ShadowType.None) {
      this._cascadedShadowCasterPass.onRender(context);
    } else {
      this._cascadedShadowCasterPass.release();
    }

    cullingResults.reset();

    // Depth use camera's view and projection matrix
    this._cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.viewProjectionMatrix);
    context.applyVirtualCamera(camera._virtualCamera, depthPassEnabled);
    this._prepareRender(context);

    const batcherManager = engine._batcherManager;
    cullingResults.sortBatch(batcherManager);
    batcherManager.uploadBuffer();

    if (depthPassEnabled) {
      depthOnlyPass.onRender(context, cullingResults);
    } else {
      camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, engine._basicResources.whiteTexture2D);
      depthOnlyPass.release();
    }

    const pool = engine._renderTargetPool;

    // Check if need to create internal color texture or grab texture
    if (independentCanvasEnabled) {
      const depthFormat = camera._getActiveDepthFormat();
      const viewport = camera.pixelViewport;
      this._internalColorTarget = pool.allocateRenderTarget(
        viewport.width,
        viewport.height,
        camera._getInternalColorTextureFormat(),
        depthFormat,
        false,
        false,
        !camera._isInternalFormatHDR(),
        msaaSamples,
        TextureWrapMode.Clamp,
        TextureFilterMode.Bilinear
      );

      if (this._shouldCopyBackgroundColor) {
        const colorTexture = camera.renderTarget?.getColorTexture(0);
        this._copyBackgroundTexture = pool.allocateTexture(
          viewport.width,
          viewport.height,
          colorTexture?.format ?? TextureFormat.R8G8B8A8_UNorm,
          false,
          colorTexture?.isSRGBColorSpace ?? false,
          TextureWrapMode.Clamp,
          TextureFilterMode.Bilinear
        );
      }
    }

    // Scalable ambient obscurance pass
    // Before opaque pass so materials can sample ambient occlusion in BRDF
    const saoPass = this._saoPass;
    if (ambientOcclusionEnabled) {
      saoPass.onRender(context, depthOnlyPass.renderTarget!);
    } else {
      saoPass.release(camera);
    }

    this._drawRenderPass(context, camera, finalClearFlags, depthPassEnabled, cubeFace, mipLevel);

    // Return the per-frame leases so the next camera with matching shape can reuse them
    this._releaseFrameTargets();
  }

  private _releaseFrameTargets(): void {
    const pool = this._camera.engine._renderTargetPool;
    pool.freeRenderTarget(this._internalColorTarget);
    pool.freeTexture(this._copyBackgroundTexture);
    this._internalColorTarget = null;
    this._copyBackgroundTexture = null;
  }

  private _drawRenderPass(
    context: RenderContext,
    camera: Camera,
    finalClearFlags: CameraClearFlags,
    depthPassEnabled: boolean,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ) {
    const cullingResults = this._cullingResults;
    const { opaqueQueue, alphaTestQueue, transparentQueue } = cullingResults;

    const { engine, renderTarget: cameraRenderTarget } = camera;
    const scene = camera.scene!;
    const { background } = scene;

    const rhi = engine._hardwareRenderer;
    const internalColorTarget = this._internalColorTarget;
    const colorTarget = internalColorTarget || camera.renderTarget;
    const colorViewport = internalColorTarget ? PipelineUtils.defaultViewport : camera.viewport;
    const needFlipProjection = !!internalColorTarget || (camera.renderTarget && cubeFace == undefined);
    const keepColorFlag = !!internalColorTarget && !(finalClearFlags & CameraClearFlags.Color);

    if (context.flipProjection !== needFlipProjection) {
      // Just add projection matrix update type is enough
      cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.ProjectionMatrix);
      context.applyVirtualCamera(camera._virtualCamera, needFlipProjection);
    }

    if (keepColorFlag) {
      if (this._shouldCopyBackgroundColor) {
        rhi.copyRenderTargetToSubTexture(cameraRenderTarget, this._copyBackgroundTexture!, camera.viewport);
        Blitter._blitTexture(
          engine,
          this._copyBackgroundTexture!,
          internalColorTarget,
          0,
          PipelineUtils.defaultViewport,
          cameraRenderTarget ? null : engine._basicResources.blitScreenMaterial,
          0,
          undefined,
          RenderBufferLoadAction.DontCare
        );
      } else {
        rhi.blitInternalRTByBlitFrameBuffer(
          cameraRenderTarget,
          internalColorTarget,
          CameraClearFlags.DepthStencil,
          camera.viewport
        );
      }
    }

    context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);

    // Force-clear internal color target depth/stencil since pooled buffers are not preserved across cameras
    const clearFlags = internalColorTarget ? finalClearFlags | CameraClearFlags.DepthStencil : finalClearFlags;
    if (clearFlags !== CameraClearFlags.None) {
      const premultiplyColor = Background._premultiplySolidColor;
      const { solidColor } = background;
      const { a } = solidColor;
      premultiplyColor.set(solidColor.r * a, solidColor.g * a, solidColor.b * a, a);
      rhi.clearRenderTarget(engine, clearFlags, premultiplyColor);
    }

    const maskManager = scene._maskManager;
    if (finalClearFlags & CameraClearFlags.Stencil) {
      maskManager.hasStencilWritten = false;
    }

    opaqueQueue.render(context, PipelineStage.Forward);
    alphaTestQueue.render(context, PipelineStage.Forward);
    if (finalClearFlags & CameraClearFlags.Color) {
      let renderedBackground = false;
      if (background.mode === BackgroundMode.Sky) {
        renderedBackground = background.sky._render(context);
      } else if (background.mode === BackgroundMode.Texture && background.texture) {
        this._drawBackgroundTexture(camera, background);
        renderedBackground = true;
      }
      const fog = scene.environment.fog;
      if (
        !renderedBackground &&
        camera._appliedFogState > 0 &&
        fog.mode !== FogMode.None &&
        fog.density > 0 &&
        fog.maxOpacity > 0 &&
        background.solidColor.a > 0
      ) {
        this._drawBackgroundSolidFog(context, background);
      }
    }

    const opaqueTextureEnabled = camera.opaqueTextureEnabled;
    const targetMipLevel = internalColorTarget ? 0 : (mipLevel ?? 0);

    // Copy opaque depth before volumetric fog so FogVolumetricPass can consume CopyAfterOpaque depth
    const copyDepthEnabled = this._effectiveDepthMode === DepthTextureMode.CopyAfterOpaque;
    let didCopyDepth = false;
    if (copyDepthEnabled) {
      const depthFormat = colorTarget?._depthFormat;
      if (colorTarget && depthFormat != null && depthFormat !== TextureFormat.Stencil) {
        const copyWidth = Math.trunc(colorViewport.z * Math.max(1, colorTarget.width >> targetMipLevel));
        const copyHeight = Math.trunc(colorViewport.w * Math.max(1, colorTarget.height >> targetMipLevel));
        if (copyWidth > 0 && copyHeight > 0) {
          this._hasWarnedCopyDepth = false;
          if (opaqueTextureEnabled && colorTarget.depthTexture) {
            rhi.finishRenderTarget(colorTarget, RenderBufferStoreAction.Store, RenderBufferStoreAction.StoreAndResolve);
          }
          const copyDepthTarget = PipelineUtils.recreateRenderTargetIfNeeded(
            engine,
            this._copyDepthTarget,
            copyWidth,
            copyHeight,
            null,
            depthFormat,
            true,
            false,
            false,
            1,
            TextureWrapMode.Clamp,
            TextureFilterMode.Point
          );
          this._copyDepthTarget = copyDepthTarget;
          rhi.blitInternalRTByBlitFrameBuffer(
            colorTarget,
            copyDepthTarget,
            CameraClearFlags.ColorStencil,
            colorViewport
          );
          camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, copyDepthTarget.depthTexture);
          // Invalidate per-program uniform upload cache so post-opaque draws reusing an opaque program bind the copied depth
          engine._renderCount++;
          didCopyDepth = true;
        }
      } else if (!this._hasWarnedCopyDepth) {
        Logger.warn("DepthTextureMode.CopyAfterOpaque skipped: active render target has no depth buffer.");
        this._hasWarnedCopyDepth = true;
      }
    } else {
      this._hasWarnedCopyDepth = false;
    }

    if (!didCopyDepth) {
      engine._renderTargetPool.freeRenderTarget(this._copyDepthTarget);
      this._copyDepthTarget = null;
    }

    const depthReady = depthPassEnabled || didCopyDepth;

    // Volumetric fog, light scattering & LocalFogVolumes (after CopyAfterOpaque, before OpaqueTexture & Transparent)
    const volumetricActive =
      (scene.environment.fog.mode === FogMode.Volumetric || scene.environment._localFogVolumes.length > 0) &&
      (camera.environmentFlags & CameraEnvironmentFlags.Fog) !== 0 &&
      cubeFace === undefined;
    let volumetricDrew = false;
    if (volumetricActive) {
      const volumetricPass = (this._fogVolumetricPass ??= new FogVolumetricPass(
        engine,
        Engine._builtinShaders.fogVolumetric
      ));
      volumetricDrew = volumetricPass.onRender(
        context,
        colorTarget,
        colorViewport,
        depthReady,
        !!needFlipProjection,
        targetMipLevel
      );
    } else {
      this._fogVolumetricPass?.release(camera);
    }

    // Copy opaque texture
    if (opaqueTextureEnabled) {
      // Resolve MSAA color (and depthTexture if not already resolved above) while keeping MSAA buffers intact for transparent pass
      rhi.finishRenderTarget(
        colorTarget,
        RenderBufferStoreAction.StoreAndResolve,
        didCopyDepth ? RenderBufferStoreAction.Store : RenderBufferStoreAction.StoreAndResolve
      );

      this._opaqueTexturePass.onRender(context, <Texture2D>colorTarget!.getColorTexture(0));
    } else {
      camera.shaderData.setTexture(Camera._cameraOpaqueTextureProperty, null);
      this._opaqueTexturePass.release();
    }

    if (didCopyDepth || volumetricDrew || opaqueTextureEnabled) {
      // Should revert to original render target
      context.flipProjection = needFlipProjection;
      context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    }

    transparentQueue.render(context, PipelineStage.Forward);
    // Revert stencil buffer generated by mask
    maskManager.clearMask(context, PipelineStage.Forward);

    // Resolve internal MSAA color and discard transient depth/stencil before post-processing or final blit
    if (internalColorTarget) {
      rhi.finishRenderTarget(internalColorTarget, RenderBufferStoreAction.Resolve, RenderBufferStoreAction.Discard);
    }

    // Output render target of each stage
    let outputTarget: RenderTarget | null = null;

    // Post process
    const needFinalPass = camera._needFinalPass();
    const { postProcessManager } = scene;
    if (camera.enablePostProcess && postProcessManager._isValid()) {
      outputTarget = needFinalPass ? postProcessManager._getOutputRenderTarget(camera) : camera.renderTarget;
      postProcessManager._render(camera, internalColorTarget!, outputTarget);
    } else {
      // Maybe internalColorTarget or camera.renderTarget or null
      outputTarget = colorTarget;
      postProcessManager._releaseSwapRenderTarget();
      postProcessManager._releaseOutputRenderTarget();
    }

    // Final pass
    const finalPass = this._finalPass;
    if (needFinalPass) {
      finalPass.onConfig(camera, outputTarget!);
      finalPass.onRender(context);
      outputTarget = cameraRenderTarget;
    } else {
      finalPass.release();
    }

    // If output target is not camera's render target(only enable HDR or opaqueTexture), we should blit it to camera's render target
    if (outputTarget !== cameraRenderTarget) {
      const colorLoadAction = PipelineUtils.isDefaultViewport(camera.viewport)
        ? RenderBufferLoadAction.DontCare
        : RenderBufferLoadAction.Load;
      Blitter._blitTexture(
        engine,
        <Texture2D>outputTarget!.getColorTexture(0),
        cameraRenderTarget,
        0,
        camera.viewport,
        null,
        0,
        undefined,
        colorLoadAction
      );
    }

    rhi.finishRenderTarget(
      cameraRenderTarget,
      RenderBufferStoreAction.StoreAndResolve,
      RenderBufferStoreAction.StoreAndResolve
    );
    cameraRenderTarget?.generateMipmaps();
  }

  /**
   * Push render data to render queue.
   * @param context - Render context
   * @param renderElement - Render element
   */
  pushRenderElement(context: RenderContext, renderElement: RenderElement): void {
    const { material } = renderElement;
    const materialSubShader = material.shader.subShaders[0];
    const replacementShader = context.replacementShader;
    if (replacementShader) {
      const replacementSubShaders = replacementShader.subShaders;
      const { replacementTag } = context;
      if (replacementTag) {
        let replacementSuccess = false;
        for (let j = 0, m = replacementSubShaders.length; j < m; j++) {
          const subShader = replacementSubShaders[j];
          if (subShader.getTagValue(replacementTag) === materialSubShader.getTagValue(replacementTag)) {
            this._pushRenderElementByType(renderElement, subShader);
            replacementSuccess = true;
          }
        }

        if (
          !replacementSuccess &&
          context.replacementFailureStrategy === ReplacementFailureStrategy.KeepOriginalShader
        ) {
          this._pushRenderElementByType(renderElement, materialSubShader);
        }
      } else {
        this._pushRenderElementByType(renderElement, replacementSubShaders[0]);
      }
    } else {
      this._pushRenderElementByType(renderElement, materialSubShader);
    }
  }

  private _pushRenderElementByType(renderElement: RenderElement, subShader: SubShader): void {
    const shaderPasses = subShader.passes;
    const cullingResults = this._cullingResults;
    renderElement.subShader = subShader;
    let pushedQueueFlags = RenderQueueFlags.None;
    for (let i = 0, n = shaderPasses.length; i < n; i++) {
      const shaderPass = shaderPasses[i];
      const renderState = shaderPass._renderState;
      const renderQueueType = renderState._getRenderQueueByShaderData(
        shaderPass._renderStateDataMap,
        renderElement.material.shaderData
      );

      const flag = 1 << renderQueueType;
      if (pushedQueueFlags & flag) {
        continue;
      }

      // First queue keeps the original element; subsequent queues each get an isolated
      // clone so per-queue batch state (`_isBatched`, `instancedRenderers`) doesn't
      // leak across queues for multi-pass materials (e.g. Opaque + Transparent)
      let elementForQueue: RenderElement;
      if (pushedQueueFlags === RenderQueueFlags.None) {
        elementForQueue = renderElement;
      } else {
        elementForQueue = renderElement.component.engine._renderElementPool.get();
        elementForQueue._cloneFrom(renderElement);
      }

      switch (renderQueueType) {
        case RenderQueueType.Opaque:
          cullingResults.opaqueQueue.pushRenderElement(elementForQueue);
          break;
        case RenderQueueType.AlphaTest:
          cullingResults.alphaTestQueue.pushRenderElement(elementForQueue);
          break;
        case RenderQueueType.Transparent:
          cullingResults.transparentQueue.pushRenderElement(elementForQueue);
          break;
      }
      pushedQueueFlags |= flag;
    }
  }

  private _drawBackgroundTexture(camera: Camera, background: Background) {
    const engine = camera.engine;
    const rhi = engine._hardwareRenderer;
    const { canvas } = engine;
    const { _material: material, _mesh: mesh } = background;

    if (
      (this._lastCanvasSize.x !== canvas.width || this._lastCanvasSize.y !== canvas.height) &&
      background._textureFillMode !== BackgroundTextureFillMode.Fill
    ) {
      this._lastCanvasSize.set(canvas.width, canvas.height);
      background._resizeBackgroundTexture();
    }

    const pass = material.shader.subShaders[0].passes[0];
    const compileMacros = Shader._compileMacros;
    ShaderMacroCollection.unionCollection(compileMacros, engine._macroCollection, compileMacros);
    const program = pass._getShaderProgram(engine, compileMacros);
    program.bind();
    program.uploadAll(program.materialUniformBlock, material.shaderData);
    program.uploadAll(program.cameraUniformBlock, camera.shaderData);
    program.uploadMultiGroupUniforms(undefined, camera.shaderData, undefined, material.shaderData, undefined);
    program.uploadUnGroupTextures();

    const renderState = pass._renderState;
    renderState._applyStates(engine, false, pass._renderStateDataMap, material.shaderData);
    rhi.drawPrimitive(mesh._primitive, mesh.subMesh, program);
  }

  private _drawBackgroundSolidFog(context: RenderContext, background: Background): void {
    const { camera } = context;
    const { engine, scene, shaderData: cameraShaderData } = camera;
    const sceneData = scene!.shaderData;
    const rhi = engine._hardwareRenderer;
    const materialShaderData = background._material.shaderData;
    materialShaderData.setColor(BasicRenderPipeline._backgroundColorProperty, background.solidColor);

    const compileMacros = Shader._compileMacros;
    ShaderMacroCollection.unionCollection(camera._globalShaderMacro, engine._macroCollection, compileMacros);

    const pass = background._material.shader.subShaders[0].passes[1];
    const program = pass._getShaderProgram(engine, compileMacros);
    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.sceneUniformBlock, sceneData);
    program.uploadAll(program.cameraUniformBlock, cameraShaderData);
    program.uploadAll(program.materialUniformBlock, materialShaderData);
    program.uploadMultiGroupUniforms(sceneData, cameraShaderData, undefined, materialShaderData, undefined);
    program.uploadUnGroupTextures();

    pass._renderState._applyStates(engine, false, pass._renderStateDataMap, materialShaderData);
    const blitMesh = engine._basicResources.blitMesh;
    rhi.drawPrimitive(blitMesh._primitive, blitMesh.subMesh, program);
  }

  private _prepareRender(context: RenderContext): void {
    const camera = context.camera;
    const { engine, enableFrustumCulling, cullingMask, _frustum: frustum } = camera;
    const { _renderers: renderers, _canvases: canvases } = camera.scene!._componentsManager;

    const rendererElements = renderers._elements;
    for (let i = renderers.length - 1; i >= 0; --i) {
      const renderer = rendererElements[i];
      // Filter by camera culling mask
      if (!(cullingMask & renderer._entity.layer)) {
        continue;
      }

      // Filter by camera frustum
      if (enableFrustumCulling) {
        if (!frustum.intersectsBox(renderer.bounds)) {
          continue;
        }
      }
      renderer._prepareRender(context);
      renderer._renderFrameCount = engine.time.frameCount;
    }

    const canvasesElements = canvases._elements;
    for (let i = canvases.length - 1; i >= 0; i--) {
      const canvas = canvasesElements[i];
      // Filter by camera culling mask
      if (!(cullingMask & canvas.entity.layer)) {
        continue;
      }
      if (!canvas._canRender(camera)) {
        continue;
      }
      canvas._prepareRender(context);
      const canvasElements = canvas._batchedRenderElements;
      for (let j = 0, m = canvasElements.length; j < m; j++) {
        this.pushRenderElement(context, canvasElements[j]);
      }
    }
  }
}

export enum RenderQueueFlags {
  None = 0x0,
  Opaque = 0x1,
  AlphaTest = 0x2,
  Transparent = 0x4,
  All = 0x7
}
