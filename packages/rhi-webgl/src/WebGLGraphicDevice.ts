import {
  BufferBindFlag,
  BufferUsage,
  CameraClearFlags,
  Canvas,
  ColorWriteMask,
  Engine,
  GLCapabilityType,
  IHardwareRenderer,
  IPlatformBuffer,
  IPlatformPrimitive,
  IPlatformRenderTarget,
  IPlatformShaderProgram,
  IPlatformTexture,
  IPlatformTexture2D,
  IPlatformTextureCube,
  IPlatformTransformFeedback,
  IPlatformTransformFeedbackPrimitive,
  Logger,
  Platform,
  Primitive,
  RenderBufferLoadAction,
  RenderBufferStoreAction,
  RenderTarget,
  SubPrimitive,
  SystemInfo,
  Texture2D,
  Texture2DArray,
  TextureCube,
  TextureCubeFace,
  TextureFormat,
  Utils
} from "@galacean/engine-core";
import { Color, Vector4 } from "@galacean/engine-math";
import { GLBuffer } from "./GLBuffer";
import { GLCapability } from "./GLCapability";
import { GLExtensions } from "./GLExtensions";
import { GLPrimitive } from "./GLPrimitive";
import { GLRenderStates } from "./GLRenderStates";
import { GLRenderTarget } from "./GLRenderTarget";
import { GLTexture } from "./GLTexture";
import { GLTexture2D } from "./GLTexture2D";
import { GLTexture2DArray } from "./GLTexture2DArray";
import { GLTextureCube } from "./GLTextureCube";
import { GLTransformFeedback } from "./GLTransformFeedback";
import { GLTransformFeedbackPrimitive } from "./GLTransformFeedbackPrimitive";
import { WebCanvas } from "./WebCanvas";

/**
 * WebGL graphic device options.
 */
export interface WebGLGraphicDeviceOptions {
  /**
   * @internal
   * iOS 15 webgl implement has bug, maybe should force call flush command buffer, for example iPhone13(iOS 15.4.1).
   */
  _forceFlush?: boolean;

  /**
   * @internal
   * Max allow skin uniform vectors count, default is 256
   *
   * @remarks large count maybe cause performance issue.
   */
  _maxAllowSkinUniformVectorCount?: number;

  alpha?: boolean;
  depth?: boolean;
  desynchronized?: boolean;
  failIfMajorPerformanceCaveat?: boolean;
  powerPreference?: WebGLPowerPreference;
  premultipliedAlpha?: boolean;
  preserveDrawingBuffer?: boolean;
  stencil?: boolean;
  xrCompatible?: boolean;
}

/**
 * WebGL graphic device, using WebGL2.0.
 */
export class WebGLGraphicDevice implements IHardwareRenderer {
  readonly supportsRendering = true;
  maxUniformBlockSize: number;

  /** @internal */
  _readFrameBuffer: WebGLFramebuffer | null = null;
  /** @internal */
  _mainFrameBuffer: WebGLFramebuffer | null = null;
  /** @internal */
  _mainFrameWidth: number = 0;
  /** @internal */
  _mainFrameHeight: number = 0;
  /** @internal */
  _enableGlobalDepthBias: boolean = false;
  /** @internal */
  _currentBindShaderProgram: IPlatformShaderProgram | null;
  /** @internal */
  _supportsInvalidateFramebuffer: boolean = true;
  /** @internal */
  _preferClearForLoadDontCare: boolean = false;

  /** @internal */
  readonly _options: WebGLGraphicDeviceOptions;

  private static readonly _zeroClearColor = new Color(0, 0, 0, 0);
  private static readonly _zeroFloatClearColor = new Float32Array(4);
  private static readonly _zeroUIntClearColor = new Uint32Array(4);

  private _webGLOptions: WebGLContextAttributes;
  private _gl: WebGL2RenderingContext;
  private _renderStates: GLRenderStates;
  private _extensions: GLExtensions;
  private _capability: GLCapability;
  private _renderer: string;
  private _canvas: WebCanvas;
  private _defaultFramebufferAlpha = true;
  private _defaultFramebufferSamples: number | undefined;
  private _resolveFrameBuffer: WebGLFramebuffer | null = null;
  private _resolveColor: WebGLRenderbuffer | null = null;
  private _resolveWidth = 0;
  private _resolveHeight = 0;
  private _copyFrameBuffer: WebGLFramebuffer | null = null;

  private _activeTextureID: number;
  private _activeTextures: (GLTexture | null)[] = new Array(32);

  private readonly _pixelViewport = new Vector4();
  private _lastViewport: Vector4 = new Vector4(null!, null!, null!, null!);
  private _lastScissor: Vector4 = new Vector4(null!, null!, null!, null!);
  private _lastClearColor: Color = new Color(null!, null!, null!, null!);
  private _scissorEnable: boolean = false;
  private _activeRenderTarget: RenderTarget | null = null;
  private _activeTargetWidth: number = 0;
  private _activeTargetHeight: number = 0;
  private _activeIsFullViewport = false;
  private _fboDepthAttachment: GLenum[];
  private _fboStencilAttachment: GLenum[];
  private _invalidateAttachments: GLenum[] = [];

  private _onDeviceLost: () => void;
  private _onDeviceRestored: () => void;

  get renderer(): string {
    return this._renderer;
  }

  /**
   * GL Context
   * @member {WebGL2RenderingContext}
   */
  get gl() {
    return this._gl;
  }

  get renderStates(): GLRenderStates {
    return this._renderStates;
  }

  get capability(): GLCapability {
    return this._capability;
  }

  constructor(initializeOptions: WebGLGraphicDeviceOptions = {}) {
    const options = <WebGLGraphicDeviceOptions>{
      _forceFlush: false,
      _maxAllowSkinUniformVectorCount: 256,
      alpha: true,
      depth: true,
      stencil: true,
      failIfMajorPerformanceCaveat: false,
      powerPreference: "default",
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      desynchronized: false,
      xrCompatible: false,
      ...initializeOptions
    };

    if (SystemInfo.platform === Platform.IPhone || SystemInfo.platform === Platform.IPad) {
      const version = SystemInfo.operatingSystem.match(/(\d+).?(\d+)?.?(\d+)?/);
      if (version) {
        const majorVersion = parseInt(version[1]);
        const minorVersion = parseInt(version[2]);
        if (majorVersion === 15 && minorVersion >= 0 && minorVersion <= 4) {
          options._forceFlush = true;
        }
      }
    }
    this._options = options;

    // Force disable stencil, antialias and depth, we configure them in internal render target
    this._webGLOptions = {
      antialias: false,
      depth: false,
      stencil: false,
      alpha: options.alpha,
      failIfMajorPerformanceCaveat: options.failIfMajorPerformanceCaveat,
      powerPreference: options.powerPreference,
      premultipliedAlpha: options.premultipliedAlpha,
      preserveDrawingBuffer: options.preserveDrawingBuffer,
      desynchronized: options.desynchronized,
      xrCompatible: options.xrCompatible
    };

    this._onWebGLContextLost = this._onWebGLContextLost.bind(this);
    this._onWebGLContextRestored = this._onWebGLContextRestored.bind(this);
  }

  init(canvas: Canvas, onDeviceLost: () => void, onDeviceRestored: () => void): void {
    const webCanvas = (canvas as WebCanvas)._webCanvas;

    webCanvas.addEventListener("webglcontextcreationerror", this._onContextCreationError, false);
    try {
      const webGLOptions = this._webGLOptions;
      let gl = webCanvas.getContext("webgl2", webGLOptions);
      if (!gl && !(canvas as WebCanvas)._isOffscreenCanvas()) {
        gl = <WebGL2RenderingContext>webCanvas.getContext("experimental-webgl2", webGLOptions);
      }
      if (!gl || !gl.deleteQuery) {
        throw new Error("WebGL2 is not supported.");
      }
      this._gl = gl;
      this._defaultFramebufferAlpha = gl.getContextAttributes()?.alpha !== false;
      this._initGLState(gl);
    } finally {
      webCanvas.removeEventListener("webglcontextcreationerror", this._onContextCreationError, false);
    }

    this._canvas = canvas as WebCanvas;
    canvas._sizeUpdateFlagManager.addListener(this._releaseCopyBuffers);
    this._onDeviceLost = onDeviceLost;
    this._onDeviceRestored = onDeviceRestored;
    webCanvas.addEventListener("webglcontextlost", this._onWebGLContextLost, false);
    webCanvas.addEventListener("webglcontextrestored", this._onWebGLContextRestored, false);
  }

  createPlatformPrimitive(primitive: Primitive): IPlatformPrimitive {
    return new GLPrimitive(this, primitive);
  }

  createPlatformTexture2D(texture2D: Texture2D): IPlatformTexture2D {
    return new GLTexture2D(this, texture2D);
  }

  createPlatformTexture2DArray(texture2D: Texture2DArray): GLTexture2DArray {
    return new GLTexture2DArray(this, texture2D);
  }

  createPlatformTextureCube(textureCube: TextureCube): IPlatformTextureCube {
    return new GLTextureCube(this, textureCube);
  }

  createPlatformRenderTarget(target: RenderTarget): IPlatformRenderTarget {
    return new GLRenderTarget(this, target);
  }

  createPlatformBuffer(
    type: BufferBindFlag,
    byteLength: number,
    bufferUsage: BufferUsage = BufferUsage.Static,
    data?: ArrayBuffer | ArrayBufferView
  ): IPlatformBuffer {
    return new GLBuffer(this, type, byteLength, bufferUsage, data);
  }

  createPlatformTransformFeedback(): IPlatformTransformFeedback {
    return new GLTransformFeedback(this);
  }

  createPlatformTransformFeedbackPrimitive(): IPlatformTransformFeedbackPrimitive {
    return new GLTransformFeedbackPrimitive(this._gl);
  }

  bindUniformBufferBase(bindingPoint: number, buffer: IPlatformBuffer): void {
    const gl = this._gl;
    gl.bindBufferBase(gl.UNIFORM_BUFFER, bindingPoint, (<GLBuffer>buffer)._glBuffer);
  }

  bindUniformBlock(program: WebGLProgram, blockName: string, bindingPoint: number): number {
    const gl = this._gl;
    const blockIndex = gl.getUniformBlockIndex(program, blockName);
    if (blockIndex !== gl.INVALID_INDEX) {
      gl.uniformBlockBinding(program, blockIndex, bindingPoint);
    }
    return blockIndex;
  }

  /**
   * Enable GL_RASTERIZER_DISCARD.
   */
  enableRasterizerDiscard(): void {
    const gl = this._gl;
    gl.enable(gl.RASTERIZER_DISCARD);
  }

  /**
   * Disable GL_RASTERIZER_DISCARD.
   */
  disableRasterizerDiscard(): void {
    const gl = this._gl;
    gl.disable(gl.RASTERIZER_DISCARD);
  }

  /**
   * Invalidate the cached shader program state.
   * Call this after using a custom program (e.g., Transform Feedback) outside the engine's pipeline.
   */
  invalidateShaderProgramState(): void {
    if (this._currentBindShaderProgram) {
      this._gl.useProgram(null);
      this._currentBindShaderProgram = null;
    }
  }

  requireExtension(ext) {
    return this._extensions.requireExtension(ext);
  }

  canIUse(capabilityType: GLCapabilityType) {
    return this.capability.canIUse(capabilityType);
  }

  canIUseCompressedTextureInternalFormat(type: number) {
    return this.capability.canIUseCompressedTextureInternalFormat(type);
  }

  supportsTextureFormat(format: TextureFormat): boolean {
    return this.capability.supportsTextureFormat(format);
  }

  supportsRenderTargetColorFormat(format: TextureFormat): boolean {
    return this.capability.supportsRenderTargetColorFormat(format);
  }

  supportsGenerateMipmaps(format: TextureFormat, isSRGBColorSpace: boolean): boolean {
    return this.capability.supportsGenerateMipmaps(format, isSRGBColorSpace);
  }

  viewport(x: number, y: number, width: number, height: number): void {
    const { _gl: gl, _lastViewport: lastViewport } = this;
    if (x !== lastViewport.x || y !== lastViewport.y || width !== lastViewport.z || height !== lastViewport.w) {
      gl.viewport(x, y, width, height);
      lastViewport.set(x, y, width, height);
    }
  }

  scissor(x: number, y: number, width: number, height: number): void {
    const targetWidth = this._activeRenderTarget ? this._activeTargetWidth : this.getMainFrameBufferWidth();
    const targetHeight = this._activeRenderTarget ? this._activeTargetHeight : this.getMainFrameBufferHeight();
    if (x === 0 && y === 0 && width === targetWidth && height === targetHeight) {
      this._disableScissorTest();
      return;
    }
    const { _gl: gl, _lastScissor: lastScissor } = this;
    if (!this._scissorEnable) {
      gl.enable(gl.SCISSOR_TEST);
      this._scissorEnable = true;
    }
    if (x !== lastScissor.x || y !== lastScissor.y || width !== lastScissor.z || height !== lastScissor.w) {
      gl.scissor(x, y, width, height);
      lastScissor.set(x, y, width, height);
    }
  }

  colorMask(r: boolean, g: boolean, b: boolean, a: boolean): void {
    this._gl.colorMask(r, g, b, a);
  }

  clearRenderTarget(engine: Engine, clearFlags: CameraClearFlags, clearColor?: Color) {
    const gl = this._gl;

    const {
      blendState: { targetBlendState },
      depthState,
      stencilState
    } = engine._lastRenderState;
    let clearFlag = 0;
    if (clearFlags & CameraClearFlags.Color && clearColor) {
      clearFlag |= gl.COLOR_BUFFER_BIT;

      const lc = this._lastClearColor;
      const { r, g, b, a } = clearColor;
      if (clearColor && (r !== lc.r || g !== lc.g || b !== lc.b || a !== lc.a)) {
        gl.clearColor(r, g, b, a);
        lc.set(r, g, b, a);
      }

      if (targetBlendState.colorWriteMask !== ColorWriteMask.All) {
        gl.colorMask(true, true, true, true);
        targetBlendState.colorWriteMask = ColorWriteMask.All;
      }
    }
    if (clearFlags & CameraClearFlags.Depth) {
      clearFlag |= gl.DEPTH_BUFFER_BIT;
      if (depthState.writeEnabled !== true) {
        gl.depthMask(true);
        depthState.writeEnabled = true;
      }
    }
    if (clearFlags & CameraClearFlags.Stencil) {
      clearFlag |= gl.STENCIL_BUFFER_BIT;
      if (stencilState.writeMask !== 0xff) {
        gl.stencilMask(0xff);
        stencilState.writeMask = 0xff;
      }
      if (!this._scissorEnable) {
        (this._activeRenderTarget ?? engine._renderContext.screenStencil)._hasStencilWritten = false;
      }
    }
    gl.clear(clearFlag);
  }

  drawPrimitive(primitive: Primitive, subPrimitive: SubPrimitive | null, shaderProgram: IPlatformShaderProgram): void {
    // todo: VAO not support morph animation
    if (primitive && subPrimitive) {
      primitive.draw(shaderProgram, subPrimitive);
    } else {
      Logger.error("draw primitive failed.");
    }
  }

  getMainFrameBufferWidth(): number {
    return this._mainFrameWidth || this._gl.drawingBufferWidth;
  }

  getMainFrameBufferHeight(): number {
    return this._mainFrameHeight || this._gl.drawingBufferHeight;
  }

  activeRenderTarget(
    renderTarget: RenderTarget | null,
    viewport: Vector4,
    isFlipProjection: boolean,
    mipLevel: number = 0,
    faceIndex?: TextureCubeFace,
    colorLoadAction = RenderBufferLoadAction.Load
  ): void {
    let bufferWidth: number, bufferHeight: number;
    if (renderTarget) {
      renderTarget._isContentLost = false;

      const platformRenderTarget = renderTarget._platformRenderTarget as GLRenderTarget;
      platformRenderTarget.activeRenderTarget(mipLevel, faceIndex);

      bufferWidth = renderTarget.width >> mipLevel;
      bufferHeight = renderTarget.height >> mipLevel;
    } else {
      const gl = this._gl;
      this._bindFramebuffer(gl.FRAMEBUFFER, this._mainFrameBuffer);
      bufferWidth = this.getMainFrameBufferWidth();
      bufferHeight = this.getMainFrameBufferHeight();
    }

    this._activeRenderTarget = renderTarget;
    this._activeTargetWidth = bufferWidth;
    this._activeTargetHeight = bufferHeight;

    const pixels = this._pixelViewport;
    Utils._getPixelViewport(viewport, bufferWidth, bufferHeight, isFlipProjection, pixels);
    const { x, y, z: width, w: height } = pixels;
    const isFullViewport = x === 0 && y === 0 && width === bufferWidth && height === bufferHeight;
    this._activeIsFullViewport = isFullViewport;
    this.viewport(x, y, width, height);
    this.scissor(x, y, width, height);

    if (
      colorLoadAction === RenderBufferLoadAction.DontCare &&
      renderTarget &&
      isFullViewport &&
      renderTarget.colorTextureCount > 0
    ) {
      // Prefer zero clear over invalidate on Apple/Metal to avoid ANGLE robust-init stalls
      if (this._preferClearForLoadDontCare) {
        this._clearFrameBufferColorAttachments(renderTarget);
      } else {
        this._invalidateFrameBufferAttachments(this._gl.FRAMEBUFFER, renderTarget, true, false, false);
      }
    }
  }

  blitInternalRTByBlitFrameBuffer(
    srcRT: RenderTarget | null,
    destRT: RenderTarget,
    clearFlags: CameraClearFlags,
    viewport: Vector4
  ) {
    const gl = this._gl;
    // @ts-ignore
    const srcFrameBuffer = srcRT ? srcRT._platformRenderTarget._frameBuffer : null;
    // @ts-ignore
    const destFrameBuffer = destRT ? destRT._platformRenderTarget._frameBuffer : null;
    const bufferWidth = this.getMainFrameBufferWidth();
    const bufferHeight = this.getMainFrameBufferHeight();
    const srcWidth = srcRT ? srcRT.width : bufferWidth;
    const srcHeight = srcRT ? srcRT.height : bufferHeight;
    const blitWidth = destRT.width;
    const blitHeight = destRT.height;
    const needFlipY = !srcRT;
    const needBlitColor = (clearFlags & CameraClearFlags.Color) === 0;
    const needBlitDepth = (clearFlags & CameraClearFlags.Depth) === 0;
    const needBlitStencil = (clearFlags & CameraClearFlags.Stencil) === 0;

    this._bindFramebuffer(gl.READ_FRAMEBUFFER, srcFrameBuffer);
    this._bindFramebuffer(gl.DRAW_FRAMEBUFFER, destFrameBuffer);
    this._disableScissorTest();

    let blitMask = needBlitColor ? gl.COLOR_BUFFER_BIT : 0;

    if (needBlitDepth || needBlitStencil) {
      const depthFormat = destRT._depthFormat!;

      if (needBlitDepth) {
        if (
          depthFormat === TextureFormat.Depth ||
          (depthFormat >= TextureFormat.DepthStencil && depthFormat <= TextureFormat.Depth32Stencil8)
        ) {
          blitMask |= gl.DEPTH_BUFFER_BIT;
        } else {
          Logger.warn(`Do not clear depth, or set depth format of target which is ${TextureFormat[depthFormat]} now.`);
        }
      }

      if (needBlitStencil) {
        if (
          depthFormat === TextureFormat.Stencil ||
          depthFormat === TextureFormat.DepthStencil ||
          depthFormat >= TextureFormat.Depth24Stencil8 ||
          depthFormat >= TextureFormat.Depth32Stencil8
        ) {
          blitMask |= gl.STENCIL_BUFFER_BIT;
        } else {
          Logger.warn(
            `Do not clear stencil, or set stencil format of target which is ${TextureFormat[depthFormat]} now.`
          );
        }
      }
    }

    const pixels = this._pixelViewport;
    Utils._getPixelViewport(viewport, srcWidth, srcHeight, !needFlipY, pixels);
    const xStart = pixels.x;
    const xEnd = xStart + pixels.z;
    const yStart = needFlipY ? pixels.y + pixels.w : pixels.y;
    const yEnd = needFlipY ? pixels.y : pixels.y + pixels.w;

    gl.blitFramebuffer(xStart, yStart, xEnd, yEnd, 0, 0, blitWidth, blitHeight, blitMask, gl.NEAREST);
  }

  copyRenderTargetToSubTexture(srcRT: RenderTarget | null, grabTexture: Texture2D, viewport: Vector4) {
    const gl = this._gl;
    const bufferWidth = this.getMainFrameBufferWidth();
    const bufferHeight = this.getMainFrameBufferHeight();
    const srcWidth = srcRT ? srcRT.width : bufferWidth;
    const srcHeight = srcRT ? srcRT.height : bufferHeight;
    Utils._getPixelViewport(viewport, srcWidth, srcHeight, !!srcRT, this._pixelViewport);
    const { x: xStart, y: yStart, z: copyWidth, w: copyHeight } = this._pixelViewport;

    const glTexture = grabTexture._platformTexture as GLTexture;
    if (
      !srcRT &&
      !this._mainFrameBuffer &&
      !this._defaultFramebufferAlpha &&
      grabTexture.format === TextureFormat.R8G8B8A8_UNorm
    ) {
      // copyTexSubImage2D requires an alpha channel in the source when copying to RGBA8.
      const drawFB = (this._copyFrameBuffer ??= gl.createFramebuffer());
      this._bindFramebuffer(gl.FRAMEBUFFER, null);
      if (this._scissorEnable) gl.disable(gl.SCISSOR_TEST);
      const samples = (this._defaultFramebufferSamples ??= gl.getParameter(gl.SAMPLES) as number);
      if (samples > 0) {
        // A multisample resolve requires identical formats and source/destination rectangles.
        const width = xStart + copyWidth;
        const height = yStart + copyHeight;
        this._resolveFrameBuffer ??= gl.createFramebuffer();
        this._bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._resolveFrameBuffer);
        if (!this._resolveColor || this._resolveWidth < width || this._resolveHeight < height) {
          const nextWidth = Math.max(this._resolveWidth, width);
          const nextHeight = Math.max(this._resolveHeight, height);
          this._resolveColor ??= gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, this._resolveColor);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGB8, nextWidth, nextHeight);
          gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this._resolveColor);
          gl.bindRenderbuffer(gl.RENDERBUFFER, null);
          this._resolveWidth = nextWidth;
          this._resolveHeight = nextHeight;
        }
        gl.blitFramebuffer(
          xStart,
          yStart,
          width,
          height,
          xStart,
          yStart,
          width,
          height,
          gl.COLOR_BUFFER_BIT,
          gl.NEAREST
        );
        this._bindFramebuffer(gl.READ_FRAMEBUFFER, this._resolveFrameBuffer);
      }
      this._bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFB);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, glTexture._target, glTexture._glTexture, 0);
      gl.blitFramebuffer(
        xStart,
        yStart,
        xStart + copyWidth,
        yStart + copyHeight,
        0,
        0,
        copyWidth,
        copyHeight,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST
      );
      if (this._scissorEnable) gl.enable(gl.SCISSOR_TEST);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, glTexture._target, null, 0);
      this._bindFramebuffer(gl.FRAMEBUFFER, null);
      return;
    }

    // @ts-ignore
    const frameBuffer = srcRT?._platformRenderTarget._frameBuffer ?? this._mainFrameBuffer;

    this._bindFramebuffer(gl.FRAMEBUFFER, frameBuffer);

    this.bindTexture(glTexture);

    gl.copyTexSubImage2D(glTexture._target, 0, 0, 0, xStart, yStart, copyWidth, copyHeight);
  }

  activeTexture(textureID: number): void {
    if (this._activeTextureID !== textureID) {
      this._gl.activeTexture(textureID);
      this._activeTextureID = textureID;
    }
  }

  bindTexture(platformTexture: IPlatformTexture): void {
    const texture = platformTexture as GLTexture;
    const index = this._activeTextureID - this._gl.TEXTURE0;
    if (this._activeTextures[index] !== texture) {
      this._gl.bindTexture(texture._target, texture._glTexture);
      this._activeTextures[index] = texture;
    }
  }

  setGlobalDepthBias(bias: number, slopeBias: number): void {
    const gl = this._gl;
    const enable = bias !== 0 || slopeBias !== 0;
    if (enable) {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(slopeBias, bias);
    } else {
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    this._enableGlobalDepthBias = enable;
  }

  flush(): void {
    this._gl.flush();
  }

  forceLoseDevice(): void {
    const extension = this.requireExtension(GLCapabilityType.WEBGL_lose_context);
    extension.loseContext();
  }

  forceRestoreDevice(): void {
    const extension = this.requireExtension(GLCapabilityType.WEBGL_lose_context);
    extension.restoreContext();
  }

  /**
   * @remarks
   * WebGL context loss and restore can happen at any GPU execution point. refs to: https://www.khronos.org/webgl/wiki/HandlingContextLost
   */
  isContextLost() {
    return this.gl.isContextLost();
  }

  /** @internal */
  readonly _releaseCopyBuffers = (): void => {
    const gl = this._gl;
    if (this._copyFrameBuffer && gl.isFramebuffer(this._copyFrameBuffer)) gl.deleteFramebuffer(this._copyFrameBuffer);
    if (this._resolveFrameBuffer && gl.isFramebuffer(this._resolveFrameBuffer))
      gl.deleteFramebuffer(this._resolveFrameBuffer);
    if (this._resolveColor && gl.isRenderbuffer(this._resolveColor)) gl.deleteRenderbuffer(this._resolveColor);
    this._copyFrameBuffer = this._resolveFrameBuffer = this._resolveColor = null;
    this._resolveWidth = this._resolveHeight = 0;
  };

  resetState(): void {
    this._releaseCopyBuffers();
    this._defaultFramebufferSamples = undefined;
    this._readFrameBuffer = null;
    this._enableGlobalDepthBias = false;
    this._currentBindShaderProgram = null;
    this._clearActiveRenderTargetState();

    const activeTextures = this._activeTextures;
    for (let i = 0, n = activeTextures.length; i < n; i++) {
      activeTextures[i] = null;
    }

    this._lastViewport.set(null!, null!, null!, null!);
    this._lastScissor.set(null!, null!, null!, null!);
    this._lastClearColor.set(null!, null!, null!, null!);
    this._scissorEnable = false;

    this._initGLState(this._gl);
  }

  protected _initGLState(gl: WebGL2RenderingContext): void {
    this._activeTextureID = gl.TEXTURE0;
    this._fboDepthAttachment = [gl.DEPTH_ATTACHMENT];
    this._fboStencilAttachment = [gl.STENCIL_ATTACHMENT];
    this._renderStates = new GLRenderStates(gl);
    this._extensions = new GLExtensions(this);
    this._capability = new GLCapability(this);
    // Make sure the active texture in gl context is on default, because gl context may be used in other webgl renderer.
    gl.activeTexture(gl.TEXTURE0);

    const debugRenderInfo = gl.getExtension("WEBGL_debug_renderer_info");
    if (debugRenderInfo != null) {
      this._renderer = gl.getParameter(debugRenderInfo.UNMASKED_RENDERER_WEBGL);
    }
    const renderer = this._renderer || gl.getParameter(gl.RENDERER) || "";
    const { platform } = SystemInfo;
    // Intel Mesa drivers have broken invalidateFramebuffer; Apple/Metal prefers zero clear for LoadAction.DontCare
    this._supportsInvalidateFramebuffer = !(renderer.includes("Intel") && renderer.includes("Mesa"));
    this._preferClearForLoadDontCare =
      platform === Platform.IPhone ||
      platform === Platform.IPad ||
      platform === Platform.Mac ||
      renderer.includes("Apple") ||
      renderer.includes("Metal");
    this.maxUniformBlockSize = gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE);
  }

  destroy(): void {
    this._clearActiveRenderTargetState();
    this._releaseCopyBuffers();
    this._canvas._sizeUpdateFlagManager.removeListener(this._releaseCopyBuffers);
    const webCanvas = this._canvas._webCanvas;
    webCanvas.removeEventListener("webglcontextlost", this._onWebGLContextLost, false);
    webCanvas.removeEventListener("webglcontextrestored", this._onWebGLContextRestored, false);
  }

  /**
   * @internal
   */
  finishRenderTarget(
    target: RenderTarget | null,
    colorStoreAction: RenderBufferStoreAction,
    depthStoreAction = RenderBufferStoreAction.Store
  ): void {
    if (!target) return;

    const glRT = target._platformRenderTarget as GLRenderTarget;
    const isActiveFullViewport = this._activeRenderTarget === target && this._activeIsFullViewport;
    const { Discard, Resolve, StoreAndResolve } = RenderBufferStoreAction;

    // Discard before switching framebuffers to avoid flushing unused tiles
    if (isActiveFullViewport) {
      const discardColor = colorStoreAction === Discard;
      const discardDepth = depthStoreAction === Discard;
      if (discardColor || discardDepth) {
        this._invalidateFrameBufferAttachments(this._gl.FRAMEBUFFER, target, discardColor, discardDepth, discardDepth);
      }
    }

    if (!glRT._MSAAFrameBuffer) return;

    const resolveColor =
      target.colorTextureCount > 0 && (colorStoreAction === Resolve || colorStoreAction === StoreAndResolve);
    const resolveDepth =
      !!target.depthTexture && (depthStoreAction === Resolve || depthStoreAction === StoreAndResolve);
    if (!resolveColor && !resolveDepth) return;

    if (isActiveFullViewport) {
      // A full-viewport pass can leave a temporary scissor enabled
      this._disableScissorTest();
    }
    glRT._resolveMSAA(resolveColor, resolveDepth);

    if (isActiveFullViewport) {
      const discardColor = resolveColor && colorStoreAction === Resolve;
      const discardDepth = resolveDepth && depthStoreAction === Resolve;
      if (discardColor || discardDepth) {
        this._invalidateFrameBufferAttachments(this._gl.READ_FRAMEBUFFER, target, discardColor, discardDepth, false);
      }
    }
    this._bindFramebuffer(this._gl.FRAMEBUFFER, null);
  }

  /**
   * @internal
   */
  _bindFramebuffer(target: GLenum, framebuffer: WebGLFramebuffer | null): void {
    this._gl.bindFramebuffer(target, framebuffer);
    if (target !== this._gl.READ_FRAMEBUFFER) {
      this._clearActiveRenderTargetState();
    }
  }

  /**
   * @internal
   */
  _clearActiveRenderTarget(target: RenderTarget): void {
    if (this._activeRenderTarget === target) {
      this._clearActiveRenderTargetState();
    }
  }

  private _disableScissorTest(): void {
    if (this._scissorEnable) {
      this._gl.disable(this._gl.SCISSOR_TEST);
      this._scissorEnable = false;
    }
  }

  private _invalidateFrameBufferAttachments(
    glTarget: GLenum,
    renderTarget: RenderTarget,
    invalidateColor: boolean,
    invalidateDepth: boolean,
    invalidateStencil: boolean
  ): void {
    if (!this._supportsInvalidateFramebuffer) {
      return;
    }

    const gl = this._gl;
    const glRT = renderTarget._platformRenderTarget as GLRenderTarget;
    invalidateColor = invalidateColor && renderTarget.colorTextureCount > 0;
    invalidateDepth = invalidateDepth && glRT._hasDepth;

    if (invalidateColor && invalidateDepth) {
      const attachments = this._invalidateAttachments;
      const drawBuffers = glRT._oriDrawBuffers;
      attachments.length = 0;
      for (let i = 0, n = drawBuffers.length; i < n; i++) {
        attachments.push(drawBuffers[i]);
      }
      attachments.push(gl.DEPTH_ATTACHMENT);
      gl.invalidateFramebuffer(glTarget, attachments);
    } else if (invalidateColor) {
      gl.invalidateFramebuffer(glTarget, glRT._oriDrawBuffers);
    } else if (invalidateDepth) {
      gl.invalidateFramebuffer(glTarget, this._fboDepthAttachment);
    }

    // Issue stencil invalidation separately to avoid Adreno driver bug where combined depth+stencil invalidation leaks across targets
    if (invalidateStencil && glRT._hasStencil) {
      gl.invalidateFramebuffer(glTarget, this._fboStencilAttachment);
    }
  }

  private _clearActiveRenderTargetState(): void {
    this._activeRenderTarget = null;
    this._activeTargetWidth = 0;
    this._activeTargetHeight = 0;
    this._activeIsFullViewport = false;
  }

  private _clearFrameBufferColorAttachments(renderTarget: RenderTarget): void {
    const { engine } = renderTarget;
    const glRT = renderTarget._platformRenderTarget as GLRenderTarget;
    if (!glRT._hasIntegerColorAttachment) {
      this.clearRenderTarget(engine, CameraClearFlags.Color, WebGLGraphicDevice._zeroClearColor);
      return;
    }

    const gl = this._gl;
    const { targetBlendState } = engine._lastRenderState.blendState;
    if (targetBlendState.colorWriteMask !== ColorWriteMask.All) {
      gl.colorMask(true, true, true, true);
      targetBlendState.colorWriteMask = ColorWriteMask.All;
    }

    for (let i = 0, n = renderTarget.colorTextureCount; i < n; i++) {
      if (renderTarget.getColorTexture(i)!.format === TextureFormat.R32G32B32A32_UInt) {
        gl.clearBufferuiv(gl.COLOR, i, WebGLGraphicDevice._zeroUIntClearColor);
      } else {
        gl.clearBufferfv(gl.COLOR, i, WebGLGraphicDevice._zeroFloatClearColor);
      }
    }
  }

  private _onContextCreationError(event: WebGLContextEvent) {
    console.error("WebGLRenderer: WebGL context could not be created. Reason: ", event.statusMessage);
  }

  private _onWebGLContextLost(event: WebGLContextEvent) {
    event.preventDefault();
    this._onDeviceLost();
  }

  private _onWebGLContextRestored(event: WebGLContextEvent) {
    this._onDeviceRestored();
  }
}
