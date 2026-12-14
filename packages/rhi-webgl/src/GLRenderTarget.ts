import {
  IPlatformRenderTarget,
  RenderTarget,
  Texture,
  TextureCube,
  TextureCubeFace,
  TextureFormat,
  TextureUtils
} from "@galacean/engine-core";
import { GLTexture } from "./GLTexture";
import { WebGLGraphicDevice } from "./WebGLGraphicDevice";

/**
 * The render target in WebGL platform is used for off-screen rendering.
 */
export class GLRenderTarget implements IPlatformRenderTarget {
  /** @internal */
  _oriDrawBuffers: GLenum[];
  /** @internal */
  _hasDepth: boolean = false;
  /** @internal */
  _hasStencil: boolean = false;
  /** @internal */
  _hasIntegerColorAttachment: boolean = false;
  /** @internal */
  _frameBuffer: WebGLFramebuffer | null;
  /** @internal */
  _MSAAFrameBuffer: WebGLFramebuffer | null;
  /** @internal */
  _curMipLevel: number = 0;

  private _rhi: WebGLGraphicDevice;
  private _gl: WebGL2RenderingContext;
  private _target: RenderTarget;
  private _depthRenderBuffer: WebGLRenderbuffer | null;
  private _MSAAColorRenderBuffers: (WebGLRenderbuffer | null)[] = [];
  private _MSAADepthRenderBuffer: WebGLRenderbuffer | null;
  private _blitDrawBuffers: GLenum[] | null;
  private _curFaceIndex: TextureCubeFace | undefined = undefined;
  private _antiAliasing: number;
  private _resolveDepthMemory: number = 0;

  /**
   * Create render target in WebGL platform.
   */
  constructor(rhi: WebGLGraphicDevice, target: RenderTarget) {
    this._rhi = rhi;
    this._gl = rhi.gl;
    this._target = target;
    this._antiAliasing = Math.min(target.antiAliasing, rhi.capability.maxAntiAliasing);

    /** @ts-ignore */
    const { _colorTextures, _depth, width, height } = target;

    /** todo
     * MRT + Cube + [,MSAA]
     * MRT + MSAA
     */

    for (let i = 0, n = _colorTextures.length; i < n; i++) {
      const { format, isSRGBColorSpace } = _colorTextures[i];
      if (!rhi.supportsRenderTargetColorFormat(format)) {
        throw new Error(`TextureFormat is not supported:${TextureFormat[format]} in RenderTarget`);
      }
      if (isSRGBColorSpace && format === TextureFormat.R8G8B8_UNorm) {
        throw new Error(`If you want to use sRGB color space, only R8G8B8A8_UNorm format is supported in RenderTarget`);
      }
      if (format === TextureFormat.R32G32B32A32_UInt) {
        this._hasIntegerColorAttachment = true;
      }
    }

    if (_colorTextures.some((v: Texture) => v.width !== width || v.height !== height)) {
      throw new Error("ColorTexture's size must as same as RenderTarget");
    }

    if (_depth instanceof Texture && (_depth.width !== width || _depth.height !== height)) {
      throw new Error("DepthTexture's size must as same as RenderTarget");
    }

    // todo: necessary to support MRT + Cube + [,MSAA] ?
    if (_colorTextures.length > 1 && _colorTextures.some((v: Texture) => v instanceof TextureCube)) {
      throw new Error("MRT+Cube+[,MSAA] is not supported");
    }

    if (_depth !== null) {
      const gl = this._gl;
      const depthAttachment =
        _depth instanceof Texture
          ? (_depth._platformTexture as GLTexture)._formatDetail.attachment!
          : GLTexture._getRenderBufferDepthFormatDetail(_depth, gl).attachment!;
      this._hasDepth = depthAttachment === gl.DEPTH_ATTACHMENT || depthAttachment === gl.DEPTH_STENCIL_ATTACHMENT;
      this._hasStencil = depthAttachment === gl.STENCIL_ATTACHMENT || depthAttachment === gl.DEPTH_STENCIL_ATTACHMENT;
    }

    this._frameBuffer = this._gl.createFramebuffer();

    // bind main FBO
    this._bindMainFBO();

    // bind MSAA FBO
    if (this._antiAliasing > 1) {
      this._MSAAFrameBuffer = this._gl.createFramebuffer();
      this._bindMSAAFBO();
    }
  }

  /**
   * Set which face and mipLevel of the cube texture to render to.
   * @param mipLevel - Set mip level the data want to write
   * @param faceIndex - Cube texture face
   */
  activeRenderTarget(mipLevel: number, faceIndex?: TextureCubeFace): void {
    // @todo: support MRT
    const { _gl: gl, _target: target } = this;

    const mipChanged = mipLevel !== this._curMipLevel;
    const faceChanged = faceIndex !== this._curFaceIndex;

    // Skip binding the single-sample FBO when an unchanged 2D MSAA target only needs its MSAA FBO
    if (!this._MSAAFrameBuffer || mipChanged || faceChanged || target.depthTexture instanceof TextureCube) {
      this._rhi._bindFramebuffer(gl.FRAMEBUFFER, this._frameBuffer);

      const colorTexture = target.getColorTexture(0);
      if (colorTexture) {
        const isCube = colorTexture instanceof TextureCube;
        if (mipChanged || (isCube && faceChanged)) {
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            isCube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + faceIndex! : gl.TEXTURE_2D,
            (colorTexture._platformTexture as GLTexture)._glTexture,
            mipLevel
          );
        }
      }

      const { depthTexture } = target;
      if (depthTexture) {
        const isCube = depthTexture instanceof TextureCube;
        if (mipChanged || isCube) {
          const platformTexture = <GLTexture>depthTexture._platformTexture;
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            platformTexture._formatDetail.attachment!,
            isCube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + faceIndex! : gl.TEXTURE_2D,
            platformTexture._glTexture,
            mipLevel
          );
        }
      } else {
        if (mipChanged && this._depthRenderBuffer) {
          const mipWidth = Math.max(1, target.width >> mipLevel);
          const mipHeight = Math.max(1, target.height >> mipLevel);
          // @ts-ignore
          const { internalFormat } = GLTexture._getRenderBufferDepthFormatDetail(target._depth, gl);
          gl.bindRenderbuffer(gl.RENDERBUFFER, this._depthRenderBuffer);
          gl.renderbufferStorage(gl.RENDERBUFFER, internalFormat, mipWidth, mipHeight);
          if (this._antiAliasing > 1) {
            this._updateResolveDepthMemory(mipWidth, mipHeight);
          }
        }
      }

      this._curMipLevel = mipLevel;
      this._curFaceIndex = faceIndex;
    }

    if (this._MSAAFrameBuffer) {
      this._rhi._bindFramebuffer(gl.FRAMEBUFFER, this._MSAAFrameBuffer);
    }
  }

  /**
   * Resolve MSAA FBO to the color/depth textures while keeping MSAA samples and depth/stencil intact.
   */
  blitRenderTarget(): void {
    const resolveColor = this._target.colorTextureCount > 0;
    const resolveDepth = !!this._target.depthTexture;
    if (!this._MSAAFrameBuffer || (!resolveColor && !resolveDepth)) return;

    this._resolveMSAA(resolveColor, resolveDepth);
    this._rhi._bindFramebuffer(this._gl.FRAMEBUFFER, null);
  }

  /**
   * Destroy render target.
   */
  destroy(): void {
    const { _gl: gl, _rhi: rhi } = this;

    this._updateResolveDepthMemory(0, 0);
    rhi._clearActiveRenderTarget(this._target);
    this._frameBuffer && gl.deleteFramebuffer(this._frameBuffer);
    this._depthRenderBuffer && gl.deleteRenderbuffer(this._depthRenderBuffer);
    this._MSAAFrameBuffer && gl.deleteFramebuffer(this._MSAAFrameBuffer);
    this._MSAADepthRenderBuffer && gl.deleteRenderbuffer(this._MSAADepthRenderBuffer);

    for (let i = 0; i < this._MSAAColorRenderBuffers.length; i++) {
      gl.deleteRenderbuffer(this._MSAAColorRenderBuffers[i]);
    }

    this._frameBuffer = null!;
    this._depthRenderBuffer = null;
    this._MSAAFrameBuffer = null;
    this._MSAAColorRenderBuffers.length = 0;
    this._MSAADepthRenderBuffer = null;
  }

  /**
   * @internal
   */
  _ensureDepthRenderBuffer(): void {
    const target = this._target;
    const depth = target._depth;
    if (this._depthRenderBuffer || depth === null || depth instanceof Texture) return;
    const { _gl: gl, _rhi: rhi } = this;
    const width = Math.max(1, target.width >> this._curMipLevel);
    const height = Math.max(1, target.height >> this._curMipLevel);
    const { internalFormat, attachment } = GLTexture._getRenderBufferDepthFormatDetail(depth, gl);
    rhi._bindFramebuffer(gl.FRAMEBUFFER, this._frameBuffer);
    this._depthRenderBuffer = this._createRenderBuffer(internalFormat, attachment!, 1, width, height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this._updateResolveDepthMemory(width, height);
  }

  private _updateResolveDepthMemory(width: number, height: number): void {
    const target = this._target;
    const bytes = width > 0 && height > 0 ? TextureUtils.getMipLevelByteCount(target._depthFormat!, width, height) : 0;
    const delta = bytes - this._resolveDepthMemory;
    this._resolveDepthMemory = bytes;
    if (delta !== 0 && !target.engine._isDeviceLost) {
      target.engine._renderingStatistics._textureMemory += delta;
    }
  }

  /**
   * @internal
   */
  _resolveMSAA(resolveColor: boolean, resolveDepth: boolean): void {
    const { _gl: gl, _rhi: rhi, _target: target } = this;
    const { colorTextureCount, width, height } = target;

    rhi._bindFramebuffer(gl.READ_FRAMEBUFFER, this._MSAAFrameBuffer);
    rhi._bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._frameBuffer);

    if (resolveColor) {
      for (let textureIndex = 0; textureIndex < colorTextureCount; textureIndex++) {
        const attachment = gl.COLOR_ATTACHMENT0 + textureIndex;
        const mask = gl.COLOR_BUFFER_BIT | (resolveDepth && textureIndex === 0 ? gl.DEPTH_BUFFER_BIT : 0);

        this._blitDrawBuffers![textureIndex] = attachment;

        gl.readBuffer(attachment);
        gl.drawBuffers(this._blitDrawBuffers!);
        gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, mask, gl.NEAREST);

        this._blitDrawBuffers![textureIndex] = gl.NONE;
      }
    } else {
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    }
  }

  private _bindMainFBO(): void {
    const gl = this._gl;

    const { _depth, colorTextureCount, width, height } = this._target;
    const drawBuffers = new Array(colorTextureCount);

    this._rhi._bindFramebuffer(gl.FRAMEBUFFER, this._frameBuffer);

    /** color render buffer */
    for (let i = 0; i < colorTextureCount; i++) {
      const colorTexture = this._target.getColorTexture(i)!;
      const attachment = gl.COLOR_ATTACHMENT0 + i;

      drawBuffers[i] = attachment;

      if (!(colorTexture instanceof TextureCube)) {
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          attachment,
          gl.TEXTURE_2D,
          (colorTexture._platformTexture as GLTexture)._glTexture,
          0
        );
      }
    }

    if (colorTextureCount > 1) {
      gl.drawBuffers(drawBuffers);
    }
    this._oriDrawBuffers = drawBuffers;

    /** depth render buffer */
    if (_depth !== null) {
      if (_depth instanceof Texture) {
        if (!(_depth instanceof TextureCube)) {
          const platformTexture = _depth._platformTexture as GLTexture;
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            platformTexture._formatDetail.attachment!,
            gl.TEXTURE_2D,
            platformTexture._glTexture,
            0
          );
        }
      } else if (this._antiAliasing <= 1) {
        const { internalFormat, attachment } = GLTexture._getRenderBufferDepthFormatDetail(_depth, gl);
        this._depthRenderBuffer = this._createRenderBuffer(internalFormat, attachment!);
      }
    }

    this._rhi._bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  private _bindMSAAFBO(): void {
    const gl = this._gl;

    const { _depth, colorTextureCount } = this._target;

    this._blitDrawBuffers = new Array(colorTextureCount);

    this._rhi._bindFramebuffer(gl.FRAMEBUFFER, this._MSAAFrameBuffer);

    // prepare MRT+MSAA color RBOs
    for (let i = 0; i < colorTextureCount; i++) {
      this._blitDrawBuffers[i] = gl.NONE;

      const internalFormat = (this._target.getColorTexture(i)!._platformTexture as GLTexture)._formatDetail
        .internalFormat;

      this._MSAAColorRenderBuffers[i] = this._createRenderBuffer(internalFormat, gl.COLOR_ATTACHMENT0 + i);
    }
    gl.drawBuffers(this._oriDrawBuffers);

    // prepare MSAA depth RBO
    if (_depth !== null) {
      const { internalFormat, attachment } =
        _depth instanceof Texture
          ? (_depth._platformTexture as GLTexture)._formatDetail
          : GLTexture._getRenderBufferDepthFormatDetail(_depth, gl);

      this._MSAADepthRenderBuffer = this._createRenderBuffer(internalFormat, attachment!);
    }

    this._checkFrameBuffer();
    this._rhi._bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  private _createRenderBuffer(
    internalFormat: GLenum,
    attachment: GLenum,
    antiAliasing = this._antiAliasing,
    width = this._target.width,
    height = this._target.height
  ): WebGLRenderbuffer | null {
    const gl = this._gl;
    const renderBuffer = gl.createRenderbuffer();

    gl.bindRenderbuffer(gl.RENDERBUFFER, renderBuffer);

    if (antiAliasing > 1) {
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, antiAliasing, internalFormat, width, height);
    } else {
      gl.renderbufferStorage(gl.RENDERBUFFER, internalFormat, width, height);
    }

    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, renderBuffer);

    return renderBuffer;
  }

  private _checkFrameBuffer(): void {
    const gl = this._gl;
    const e = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    switch (e) {
      case gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT:
        throw new Error(
          "The attachment types are mismatched or not all framebuffer attachment points are framebuffer attachment complete"
        );
      case gl.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT:
        throw new Error("There is no attachment");
      case gl.FRAMEBUFFER_INCOMPLETE_DIMENSIONS:
        throw new Error(" Height and width of the attachment are not the same.");
      case gl.FRAMEBUFFER_UNSUPPORTED:
        // #5.14.3 Event Types in https://registry.khronos.org/webgl/specs/1.0.0/
        if (!gl.isContextLost()) {
          throw new Error(
            "The format of the attachment is not supported or if depth and stencil attachments are not the same renderbuffer"
          );
        }
        break;
      case gl.FRAMEBUFFER_INCOMPLETE_MULTISAMPLE:
        throw new Error(
          "The values of gl.RENDERBUFFER_SAMPLES are different among attached renderbuffers, or are non-zero if the attached images are a mix of renderbuffers and textures."
        );
    }
  }
}
