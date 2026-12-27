import { Matrix, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { Utils } from "../Utils";
import { VirtualCamera } from "../VirtualCamera";
import { ReplacementFailureStrategy } from "../enums/ReplacementFailureStrategy";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { Shader, ShaderProperty } from "../shader";
import { ShaderTagKey } from "../shader/ShaderTagKey";
import { RenderTarget, TextureCubeFace } from "../texture";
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

  private _projectionParams: Vector4 = new Vector4();

  camera: Camera;
  virtualCamera: VirtualCamera;

  replacementShader: Shader | null;
  replacementTag: ShaderTagKey | null | undefined;
  replacementFailureStrategy: ReplacementFailureStrategy | null;

  /** Pixel bounds on the bound target, including the active mip level. */
  readonly pixelViewport = new Vector4(0, 0, 1, 1);
  /** Current pass target. Null denotes the main framebuffer, including external XR framebuffers. */
  renderTarget: RenderTarget | null = null;
  /** The current view cleared stencil and no material has written it since. */
  canClearStencil = false;

  flipProjection: boolean | null = false;
  viewMatrix: Matrix;
  projectionMatrix: Matrix;
  viewProjectionMatrix: Matrix;

  get hasStencil(): boolean {
    return this.renderTarget
      ? TextureUtils.hasStencil(this.renderTarget._depthFormat)
      : !!this.camera?.engine._hardwareRenderer._mainFrameBufferAttachments?.stencil;
  }

  get hasDepth(): boolean {
    return this.renderTarget?._hasDepth ?? !!this.camera?.engine._hardwareRenderer._mainFrameBufferAttachments?.depth;
  }

  get singleSampleTarget(): boolean {
    const { renderTarget: target, camera } = this;
    return !!target && Math.min(target.antiAliasing, camera.engine._hardwareRenderer.capability.maxAntiAliasing) <= 1;
  }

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
    const rhi = engine._hardwareRenderer;
    const { flipProjection } = this;
    const pixels = rhi.activeRenderTarget(destination, viewport, flipProjection, mipLevel, faceIndex, colorLoadAction);
    this.renderTarget = destination;
    if (pixels) {
      this.pixelViewport.copyFrom(pixels);
    } else if (rhi.supportsRendering) {
      // Backends that do not report the resolved viewport use the target dimensions.
      const width = destination ? destination.width >> mipLevel : rhi.gl.drawingBufferWidth;
      const height = destination ? destination.height >> mipLevel : rhi.gl.drawingBufferHeight;
      Utils._getPixelViewport(viewport, width, height, flipProjection, this.pixelViewport);
    }

    if (destination) {
      engine._macroCollection.disable(Engine._outputSRGBCorrectMacro);
    } else {
      engine._macroCollection.enable(Engine._outputSRGBCorrectMacro);
    }
  }

  garbageCollection(): void {
    this.camera = null!;
    this.renderTarget = null;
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
