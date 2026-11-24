import { Color, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { Material } from "../material";
import { Shader } from "../shader/Shader";
import { ShaderProperty } from "../shader/ShaderProperty";
import {
  RenderTarget,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../texture";
import { BasicRenderPipeline } from "./BasicRenderPipeline";
import { Blitter } from "./Blitter";
import { PipelineUtils } from "./PipelineUtils";
import { RenderContext } from "./RenderContext";
import { PipelineStage } from "./enums/PipelineStage";
import { GLCapabilityType, Logger } from "../base";

/**
 * Deferred render pipeline.
 * @remarks
 * Opaque and alpha-test geometry is rendered once into a 5-attachment G-buffer, then resolved by a
 * single full-screen lighting pass. Everything that a G-buffer cannot express keeps using the
 * forward path: sky / background, transparent queue (2D, Spine, particles, text) and post-process,
 * so a deferred camera still shows the same UI and effects as a forward camera.
 *
 * Requirements and limits of this version:
 * - WebGL2 plus a renderable half-float color buffer container: the position attachment is 16F, so
 *   `EXT_color_buffer_float` / `EXT_color_buffer_half_float` must be available and the device has to
 *   expose at least 5 draw buffers. When any check fails the pipeline keeps working but draws every
 *   frame through the forward passes (`isSupported` reports false), instead of showing a black screen.
 * - One camera viewport per camera: the G-buffer is sized from `camera.pixelViewport`, so a camera
 *   that only covers part of the screen would need per-viewport UV remapping.
 * - Direct, point and spot lights, specular IBL and shadow maps are all evaluated in the lighting
 *   pass; only spot-light shadows stay on the forward path.
 */
export class DeferredRenderPipeline extends BasicRenderPipeline {
  private static readonly _lightingShaderName = "Pipeline/DeferredLighting";
  private static readonly _gBufferFormats: TextureFormat[] = [
    TextureFormat.R8G8B8A8, // albedo.rgb + ambient occlusion
    TextureFormat.R8G8B8A8, // octahedral normal.xy + roughness + metallic
    TextureFormat.R8G8B8A8, // emissive.rgb + coverage
    TextureFormat.R16G16B16A16, // world position
    TextureFormat.R8G8B8A8 // renderer layer mask, packed as 4 bytes
  ];

  private static _gBufferProperties: ShaderProperty[] = [
    ShaderProperty.getByName("material_GBuffer0"),
    ShaderProperty.getByName("material_GBuffer1"),
    ShaderProperty.getByName("material_GBuffer2"),
    ShaderProperty.getByName("material_GBuffer3"),
    ShaderProperty.getByName("material_GBuffer4")
  ];

  private static readonly _clearColor = new Color(0, 0, 0, 0);

  private _engine: Engine;
  private _lightingMaterial: Material | null = null;
  private _lightingShaderMissing = false;
  private _supportChecked = false;
  private _supported = false;

  constructor(camera: Camera) {
    super(camera);
    this._engine = camera.engine;
  }

  /**
   * Whether the current device can actually run this deferred pipeline.
   * @remarks
   * A camera keeps this pipeline installed even when it reports `false`; every frame then falls
   * back to the forward passes, so the visual result is the forward image rather than a black screen.
   */
  get isSupported(): boolean {
    return this._checkSupport();
  }

  /**
   * Destroy internal resources.
   */
  override destroy(): void {
    if (this._lightingMaterial) {
      this._lightingMaterial._addReferCount(-1);
      this._lightingMaterial = null;
    }
    super.destroy();
  }

  /**
   * Deferred frame: G-buffer for opaque geometry, full-screen lighting, then forward for the
   * remaining stages (background, transparent, post-process, final blit).
   */
  protected override _drawRenderPass(
    context: RenderContext,
    camera: Camera,
    finalClearFlags: CameraClearFlags,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): void {
    const cullingResults = this._cullingResults;
    const internalColorTarget = this._internalColorTarget;

    // 阶段 1：选定颜色目标、校正投影、清屏并回填内部 RT 的背景
    const { colorTarget, colorViewport } = this._setupTargetAndClear(
      context,
      camera,
      finalClearFlags,
      internalColorTarget,
      cubeFace,
      mipLevel
    );

    const maskManager = camera.scene!._maskManager;
    if (finalClearFlags & CameraClearFlags.Stencil) {
      maskManager.hasStencilWritten = false;
    }

    // 阶段 2：G-buffer + 深度补齐；不满足条件时整段退回前向
    const gBufferTarget = this._prepareGBuffer(camera);
    if (gBufferTarget) {
      this._renderGBuffer(context, camera, gBufferTarget);
      // G-buffer 用的是自己的深度附件，颜色目标的深度还是要补齐：半透明、天空、软粒子
      // 全都靠深度测试，否则墙后的粒子会穿透出来。
      this._renderDepthOnly(context, colorTarget, colorViewport, cubeFace, mipLevel);
    } else {
      this._renderOpaqueQueue(context);
      this._renderAlphaTestQueue(context);
    }

    // 阶段 3：天空盒 / 背景纹理（深度测试已生效，只填没被不透明几何覆盖的像素）
    this._renderBackground(context, camera, finalClearFlags);

    // 阶段 4：延迟光照，按 G-buffer 覆盖率与背景混合，完成后归还 G-buffer
    if (gBufferTarget) {
      this._renderDeferredLighting(camera, colorTarget, colorViewport, gBufferTarget);
      this._engine._renderTargetPool.freeRenderTarget(gBufferTarget);
    }

    // 阶段 5：拷贝不透明纹理（供后处理 / 半透明采样）
    this._renderOpaqueTexture(context, camera, colorTarget!, colorViewport, cubeFace, mipLevel);

    // 阶段 6：半透明队列 + 遮罩模板清理
    this._renderTransparentQueue(context);
    maskManager.clearMask(context, PipelineStage.Forward);

    // 阶段 7：后处理
    const { outputTarget, needFinalPass } = this._renderPostProcess(camera, internalColorTarget, colorTarget);

    // 阶段 8：FinalPass（sRGB 转换 / FXAA）
    this._renderFinalPass(context, camera, outputTarget!, needFinalPass);

    // 阶段 9：把结果 blit 到相机目标并生成 mipmap
    const { engine, renderTarget: cameraRenderTarget } = camera;
    const blitSource = needFinalPass ? cameraRenderTarget : outputTarget;
    if (blitSource !== cameraRenderTarget) {
      Blitter.blitTexture(engine, <Texture2D>blitSource!.getColorTexture(0), cameraRenderTarget, 0, camera.viewport);
    }
    cameraRenderTarget?._blitRenderTarget();
    cameraRenderTarget?.generateMipmaps();
  }

  /**
   * 分配一帧用的 G-buffer，设备能力不足或缺少光照 shader 时返回 null 让调用方退回前向。
   */
  private _prepareGBuffer(camera: Camera): RenderTarget | null {
    if (!this._checkSupport()) {
      return null;
    }

    const engine = this._engine;
    const target = engine._renderTargetPool.allocateMRT(
      camera.pixelViewport.width,
      camera.pixelViewport.height,
      DeferredRenderPipeline._gBufferFormats,
      TextureFormat.Depth24Stencil8,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    );

    return target;
  }

  /**
   * 绘制 G-buffer：清空所有附件后，让不透明与 AlphaTest 队列走 `GBuffer` stage
   * （材质里由 `UsePass "Pipeline/GBuffer/Default/GBuffer"` 提供对应 pass）。
   */
  private _renderGBuffer(context: RenderContext, camera: Camera, gBufferTarget: RenderTarget): void {
    context.setRenderTarget(gBufferTarget, PipelineUtils.defaultViewport, 0);
    camera.engine._hardwareRenderer.clearRenderTarget(
      camera.engine,
      CameraClearFlags.All,
      DeferredRenderPipeline._clearColor
    );

    const cullingResults = this._cullingResults;
    cullingResults.opaqueQueue.render(context, PipelineStage.GBuffer);
    cullingResults.alphaTestQueue.render(context, PipelineStage.GBuffer);
  }

  /**
   * 把不透明几何的深度补进颜色目标：只跑 `DepthOnly` pass（ColorWriteMask 为 None），
   * 让天空、半透明与软粒子在延迟管线里也能正确做深度测试。
   */
  private _renderDepthOnly(
    context: RenderContext,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    cubeFace?: TextureCubeFace,
    mipLevel?: number
  ): void {
    context.setRenderTarget(colorTarget, colorViewport, mipLevel, cubeFace);
    const cullingResults = this._cullingResults;
    cullingResults.opaqueQueue.render(context, PipelineStage.DepthOnly);
    cullingResults.alphaTestQueue.render(context, PipelineStage.DepthOnly);
  }

  /**
   * 全屏光照：把 G-buffer 的四个附件绑到光照材质，然后 blit 进颜色目标。
   */
  private _renderDeferredLighting(
    camera: Camera,
    colorTarget: RenderTarget | null,
    colorViewport: Vector4,
    gBufferTarget: RenderTarget
  ): void {
    const material = this._getLightingMaterial();
    if (!material) {
      return;
    }

    const shaderData = material.shaderData;
    const properties = DeferredRenderPipeline._gBufferProperties;
    for (let i = 0; i < properties.length; i++) {
      shaderData.setTexture(properties[i], <Texture2D>gBufferTarget.getColorTexture(i));
    }

    Blitter.blitTexture(
      camera.engine,
      <Texture2D>gBufferTarget.getColorTexture(0),
      colorTarget,
      0,
      colorViewport,
      material
    );
  }

  /**
   * 设备能力与 shader 可用性检查，结果缓存一次，失败原因只警告一次。
   */
  private _checkSupport(): boolean {
    if (this._supportChecked) {
      return this._supported;
    }
    this._supportChecked = true;

    const rhi = this._engine._hardwareRenderer;
    const attachmentCount = DeferredRenderPipeline._gBufferFormats.length;
    let reason = "";

    if (!rhi.isWebGL2) {
      reason = "WebGL2 is required for an MRT G-buffer";
    } else if (!rhi.canIUse(GLCapabilityType.colorBufferFloat) && !rhi.canIUse(GLCapabilityType.colorBufferHalfFloat)) {
      // 世界坐标附件是 R16G16B16A16，WebGL2 下是 16F 纹理，必须能当颜色附件才可渲染。
      reason = "the half-float world position attachment needs EXT_color_buffer_float or EXT_color_buffer_half_float";
    } else {
      const gl = rhi.gl;
      const maxDrawBuffers: number = gl.getParameter(gl.MAX_DRAW_BUFFERS);
      if (maxDrawBuffers < attachmentCount) {
        reason = `the device exposes ${maxDrawBuffers} draw buffers, ${attachmentCount} are needed`;
      } else if (!this._getLightingMaterial()) {
        // _getLightingMaterial 自己已经打过警告，这里不再重复。
        this._supported = false;
        return false;
      }
    }

    if (reason) {
      Logger.warn(`DeferredRenderPipeline: falling back to the forward path, ${reason}.`);
    }
    this._supported = !reason;
    return this._supported;
  }

  private _getLightingMaterial(): Material | null {
    if (this._lightingMaterial || this._lightingShaderMissing) {
      return this._lightingMaterial;
    }

    const shader = Shader.find(DeferredRenderPipeline._lightingShaderName);
    if (!shader) {
      this._lightingShaderMissing = true;
      Logger.warn(`DeferredRenderPipeline: shader "${DeferredRenderPipeline._lightingShaderName}" is not registered.`);
      return null;
    }

    const material = new Material(this._engine, shader);
    material._addReferCount(1);
    this._lightingMaterial = material;
    return material;
  }
}
