import { Utils } from "../Utils";
import { Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { VirtualCamera } from "../VirtualCamera";
import { ReplacementFailureStrategy } from "../enums/ReplacementFailureStrategy";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { Shader, ShaderProperty } from "../shader";
import { ShaderTagKey } from "../shader/ShaderTagKey";
import { RenderTarget, TextureCubeFace, TextureFormat } from "../texture";
import { StencilAttachment } from "../texture/StencilAttachment";
import { TextureUtils } from "../texture/TextureUtils";

/**
 * @internal
 */
export class RenderContext {
  static vpMatrixProperty = ShaderProperty.getByName("camera_VPMat");
  static pipelineStageKey: ShaderTagKey = ShaderTagKey.getByName("pipelineStage");

  /** @internal */
  static _flipYMatrix = new Matrix(1, 0, 0, 0, 0, -1);

  private static _cameraProjectionProperty = ShaderProperty.getByName("camera_ProjectionParams");
  private static _viewMatrixProperty = ShaderProperty.getByName("camera_ViewMat");
  private static _projectionMatrixProperty = ShaderProperty.getByName("camera_ProjMat");
  private static _flipYProjectionMatrix = new Matrix();
  private static _flipYViewProjectionMatrix = new Matrix();

  /** Pixel bounds of the viewport on the bound target. */
  readonly pixelViewport = new Vector4(0, 0, 1, 1);
  private _projectionParams: Vector4 = new Vector4();

  camera: Camera;
  virtualCamera: VirtualCamera;

  replacementShader: Shader | null;
  replacementTag: ShaderTagKey | null | undefined;
  replacementFailureStrategy: ReplacementFailureStrategy | null;

  /** Whether the bound target has a depth attachment, when known. */
  hasDepth: boolean | undefined;
  /** Stencil capacity of the bound target. */
  stencilBits = 0;
  /** Whether the bound target has a single coverage sample per pixel. */
  get singleSampleTarget(): boolean {
    return this.targetSamples === 1;
  }

  targetSamples = 0;

  get hasStencil(): boolean {
    return this.stencilBits > 0;
  }

  readonly screenStencil = new StencilAttachment(0xff);
  stencilAttachment: StencilAttachment = this.screenStencil;

  flipProjection: boolean | null = false;
  viewMatrix: Matrix;
  projectionMatrix: Matrix;
  viewProjectionMatrix: Matrix;

  applyVirtualCamera(virtualCamera: VirtualCamera, flipProjection: boolean | null): void {
    this.virtualCamera = virtualCamera;
    this.flipProjection = flipProjection;

    const shaderData = this.camera.shaderData;
    let { viewMatrix, projectionMatrix, viewProjectionMatrix } = virtualCamera;

    if (flipProjection) {
      Matrix.multiply(RenderContext._flipYMatrix, projectionMatrix, RenderContext._flipYProjectionMatrix);
      Matrix.multiply(RenderContext._flipYProjectionMatrix, viewMatrix, RenderContext._flipYViewProjectionMatrix);

      projectionMatrix = RenderContext._flipYProjectionMatrix;
      viewProjectionMatrix = RenderContext._flipYViewProjectionMatrix;
    }

    this.viewMatrix = viewMatrix;
    this.projectionMatrix = projectionMatrix;
    this.viewProjectionMatrix = viewProjectionMatrix;

    shaderData.setMatrix(RenderContext._viewMatrixProperty, viewMatrix);
    shaderData.setMatrix(RenderContext._projectionMatrixProperty, projectionMatrix);
    shaderData.setMatrix(RenderContext.vpMatrixProperty, viewProjectionMatrix);

    const projectionParams = this._projectionParams;
    projectionParams.set(flipProjection ? -1 : 1, virtualCamera.nearClipPlane, virtualCamera.farClipPlane, 0);
    shaderData.setVector4(RenderContext._cameraProjectionProperty, projectionParams);
  }

  setRenderTarget(
    destination: RenderTarget | null,
    viewport: Vector4,
    mipLevel = 0,
    faceIndex?: TextureCubeFace,
    colorLoadAction?: RenderBufferLoadAction
  ) {
    const engine = this.camera.engine;
    // WebGL can present into an external framebuffer (e.g. XR) with its own dimensions.
    const rhi = engine._hardwareRenderer;
    rhi.activeRenderTarget(destination, viewport, this.flipProjection, mipLevel, faceIndex, colorLoadAction);

    this.stencilAttachment = destination?._getStencilAttachment(mipLevel) ?? this.screenStencil;
    const bufferWidth = destination
      ? destination.width >> mipLevel
      : (rhi.getMainFrameBufferWidth?.() ?? rhi.gl.drawingBufferWidth);
    const bufferHeight = destination
      ? destination.height >> mipLevel
      : (rhi.getMainFrameBufferHeight?.() ?? rhi.gl.drawingBufferHeight);
    Utils._getPixelViewport(viewport, bufferWidth, bufferHeight, this.flipProjection, this.pixelViewport);
    this.targetSamples = destination
      ? (destination._platformRenderTarget.samples ??
        Math.min(destination.antiAliasing, rhi.capability.maxAntiAliasing))
      : (rhi.getMainFrameBufferSamples?.() ?? 0);
    this.hasDepth = destination
      ? destination._depthFormat != null && destination._depthFormat !== TextureFormat.Stencil
      : undefined;
    this.stencilBits = destination
      ? TextureUtils.getStencilBits(destination._depthFormat)
      : (rhi.getMainFrameBufferStencilBits?.() ?? 0);
    // The application or XR compositor may have written any bit since the last bind.
    if (!destination && this.hasStencil) this.screenStencil.markWritten(0xff);

    if (destination) {
      engine._macroCollection.disable(Engine._outputSRGBCorrectMacro);
    } else {
      engine._macroCollection.enable(Engine._outputSRGBCorrectMacro);
    }
  }

  garbageCollection(): void {
    this.camera = null!;
  }
}

/**
 * @internal
 */
export enum ContextRendererUpdateFlag {
  None = 0,
  WorldMatrix = 0x1,
  viewMatrix = 0x2,
  ProjectionMatrix = 0x4,
  WorldViewMatrix = 0x3,
  viewProjectionMatrix = 0x6,
  All = 0x7
}
