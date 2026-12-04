import { Utils } from "../Utils";
import { CameraType } from "../enums/CameraType";
import { ColorWriteMask } from "../shader/enums/ColorWriteMask";
import { Matrix, Vector2, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Engine } from "../Engine";
import { VirtualCamera } from "../VirtualCamera";
import { ReplacementFailureStrategy } from "../enums/ReplacementFailureStrategy";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { Shader, ShaderProperty } from "../shader";
import { ShaderTagKey } from "../shader/ShaderTagKey";
import { RenderTarget, TextureCubeFace, TextureFormat } from "../texture";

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

  private static readonly _uiFragCoordProperty = ShaderProperty.getByName("camera_UIFragCoordToNDC");
  private readonly _pixelViewport = new Vector4(0, 0, 1, 1);
  private readonly _cameraPixelViewport = new Vector4();
  private readonly _uiFragCoord = new Vector4();
  private readonly _overlayPixelOffset = new Vector2();
  private _projectionParams: Vector4 = new Vector4();

  camera: Camera;
  virtualCamera: VirtualCamera;

  replacementShader: Shader | null;
  replacementTag: ShaderTagKey | null | undefined;
  replacementFailureStrategy: ReplacementFailureStrategy | null;

  /** Whether the currently bound target has a stencil attachment. */
  hasStencil = false;

  readonly screenStencil = { _hasStencilWritten: false };
  stencilAttachment: Pick<RenderTarget, "_hasStencilWritten"> = this.screenStencil;

  colorWriteMask = ColorWriteMask.All;

  flipProjection: boolean | null = false;
  viewMatrix: Matrix;
  projectionMatrix: Matrix;
  viewProjectionMatrix: Matrix;
  /** Maps canvas-relative mask planes into the active Overlay stencil viewport. */
  overlayMaskViewProjection: Matrix | null = null;

  constructor(private readonly _engine: Engine) {}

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

  get mainFrameWidth(): number {
    const { _hardwareRenderer: rhi, canvas } = this._engine;
    const screen = rhi as typeof rhi & { _mainFrameWidth?: number };
    return screen._mainFrameWidth || (rhi.supportsRendering !== false && rhi.gl?.drawingBufferWidth) || canvas.width;
  }

  get mainFrameHeight(): number {
    const { _hardwareRenderer: rhi, canvas } = this._engine;
    const screen = rhi as typeof rhi & { _mainFrameHeight?: number };
    return screen._mainFrameHeight || (rhi.supportsRendering !== false && rhi.gl?.drawingBufferHeight) || canvas.height;
  }

  get cameraPixelViewport(): Vector4 {
    const { renderTarget, viewport } = this.camera;
    this._getPixelViewport(renderTarget, viewport, 0, this._cameraPixelViewport);
    return this._cameraPixelViewport;
  }

  setRenderTarget(
    destination: RenderTarget | null,
    viewport: Vector4,
    mipLevel = 0,
    faceIndex?: TextureCubeFace,
    colorLoadAction?: RenderBufferLoadAction
  ) {
    const engine = this._engine;
    const rhi = engine._hardwareRenderer;
    rhi.activeRenderTarget(destination, viewport, this.flipProjection, mipLevel, faceIndex, colorLoadAction);

    this.stencilAttachment = destination ?? this.screenStencil;
    this._getPixelViewport(destination, viewport, mipLevel, this._pixelViewport);
    this._updateUIFragCoord();
    const format = destination?._depthFormat;
    // The WebGL screen framebuffer has no depth/stencil; camera and overlay passes use internal targets.
    this.hasStencil =
      format === TextureFormat.Stencil ||
      format === TextureFormat.DepthStencil ||
      format === TextureFormat.Depth24Stencil8 ||
      format === TextureFormat.Depth32Stencil8;

    if (destination) {
      engine._macroCollection.disable(Engine._outputSRGBCorrectMacro);
    } else {
      engine._macroCollection.enable(Engine._outputSRGBCorrectMacro);
    }
  }

  private _getPixelViewport(destination: RenderTarget | null, viewport: Vector4, mipLevel: number, out: Vector4): void {
    const camera = this.camera;
    let bufferWidth: number, bufferHeight: number;
    if (destination) {
      bufferWidth = destination.width >> mipLevel;
      bufferHeight = destination.height >> mipLevel;
    } else if (
      camera?.pixelViewport &&
      camera._cameraType !== CameraType.Normal &&
      !camera.renderTarget &&
      camera.viewport.z > 0 &&
      camera.viewport.w > 0
    ) {
      // An XR eye's viewport can cover only part of a framebuffer with a different size than the canvas.
      bufferWidth = Math.round(camera.pixelViewport.width / camera.viewport.z);
      bufferHeight = Math.round(camera.pixelViewport.height / camera.viewport.w);
    } else {
      bufferWidth = this.mainFrameWidth;
      bufferHeight = this.mainFrameHeight;
    }
    Utils._getPixelViewport(viewport, bufferWidth, bufferHeight, this.flipProjection, out);
  }

  /** Camera masks consume unflipped NDC. */
  private _updateUIFragCoord(): void {
    const vp = this._pixelViewport;
    const sign = this.flipProjection ? -1 : 1;
    const sx = 2 / Math.max(1, vp.z);
    const sy = (2 * sign) / Math.max(1, vp.w);
    this.camera?.shaderData.setVector4(
      RenderContext._uiFragCoordProperty,
      this._uiFragCoord.set(sx, sy, -1 - vp.x * sx, -sign - vp.y * sy)
    );
  }

  /** Map fragments in the active viewport to logical pixels from the canvas's lower-left corner. */
  updateOverlayFragCoord(sx: number, sy: number, left = 0, bottom = 0): void {
    const vp = this._pixelViewport;
    this.camera.shaderData.setVector2(
      "camera_OverlayPixelOffset",
      this._overlayPixelOffset.set(left - vp.x, bottom - vp.y)
    );
    this.camera.shaderData.setVector4(RenderContext._uiFragCoordProperty, this._uiFragCoord.set(sx, sy, 0, 0));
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
