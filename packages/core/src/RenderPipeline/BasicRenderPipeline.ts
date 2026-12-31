import { Vector2 } from "@galacean/engine-math";
import { Background } from "../Background";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Utils } from "../Utils";
import { BackgroundMode } from "../enums/BackgroundMode";
import { BackgroundTextureFillMode } from "../enums/BackgroundTextureFillMode";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { DepthTextureMode } from "../enums/DepthTextureMode";
import { ScalableAmbientObscurancePass } from "../lighting/ambientOcclusion/ScalableAmbientObscurancePass";
import { FinalPass } from "../postProcess";
import { RenderBufferLoadAction, RenderBufferStoreAction } from "../renderingHardwareInterface";
import { Shader } from "../shader/Shader";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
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
import { prepareMaterialStencil } from "./MaskManager";
import { OpaqueTexturePass } from "./OpaqueTexturePass";
import { PipelineUtils } from "./PipelineUtils";
import { ContextRendererUpdateFlag, RenderContext } from "./RenderContext";
import { RenderElement } from "./RenderElement";
import { PipelineStage } from "./enums/PipelineStage";
/**
 * Basic render pipeline.
 */
export class BasicRenderPipeline {
  /** @internal */
  _cullingResults: CullingResults;

  private _camera: Camera;
  private _lastCanvasSize = new Vector2();

  private _internalColorTarget: RenderTarget | null = null;
  private _cascadedShadowCasterPass: CascadedShadowCasterPass;
  private _depthOnlyPass: DepthOnlyPass;
  private _saoPass: ScalableAmbientObscurancePass | null = null;
  private _opaqueTexturePass: OpaqueTexturePass;
  private _finalPass: FinalPass;
  private _copyBackgroundTexture: Texture2D | null;
  private _shouldCopyBackgroundColor = false;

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
    this._releaseFrameTargets();
    this._depthOnlyPass.release();
    this._saoPass?.destroy(this._camera);
    this._opaqueTexturePass.release();
    this._finalPass.destroy();

    this._camera = null!;
  }

  /** @internal */
  _prepareShaderData(): void {
    const camera = this._camera;
    if (camera.enableAmbientOcclusion) {
      this._saoPass ??= new ScalableAmbientObscurancePass(
        camera.engine,
        Engine._builtinShaders.scalableAmbientOcclusion
      );
      camera.shaderData.enableMacro(ScalableAmbientObscurancePass._enableMacro);
    } else {
      // A cloned camera can inherit the macro without owning a pass.
      camera.shaderData.disableMacro(ScalableAmbientObscurancePass._enableMacro);
    }
  }

  /**
   * Perform scene rendering.
   * @param context - Render context
   * @param cubeFace - Render surface of cube texture
   * @param mipLevel - Set mip level the data want to write
   * @param ignoreClear - Ignore clear flag
   */
  render(context: RenderContext, cubeFace?: TextureCubeFace, mipLevel?: number, ignoreClear?: CameraClearFlags) {
    // A previous draw may have been interrupted before it returned its frame targets.
    this._saoPass?.release(this._camera);
    this._releaseFrameTargets();
    this._cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.All);

    const camera = this._camera;
    const { engine, renderTarget } = camera;
    const scene = camera.scene!;
    const independentCanvasEnabled = camera._isIndependentCanvasEnabled();
    const forwardFlipY = independentCanvasEnabled || (!!renderTarget && cubeFace === undefined);
    const rhi = engine._hardwareRenderer;
    const cullingResults = this._cullingResults;
    const sunlight = scene._lightManager._sunlight;
    const depthOnlyPass = this._depthOnlyPass;
    const { intensity } = scene.ambientOcclusion;
    const willRenderAO = context.enableAO && intensity > 0 && Number.isFinite(intensity);
    const depthPassEnabled = camera.depthTextureMode === DepthTextureMode.PrePass || willRenderAO;
    const finalClearFlags = camera.clearFlags & ~(ignoreClear ?? CameraClearFlags.None);
    const msaaSamples = Math.min(
      renderTarget ? renderTarget.antiAliasing : camera.msaaSamples,
      rhi.capability.maxAntiAliasing
    );

    context.cubeFace = cubeFace;
    context.mipLevel = mipLevel ?? 0;
    if (renderTarget && mipLevel) {
      const { viewport } = camera;
      const width = renderTarget.width >> mipLevel;
      const height = renderTarget.height >> mipLevel;
      // Match Camera.pixelViewport and the device before truncating normalized mip dimensions.
      context.viewportWidth = Math.max(1, Math.floor(Utils._snapViewportPixel(width * viewport.z, width)));
      context.viewportHeight = Math.max(1, Math.floor(Utils._snapViewportPixel(height * viewport.w, height)));
    } else {
      context.viewportWidth = camera.pixelViewport.width;
      context.viewportHeight = camera.pixelViewport.height;
    }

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

    // UI culling and sorting must use the same projection as the Forward draws.
    cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.viewProjectionMatrix);
    context.applyVirtualCamera(camera._virtualCamera, forwardFlipY);
    this._prepareRender(context);
    const uiNeedsStencil = this._prepareUIRender?.(context);

    const batcherManager = engine._batcherManager;
    cullingResults.sortBatch(batcherManager);
    batcherManager.uploadBuffer();

    if (depthPassEnabled) {
      // DepthOnly always renders to a 2D texture, even when Forward targets a cube face.
      if (!context.flipProjection) context.applyVirtualCamera(camera._virtualCamera, true);
      depthOnlyPass.onRender(context, cullingResults);
    } else {
      camera.shaderData.setTexture(Camera._cameraDepthTextureProperty, engine._basicResources.whiteTexture2D);
      depthOnlyPass.release();
    }

    const pool = engine._renderTargetPool;

    // Check if need to create internal color texture or grab texture
    if (independentCanvasEnabled) {
      let depthFormat: TextureFormat | null;
      if (camera.renderTarget) {
        depthFormat = camera.renderTarget._depthFormat;
      } else {
        const needsStencil = rhi._options.stencil || uiNeedsStencil;
        if (rhi._options.depth) {
          depthFormat = needsStencil ? TextureFormat.Depth24Stencil8 : TextureFormat.Depth24;
        } else {
          depthFormat = needsStencil ? TextureFormat.Stencil : null;
        }
      }
      this._internalColorTarget = pool.allocateRenderTarget(
        context.viewportWidth,
        context.viewportHeight,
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
          context.viewportWidth,
          context.viewportHeight,
          colorTexture?.format ?? TextureFormat.R8G8B8A8_UNorm,
          false,
          colorTexture?.isSRGBColorSpace ?? false,
          TextureWrapMode.Clamp,
          TextureFilterMode.Bilinear
        );
      }
    }

    this._saoPass?.onRender(context, willRenderAO ? depthOnlyPass.renderTarget : null);

    if (context.flipProjection !== forwardFlipY) {
      cullingResults.setRenderUpdateFlagTrue(ContextRendererUpdateFlag.ProjectionMatrix);
      context.applyVirtualCamera(camera._virtualCamera, forwardFlipY);
    }
    this._drawRenderPass(context, finalClearFlags);

    // Return the per-frame leases so the next camera with matching shape can reuse them
    this._releaseFrameTargets();
  }

  private _releaseFrameTargets(): void {
    if (this._internalColorTarget) {
      this._camera.engine._renderTargetPool.freeRenderTarget(this._internalColorTarget);
      this._internalColorTarget = null;
    }
    if (this._copyBackgroundTexture) {
      this._camera.engine._renderTargetPool.freeTexture(this._copyBackgroundTexture);
      this._copyBackgroundTexture = null;
    }
  }

  private _drawRenderPass(context: RenderContext, finalClearFlags: CameraClearFlags) {
    const camera = this._camera;
    const cullingResults = this._cullingResults;
    const { opaqueQueue, alphaTestQueue, transparentQueue } = cullingResults;

    const { engine, renderTarget: cameraRenderTarget } = camera;
    const scene = camera.scene!;
    const { background } = scene;

    const rhi = engine._hardwareRenderer;
    const internalColorTarget = this._internalColorTarget;
    const colorTarget = internalColorTarget || camera.renderTarget;
    const colorViewport = internalColorTarget ? PipelineUtils.defaultViewport : camera.viewport;
    const cubeFace = internalColorTarget ? undefined : context.cubeFace;
    const mipLevel = internalColorTarget ? 0 : context.mipLevel;
    const keepColorFlag = !!internalColorTarget && !(finalClearFlags & CameraClearFlags.Color);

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
    context.canClearStencil = context.hasStencil && !!(clearFlags & CameraClearFlags.Stencil);
    opaqueQueue.render(context, PipelineStage.Forward);
    alphaTestQueue.render(context, PipelineStage.Forward);
    if (finalClearFlags & CameraClearFlags.Color) {
      if (background.mode === BackgroundMode.Sky) {
        background.sky._render(context);
      } else if (background.mode === BackgroundMode.Texture && background.texture) {
        this._drawBackgroundTexture(camera, background);
      }
    }

    // Copy opaque texture
    if (camera.opaqueTextureEnabled) {
      maskManager.exitMask(context);
      // Resolve MSAA color (and depthTexture if present) while keeping MSAA buffers intact for transparent pass
      rhi.finishRenderTarget(
        colorTarget,
        RenderBufferStoreAction.StoreAndResolve,
        RenderBufferStoreAction.StoreAndResolve
      );

      const flipProjection = context.flipProjection;
      this._opaqueTexturePass.onRender(context, <Texture2D>colorTarget!.getColorTexture(0));
      context.flipProjection = flipProjection;
      context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    } else {
      camera.shaderData.setTexture(Camera._cameraOpaqueTextureProperty, null);
      this._opaqueTexturePass.release();
    }

    transparentQueue.render(context, PipelineStage.Forward);
    maskManager.exitMask(context);
    context.canClearStencil = false;
    this._saoPass?.release(camera);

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
    const subShader = context.camera._getRenderSubShader(renderElement.material.shader.subShaders[0]);
    if (subShader) this._pushRenderElementByType(renderElement, subShader);
  }

  /** @internal Submit an element with its selected SubShader. */
  _pushRenderElementByType(renderElement: RenderElement, subShader: SubShader): void {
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

      // Only the first queue can reuse the element. Each queue batches instances independently.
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
    prepareMaterialStencil(engine._renderContext, pass, material.shaderData);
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

  /** @internal The UI package submits canvas elements and reports whether Forward needs stencil. */
  declare _prepareUIRender?: (context: RenderContext) => boolean;

  private _prepareRender(context: RenderContext): void {
    const camera = context.camera;
    const { engine, enableFrustumCulling, cullingMask, _frustum: frustum } = camera;
    const renderers = camera.scene!._componentsManager._renderers;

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
  }
}

export enum RenderQueueFlags {
  None = 0x0,
  Opaque = 0x1,
  AlphaTest = 0x2,
  Transparent = 0x4,
  All = 0x7
}
