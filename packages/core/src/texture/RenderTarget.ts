import { GraphicsResource } from "../asset/GraphicsResource";
import { Engine } from "../Engine";
import { IPlatformRenderTarget } from "../renderingHardwareInterface";
import { RenderBufferDepthFormat } from "./enums/RenderBufferDepthFormat";
import { Texture2D } from "./Texture2D";
import { TextureFormat } from "./enums/TextureFormat";
import { Texture } from "./Texture";
import { TextureCube } from "./TextureCube";
import { TextureUtils } from "./TextureUtils";

/** @internal Stencil bits that may contain application data in this attachment. */
export interface StencilAttachment {
  materialWriteMask: number;
}

/**
 * The render target used for off-screen rendering.
 */
export class RenderTarget extends GraphicsResource {
  /** @internal */
  _platformRenderTarget: IPlatformRenderTarget;

  /** @internal */
  _depth: Texture | TextureFormat | null;
  /** @internal */
  _antiAliasing: number;
  /** @internal */
  _depthFormat: TextureFormat | null = null;

  private readonly _stencilRenderBuffer: StencilAttachment = { materialWriteMask: 0 };
  private _autoGenerateMipmaps: boolean = true;
  private _width: number;
  private _height: number;
  private _colorTextures: Texture[];
  private _depthTexture: Texture | null = null;
  private _memorySize: number = 0;

  /**
   * Whether to automatically generate multi-level textures.
   */
  get autoGenerateMipmaps(): boolean {
    return this._autoGenerateMipmaps;
  }

  set autoGenerateMipmaps(value: boolean) {
    this._autoGenerateMipmaps = value;
  }

  /**
   * Render target width.
   */
  get width(): number {
    return this._width;
  }

  /**
   * Render target height.
   */
  get height(): number {
    return this._height;
  }

  /**
   * Render color textures.
   */
  get colorTextures(): ReadonlyArray<Texture> {
    return this._colorTextures;
  }

  /**
   * Render color texture count.
   */
  get colorTextureCount(): number {
    return this._colorTextures.length;
  }

  /**
   * Depth texture.
   */
  get depthTexture(): Texture | null {
    return this._depthTexture;
  }

  /**
   * Anti-aliasing level.
   * @remarks If the anti-aliasing level set is greater than the maximum level supported by the hardware, the maximum level of the hardware will be used.
   */
  get antiAliasing(): number {
    return this._antiAliasing;
  }

  /** @internal Single-sample targets can share the same texture image. MSAA draws use a private renderbuffer. */
  _getStencilAttachment(mipLevel: number = 0): StencilAttachment {
    const texture = this._depthTexture;
    if (
      texture instanceof Texture2D &&
      TextureUtils.getStencilBits(texture.format) &&
      Math.min(this._antiAliasing, this.engine._hardwareRenderer.capability.maxAntiAliasing) <= 1
    ) {
      return texture._getStencilAttachment(mipLevel);
    }
    return this._stencilRenderBuffer;
  }

  /**
   * Create a render target through color texture and depth format.
   * @param engine - Define the engine to use for this off-screen rendering
   * @param width - Render target width
   * @param height - Render target height
   * @param colorTexture - Render color texture
   * @param depthFormat - Depth format. default TextureFormat.Depth, engine will automatically select the supported precision
   * @param antiAliasing - Anti-aliasing level, default is 1
   */
  constructor(
    engine: Engine,
    width: number,
    height: number,
    colorTexture: Texture | null,
    depthFormat?: TextureFormat | null | RenderBufferDepthFormat,
    antiAliasing?: number
  );

  /**
   * Create a render target through color texture and depth format.
   * @remarks If the color texture is not transmitted, only the depth texture is generated.
   * @param engine - Define the engine to use for this off-screen rendering
   * @param width - Render target width
   * @param height - Render target height
   * @param colorTexture - Render color texture
   * @param depthTexture - Render depth texture
   * @param antiAliasing - Anti-aliasing level, default is 1
   */
  constructor(
    engine: Engine,
    width: number,
    height: number,
    colorTexture: Texture | null,
    depthTexture: Texture | null,
    antiAliasing?: number
  );

  /**
   * Create a render target with color texture array and depth format.
   * @param engine - Define the engine to use for this off-screen rendering
   * @param width - Render target width
   * @param height - Render target height
   * @param colorTextures - Render color texture array
   * @param depthFormat - Depth format. default TextureFormat.Depth,engine will automatically select the supported precision
   * @param antiAliasing - Anti-aliasing level, default is 1
   */
  constructor(
    engine: Engine,
    width: number,
    height: number,
    colorTextures: Texture[],
    depthFormat?: TextureFormat | null | RenderBufferDepthFormat,
    antiAliasing?: number
  );

  /**
   * Create a render target with color texture array and depth texture.
   * @param engine - Define the engine to use for this off-screen rendering
   * @param width - Render target width
   * @param height - Render target height
   * @param colorTextures - Render color texture array
   * @param depthTexture - Depth texture
   * @param antiAliasing - Anti-aliasing level, default is 1
   */
  constructor(
    engine: Engine,
    width: number,
    height: number,
    colorTextures: Texture[],
    depthTexture: Texture | null,
    antiAliasing?: number
  );

  /**
   * @internal
   */
  constructor(
    engine: Engine,
    width: number,
    height: number,
    renderTexture: Texture | Texture[] | null,
    depth: Texture | null | TextureFormat | RenderBufferDepthFormat = TextureFormat.Depth,
    antiAliasing: number = 1
  ) {
    super(engine);

    this._width = width;
    this._height = height;
    this._depth = <Texture | null | TextureFormat>depth;

    this._antiAliasing = antiAliasing;

    let memorySize = 0;
    if (renderTexture) {
      const colorTextures = renderTexture instanceof Array ? renderTexture.slice() : [renderTexture];
      for (let i = 0, n = colorTextures.length; i < n; i++) {
        const colorTexture = colorTextures[i];
        if (colorTexture._isDepthTexture) {
          throw "Render texture can't use depth format.";
        }
        colorTexture._addReferCount(1);
        if (antiAliasing > 1) {
          memorySize += TextureUtils.getMipLevelByteCount(colorTexture.format, width, height);
        }
      }
      this._colorTextures = colorTextures;
    } else {
      this._colorTextures = [];
    }

    if (depth instanceof Texture) {
      if (!depth._isDepthTexture) {
        throw "Depth texture must use depth format.";
      }
      this._depthTexture = depth;
      this._depthTexture._addReferCount(1);
      this._depthFormat = depth.format;
      // MSAA depth RBO or non-MSAA cube depth RBO
      if (antiAliasing > 1 || depth instanceof TextureCube) {
        memorySize += TextureUtils.getMipLevelByteCount(depth.format, width, height);
      }
    } else if (typeof depth === "number") {
      this._depthFormat = <TextureFormat>depth;
      // Depth format always needs a RBO
      memorySize += TextureUtils.getMipLevelByteCount(<TextureFormat>depth, width, height);
    }

    if (antiAliasing > 1) {
      memorySize *= antiAliasing;
    }

    this._platformRenderTarget = engine._hardwareRenderer.createPlatformRenderTarget(this);
    this._memorySize = memorySize;
    if (!engine._isDeviceLost) {
      engine._renderingStatistics._textureMemory += memorySize;
    }
  }

  /**
   * Get the render color texture by index.
   * @param index - Render color texture index
   */
  getColorTexture(index: number = 0): Texture | null {
    return this._colorTextures[index] ?? null;
  }

  /**
   * Generate the mipmap of each attachment texture of the renderTarget according to the configuration.
   */
  generateMipmaps(): void {
    if (this._autoGenerateMipmaps) {
      const colorTextures = this._colorTextures;
      for (let i = 0, n = colorTextures.length; i < n; i++) {
        const colorTexture = colorTextures[i];
        colorTexture.generateMipmaps();
      }
      this._depthTexture && this._depthTexture.generateMipmaps();
    }
  }

  /**
   * @internal
   */
  protected override _onDestroy(): void {
    super._onDestroy();
    if (!this._engine._isDeviceLost) {
      this._engine._renderingStatistics._textureMemory -= this._memorySize;
    }
    this._platformRenderTarget.destroy();
    const { _colorTextures: colorTextures } = this;
    for (let i = 0, n = colorTextures.length; i < n; i++) {
      colorTextures[i]._addReferCount(-1);
    }
    colorTextures.length = 0;
    this._depthTexture?._addReferCount(-1);
    this._depthTexture = null;
    this._depth = null;
  }

  /**
   * @internal
   */
  _blitRenderTarget(): void {
    this._platformRenderTarget.blitRenderTarget();
  }

  /**
   * @internal
   */
  override _rebuild(): void {
    this._stencilRenderBuffer.materialWriteMask = 0;
    this._platformRenderTarget = this._engine._hardwareRenderer.createPlatformRenderTarget(this);
    this._engine._renderingStatistics._textureMemory += this._memorySize;
  }
}
