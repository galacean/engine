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
  private _gl: WebGL2RenderingContext;
  private _target: RenderTarget;
  private _frameBuffer: WebGLFramebuffer | null;
  private _mipFrameBuffers: (WebGLFramebuffer | null)[] = [];
  private _MSAAFrameBuffer: WebGLFramebuffer | null;
  private _depthRenderBuffer: WebGLRenderbuffer | null = null;
  private _mipDepthRenderBuffers: (WebGLRenderbuffer | null)[] = [];
  private _depthRenderBufferFormat: GLenum = 0;
  private _depthRenderBufferAttachment: GLenum = 0;
  private _MSAAColorRenderBuffers: (WebGLRenderbuffer | null)[] = [];
  private _MSAADepthRenderBuffer: WebGLRenderbuffer | null = null;
  private _oriDrawBuffers: GLenum[];
  private _blitDrawBuffers: GLenum[] | null = null;
  private _antiAliasing: number;
  private _isCube: boolean;

  /**
   * Create render target in WebGL platform.
   */
  constructor(rhi: WebGLGraphicDevice, target: RenderTarget) {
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

    this._isCube = _colorTextures.some((v: Texture) => v instanceof TextureCube) || _depth instanceof TextureCube;

    // bind main FBO (mip 0)
    this._bindMainFBO();

    // bind MSAA FBO
    if (this._antiAliasing > 1) {
      this._MSAAFrameBuffer = this._gl.createFramebuffer();
      this._bindMSAAFBO();
    }
  }

  /**
   * Activate the cached framebuffer for the requested mip level and cube face.
   * @param mipLevel - Mip level to render into
   * @param faceIndex - Cube texture face
   */
  activeRenderTarget(mipLevel: number = 0, faceIndex: TextureCubeFace = TextureCubeFace.PositiveX): void {
    if (!Number.isInteger(mipLevel) || mipLevel < 0) {
      throw new RangeError(`RenderTarget mipLevel must be a non-negative integer, got ${mipLevel}.`);
    }
    if (this._isCube && (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= 6)) {
      throw new RangeError(`RenderTarget cube faceIndex must be an integer in [0, 5], got ${faceIndex}.`);
    }

    const gl = this._gl;
    const slot = this._isCube ? mipLevel * 6 + faceIndex : mipLevel;
    let frameBuffer = this._mipFrameBuffers[slot];
    if (!frameBuffer) {
      frameBuffer = this._createMipFBO(mipLevel, faceIndex);
      this._mipFrameBuffers[slot] = frameBuffer;
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuffer);
    }

    this._frameBuffer = frameBuffer;

    if (this._MSAAFrameBuffer) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._MSAAFrameBuffer);
    }
  }

  /**
   * Blit FBO.
   */
  blitRenderTarget(): void {
    if (!this._MSAAFrameBuffer) return;

    const gl = this._gl;
    const mask = gl.COLOR_BUFFER_BIT | (this._target.depthTexture ? gl.DEPTH_BUFFER_BIT : 0);
    const { colorTextureCount, width, height } = this._target;

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._MSAAFrameBuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._frameBuffer);

    for (let textureIndex = 0; textureIndex < colorTextureCount; textureIndex++) {
      const attachment = gl.COLOR_ATTACHMENT0 + textureIndex;

      this._blitDrawBuffers![textureIndex] = attachment;

      gl.readBuffer(attachment);
      gl.drawBuffers(this._blitDrawBuffers!);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, mask, gl.NEAREST);

      this._blitDrawBuffers![textureIndex] = gl.NONE;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Destroy render target.
   */
  destroy(): void {
    const gl = this._gl;
    const mipFrameBuffers = this._mipFrameBuffers;
    for (let i = 0, n = mipFrameBuffers.length; i < n; i++) {
      const frameBuffer = mipFrameBuffers[i];
      if (frameBuffer) {
        gl.deleteFramebuffer(frameBuffer);
      }
    }

    const mipDepthRenderBuffers = this._mipDepthRenderBuffers;
    for (let i = 0, n = mipDepthRenderBuffers.length; i < n; i++) {
      const depthRenderBuffer = mipDepthRenderBuffers[i];
      if (depthRenderBuffer) {
        gl.deleteRenderbuffer(depthRenderBuffer);
      }
    }

    this._MSAAFrameBuffer && gl.deleteFramebuffer(this._MSAAFrameBuffer);
    this._MSAADepthRenderBuffer && gl.deleteRenderbuffer(this._MSAADepthRenderBuffer);

    for (let i = 0; i < this._MSAAColorRenderBuffers.length; i++) {
      gl.deleteRenderbuffer(this._MSAAColorRenderBuffers[i]);
    }

    mipFrameBuffers.length = 0;
    mipDepthRenderBuffers.length = 0;
    this._frameBuffer = null!;
    this._depthRenderBuffer = null;
    this._MSAAFrameBuffer = null;
    this._MSAAColorRenderBuffers.length = 0;
    this._MSAADepthRenderBuffer = null;
  }

  private _bindMainFBO(): void {
    const gl = this._gl;
    const { _depth, colorTextureCount } = this._target;
    const drawBuffers = new Array<GLenum>(colorTextureCount);

    for (let i = 0; i < colorTextureCount; i++) {
      drawBuffers[i] = gl.COLOR_ATTACHMENT0 + i;
    }
    this._oriDrawBuffers = drawBuffers;

    if (_depth !== null && !(_depth instanceof Texture) && this._antiAliasing <= 1) {
      const { internalFormat, attachment } = GLTexture._getRenderBufferDepthFormatDetail(_depth, gl);
      this._depthRenderBufferFormat = internalFormat;
      this._depthRenderBufferAttachment = attachment!;
    }

    const frameBuffer = this._createMipFBO(0, TextureCubeFace.PositiveX);
    this._frameBuffer = frameBuffer;
    this._mipFrameBuffers[0] = frameBuffer;
    this._depthRenderBuffer = this._mipDepthRenderBuffers[0] ?? null;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  private _createMipFBO(mipLevel: number, faceIndex: TextureCubeFace): WebGLFramebuffer | null {
    const gl = this._gl;
    const { _depth, colorTextureCount, width, height } = this._target;
    const frameBuffer = gl.createFramebuffer();

    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuffer);

    /** color attachments */
    for (let i = 0; i < colorTextureCount; i++) {
      const colorTexture = this._target.getColorTexture(i)!;
      const isCube = colorTexture instanceof TextureCube;
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0 + i,
        isCube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + faceIndex : gl.TEXTURE_2D,
        (colorTexture._platformTexture as GLTexture)._glTexture,
        mipLevel
      );
    }

    if (colorTextureCount > 1) {
      gl.drawBuffers(this._oriDrawBuffers);
    }

    /** depth attachment */
    if (_depth !== null) {
      if (_depth instanceof Texture) {
        const isCube = _depth instanceof TextureCube;
        const platformTexture = _depth._platformTexture as GLTexture;
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          platformTexture._formatDetail.attachment!,
          isCube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + faceIndex : gl.TEXTURE_2D,
          platformTexture._glTexture,
          mipLevel
        );
      } else if (this._depthRenderBufferFormat) {
        let depthRenderBuffer = this._mipDepthRenderBuffers[mipLevel];
        if (!depthRenderBuffer) {
          const mipWidth = Math.max(1, width >> mipLevel);
          const mipHeight = Math.max(1, height >> mipLevel);
          depthRenderBuffer = this._createRenderBuffer(
            this._depthRenderBufferFormat,
            this._depthRenderBufferAttachment,
            mipWidth,
            mipHeight
          );
          this._mipDepthRenderBuffers[mipLevel] = depthRenderBuffer;
          if (mipLevel > 0) {
            this._target._addDepthRenderBufferMemory(
              TextureUtils.getMipLevelByteCount(this._target._depthFormat!, mipWidth, mipHeight)
            );
          }
          gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        } else {
          gl.framebufferRenderbuffer(
            gl.FRAMEBUFFER,
            this._depthRenderBufferAttachment,
            gl.RENDERBUFFER,
            depthRenderBuffer
          );
        }
      }
    }

    return frameBuffer;
  }

  private _bindMSAAFBO(): void {
    const gl = this._gl;

    const { _depth, colorTextureCount } = this._target;

    this._blitDrawBuffers = new Array(colorTextureCount);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this._MSAAFrameBuffer);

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
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  private _createRenderBuffer(
    internalFormat: GLenum,
    attachment: GLenum,
    width: number = this._target.width,
    height: number = this._target.height
  ): WebGLRenderbuffer | null {
    const gl = this._gl;
    const antiAliasing = this._antiAliasing;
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
