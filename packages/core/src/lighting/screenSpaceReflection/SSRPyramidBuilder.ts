import { Vector4 } from "@galacean/engine-math";
import type { Engine } from "../../Engine";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import type { Material } from "../../material/Material";
import { ShaderMacro, ShaderProperty } from "../../shader";
import type { RenderTarget, Texture2D } from "../../texture";
import { TextureFilterMode, TextureWrapMode } from "../../texture";
import type { SSRHistoryState } from "./SSRHistoryState";
import type { SSRResourceManager } from "./SSRResourceManager";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import { SSR_PACKED_DEPTH_MACRO, SSRShaderPass } from "./SSRConfig";

/**
 * Builds SSR Hi-Z depth pyramids and linear prefiltered color pyramids, unifying
 * mip 0 depth downsampling and scratch-based software mip-chain generation with zero per-frame allocations.
 * @internal
 */
export class SSRPyramidBuilder {
  private static readonly _matSourceTexelSizeProp = ShaderProperty.getByName("material_SSRSourceTexelSize");
  private static readonly _matDestTexelSizeProp = ShaderProperty.getByName("material_SSRDestTexelSize");
  private static readonly _downsampleFullDepthMacro = ShaderMacro.getByName("SSR_DOWNSAMPLE_FROM_FULL_DEPTH");
  private static readonly _colorPyramidFullResMacro = ShaderMacro.getByName("SSR_COLOR_PYRAMID_FULL_RES");
  private static readonly _colorPyramidKarisDownsampleMacro = ShaderMacro.getByName(
    "SSR_COLOR_PYRAMID_KARIS_DOWNSAMPLE"
  );

  private readonly _engine: Engine;
  private readonly _material: Material;
  private readonly _history: SSRHistoryState;
  private readonly _resources: SSRResourceManager;

  private readonly _sourceTexelSize = new Vector4();
  private readonly _destTexelSize = new Vector4();
  private readonly _scaleOffset = new Vector4();
  private readonly _subViewport = new Vector4();

  constructor(engine: Engine, material: Material, history: SSRHistoryState, resources: SSRResourceManager) {
    this._engine = engine;
    this._material = material;
    this._history = history;
    this._resources = resources;
  }

  /**
   * Build the Hi-Z depth pyramid from the shared prepass depth texture.
   */
  prepareDepthAndHiZ(
    fullDepthTex: Texture2D,
    frame: SSRFrameConfig,
    caps: SSRCapabilities,
    buildHiZMips: boolean
  ): void {
    const { traceWidth: traceW, traceHeight: traceH } = frame;
    const currHiZRT = this._resources.hiZRT[this._history.hiZPingPongIndex]!;
    const engine = this._engine;
    const material = this._material;
    const materialData = material.shaderData;

    const sourceWidth = fullDepthTex.width;
    const sourceHeight = fullDepthTex.height;
    const needDownsample = sourceWidth !== traceW || sourceHeight !== traceH;
    if (needDownsample) {
      materialData.enableMacro(SSRPyramidBuilder._downsampleFullDepthMacro);
      this._sourceTexelSize.set(1 / sourceWidth, 1 / sourceHeight, sourceWidth, sourceHeight);
      this._destTexelSize.set(1 / traceW, 1 / traceH, traceW, traceH);
      materialData.setVector4(SSRPyramidBuilder._matSourceTexelSizeProp, this._sourceTexelSize);
      materialData.setVector4(SSRPyramidBuilder._matDestTexelSizeProp, this._destTexelSize);
    }

    const packedDepth = caps.usesPackedDepthRG8;
    if (packedDepth) {
      materialData.enableMacro(SSR_PACKED_DEPTH_MACRO);
    }
    Blitter.blitTexture(
      engine,
      fullDepthTex,
      currHiZRT,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.BuildHiZMip0
    );
    if (packedDepth) {
      materialData.disableMacro(SSR_PACKED_DEPTH_MACRO);
    }
    if (needDownsample) {
      materialData.disableMacro(SSRPyramidBuilder._downsampleFullDepthMacro);
    }

    if (!buildHiZMips || frame.maxHiZMip <= 0) {
      return;
    }

    this._buildMipChainWithScratch(currHiZRT, frame.maxHiZMip, SSRShaderPass.BuildHiZMipN, packedDepth);
  }

  /**
   * Capture prefiltered Frame N color into mip 0 of `prevColorPyramidRT`, then generate mips `1..maxColorMip`
   * via hardware `generateMipmaps()` when eligible or via the pooled mip-1 scratch fallback.
   */
  buildColorPyramid(
    srcColorTex: Texture2D,
    caps: SSRCapabilities,
    frame: SSRFrameConfig,
    sourceViewport: Vector4
  ): void {
    const prevColorPyramidRT = this._resources.prevColorPyramidRT!;
    const prevColorPyramidTex = prevColorPyramidRT.getColorTexture(0) as Texture2D;
    const { colorWidth: colorW, colorHeight: colorH, maxColorMip, isFullResColorPyramid: isFullRes } = frame;
    const { colorPyramidFormat: colorFormat, colorPyramidSRGB: colorSRGB } = caps;
    const engine = this._engine;
    const material = this._material;
    const materialData = material.shaderData;

    if (isFullRes) {
      materialData.enableMacro(SSRPyramidBuilder._colorPyramidFullResMacro);
    } else {
      this._destTexelSize.set(1 / colorW, 1 / colorH, colorW, colorH);
      materialData.setVector4(SSRPyramidBuilder._matDestTexelSizeProp, this._destTexelSize);
    }
    let scaleOffset: Vector4 | undefined;
    if (sourceViewport !== PipelineUtils.defaultViewport) {
      // Quantize to integer pixels to match WebGL `gl.viewport` truncation and avoid split-screen cross-viewport bleed.
      const rtW = srcColorTex.width;
      const rtH = srcColorTex.height;
      const px = Math.max(0, Math.trunc(sourceViewport.x * rtW));
      const py = Math.max(0, Math.trunc(sourceViewport.y * rtH));
      const pw = Math.max(0, Math.min(rtW - px, Math.trunc(sourceViewport.z * rtW)));
      const ph = Math.max(0, Math.min(rtH - py, Math.trunc(sourceViewport.w * rtH)));
      this._scaleOffset.set(pw / rtW, ph / rtH, px / rtW, py / rtH);
      scaleOffset = this._scaleOffset;
    }
    Blitter.blitTexture(
      engine,
      srcColorTex,
      prevColorPyramidRT,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.ColorPyramidPrefilter,
      scaleOffset,
      0
    );
    if (isFullRes) {
      materialData.disableMacro(SSRPyramidBuilder._colorPyramidFullResMacro);
    }

    if (maxColorMip <= 0) {
      return;
    }

    // Hardware generateMipmaps covers downsampled tiers when supported; full-res VeryHigh uses Karis software downsample.
    if (!isFullRes && engine._hardwareRenderer.supportsGenerateMipmaps(colorFormat, colorSRGB)) {
      prevColorPyramidTex.generateMipmaps();
      return;
    }

    this._buildMipChainWithScratch(prevColorPyramidRT, maxColorMip, SSRShaderPass.ColorPyramidDownsample);
  }

  /**
   * Build `1..maxMip` into `destRT` using a single pooled mip-1 scratch RT:
   * render `mip N` into sub-viewport `[0, 0, dstW / mip1W, dstH / mip1H]` and copy that rectangle to `destRT` mip `N`.
   */
  private _buildMipChainWithScratch(
    destRT: RenderTarget,
    maxMip: number,
    downsamplePass: SSRShaderPass,
    packedDepth: boolean = false
  ): void {
    const destTex = destRT.getColorTexture(0) as Texture2D;
    const baseW = destTex.width;
    const baseH = destTex.height;
    const engine = this._engine;
    const pool = engine._renderTargetPool;
    const material = this._material;
    const materialData = material.shaderData;
    const isHiZ = downsamplePass === SSRShaderPass.BuildHiZMipN;
    const mip1W = Math.max(1, baseW >> 1);
    const mip1H = Math.max(1, baseH >> 1);

    const scratchRT = pool.allocateRenderTarget(
      mip1W,
      mip1H,
      destTex.format,
      null,
      false,
      false,
      destTex.isSRGBColorSpace,
      1,
      TextureWrapMode.Clamp,
      isHiZ ? TextureFilterMode.Point : TextureFilterMode.Bilinear
    );
    const scratchTex = scratchRT.getColorTexture(0) as Texture2D;
    scratchRT.autoGenerateMipmaps = false;

    let srcW = baseW;
    let srcH = baseH;
    for (let mip = 1; mip <= maxMip; mip++) {
      const dstW = Math.max(1, baseW >> mip);
      const dstH = Math.max(1, baseH >> mip);
      this._sourceTexelSize.set(1 / srcW, 1 / srcH, srcW, srcH);
      materialData.setVector4(SSRPyramidBuilder._matSourceTexelSizeProp, this._sourceTexelSize);
      if (isHiZ) {
        this._destTexelSize.set(1 / dstW, 1 / dstH, dstW, dstH);
        materialData.setVector4(SSRPyramidBuilder._matDestTexelSizeProp, this._destTexelSize);
      }
      const enableKaris = !isHiZ && mip === 1;
      if (enableKaris) {
        materialData.enableMacro(SSRPyramidBuilder._colorPyramidKarisDownsampleMacro);
      }
      if (packedDepth) {
        materialData.enableMacro(SSR_PACKED_DEPTH_MACRO);
      }

      const vpW = dstW / mip1W;
      const vpH = dstH / mip1H;
      // Add a sub-pixel epsilon to the normalized viewport so IEEE-754 rounding (e.g. 49 * (1/49) = 0.9999999999999999)
      // never truncates to 0 in WebGL integer viewport conversion, while keeping `_scaleOffset` exact.
      this._subViewport.set(0, 0, Math.min(1, (dstW + 1e-4) / mip1W), Math.min(1, (dstH + 1e-4) / mip1H));
      Blitter.blitTexture(
        engine,
        destTex,
        scratchRT,
        mip - 1,
        this._subViewport,
        material,
        downsamplePass,
        undefined,
        0
      );
      if (packedDepth) {
        // Disable before CopyTexture so RG8 devices do not compile a duplicate CopyTexture variant.
        materialData.disableMacro(SSR_PACKED_DEPTH_MACRO);
      }
      if (enableKaris) {
        materialData.disableMacro(SSRPyramidBuilder._colorPyramidKarisDownsampleMacro);
      }

      this._scaleOffset.set(vpW, vpH, 0, 0);
      Blitter.blitTexture(
        engine,
        scratchTex,
        destRT,
        0,
        PipelineUtils.defaultViewport,
        material,
        SSRShaderPass.CopyTexture,
        this._scaleOffset,
        mip
      );

      srcW = dstW;
      srcH = dstH;
    }

    pool.freeRenderTarget(scratchRT);
  }
}
