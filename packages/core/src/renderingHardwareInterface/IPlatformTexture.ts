import { TextureFilterMode, TextureWrapMode } from "../texture";
import { TextureDepthCompareFunction } from "../texture/enums/TextureDepthCompareFunction";

/**
 * Texture interface specification.
 */
export interface IPlatformTexture {
  /**
   * Wrapping mode for texture coordinate S.
   */
  wrapModeU: TextureWrapMode;

  /**
   * Wrapping mode for texture coordinate T.
   */
  wrapModeV: TextureWrapMode;

  /**
   * Filter mode for texture.
   */
  filterMode: TextureFilterMode;

  /**
   * Anisotropic level for texture.
   */
  anisoLevel: number;

  /**
   *  Filter mode when texture as depth Texture.
   */
  depthCompareFunction: TextureDepthCompareFunction;

  /**
   * Destroy texture.
   */
  destroy(): void;

  /**
   * Generate multi-level textures based on the 0th level data.
   */
  generateMipmaps(): void;

  /**
   * Restrict the texture sampling mipmap level range `[baseLevel, maxLevel]`.
   * @param baseLevel - Base mipmap level
   * @param maxLevel - Maximum mipmap level (defaults to `baseLevel` for single-mip sampling)
   */
  setMipLevelRange(baseLevel: number, maxLevel?: number): void;

  /**
   * Reset the texture sampling mipmap level range back to the full mipmap chain.
   */
  resetMipLevelRange(): void;

  setUseDepthCompareMode(value: boolean);
}
