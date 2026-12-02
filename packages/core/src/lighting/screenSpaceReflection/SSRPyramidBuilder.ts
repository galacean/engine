import { Vector4 } from "@galacean/engine-math";
import type { Engine } from "../../Engine";
import { Blitter } from "../../RenderPipeline/Blitter";
import { PipelineUtils } from "../../RenderPipeline/PipelineUtils";
import type { Material } from "../../material/Material";
import { ShaderMacro, ShaderProperty } from "../../shader";
import type { Texture2D } from "../../texture";
import { ScreenSpaceReflectionResolution } from "../enums/ScreenSpaceReflectionResolution";
import type { SSRCapabilities, SSRFrameConfig } from "./SSRConfig";
import { SSR_PACKED_DEPTH_MACRO, SSRShaderPass } from "./SSRConfig";
import type { SSRHistoryState } from "./SSRHistoryState";
import type { SSRResourceManager } from "./SSRResourceManager";

/**
 * Builds SSR single-level linear depth and hardware-mipmapped color history pyramids
 * with zero per-frame allocations.
 * @internal
 */
export class SSRPyramidBuilder {
  private static readonly _matDestTexelSizeProp = ShaderProperty.getByName("material_SSRDestTexelSize");
  private static readonly _downsampleFullDepthMacro = ShaderMacro.getByName("SSR_DOWNSAMPLE_FROM_FULL_DEPTH");
  private static readonly _colorPyramidFullResMacro = ShaderMacro.getByName("SSR_COLOR_PYRAMID_FULL_RES");

  private readonly _engine: Engine;
  private readonly _material: Material;
  private readonly _history: SSRHistoryState;
  private readonly _resources: SSRResourceManager;

  private readonly _destTexelSize = new Vector4();
  private readonly _scaleOffset = new Vector4();

  constructor(engine: Engine, material: Material, history: SSRHistoryState, resources: SSRResourceManager) {
    this._engine = engine;
    this._material = material;
    this._history = history;
    this._resources = resources;
    material.shaderData.setVector4(SSRPyramidBuilder._matDestTexelSizeProp, this._destTexelSize);
  }

  /**
   * Build single-level mip 0 linear eye depth from the shared prepass depth texture.
   */
  buildLinearDepth(fullDepthTex: Texture2D, frame: SSRFrameConfig, caps: SSRCapabilities): void {
    const { width, height } = frame;
    const currLinearDepthRT = this._resources.linearDepthRT[this._history.linearDepthPingPongIndex]!;
    const material = this._material;
    const materialData = material.shaderData;

    const needDownsample = Math.trunc(fullDepthTex.width) !== width || Math.trunc(fullDepthTex.height) !== height;
    if (needDownsample) {
      materialData.enableMacro(SSRPyramidBuilder._downsampleFullDepthMacro);
      this._destTexelSize.set(1 / width, 1 / height, width, height);
    }

    const packedDepth = caps.usesPackedDepthRG8;
    if (packedDepth) {
      materialData.enableMacro(SSR_PACKED_DEPTH_MACRO);
    }
    Blitter.blitTexture(
      this._engine,
      fullDepthTex,
      currLinearDepthRT,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.BuildLinearDepth
    );
    if (packedDepth) {
      materialData.disableMacro(SSR_PACKED_DEPTH_MACRO);
    }
    if (needDownsample) {
      materialData.disableMacro(SSRPyramidBuilder._downsampleFullDepthMacro);
    }
  }

  /**
   * Capture Frame N scene color into mip 0 of `prevColorPyramidRT` (`Half`: 4-tap Karis prefilter,
   * `Full`: 1-tap copy) and generate its mip chain via hardware `generateMipmaps()`.
   */
  buildColorPyramid(srcColorTex: Texture2D, frame: SSRFrameConfig, sourceViewport: Vector4): void {
    const prevColorPyramidRT = this._resources.prevColorPyramidRT!;
    const prevColorTex = prevColorPyramidRT.getColorTexture(0) as Texture2D;
    const { width, height, settings } = frame;
    const isFullRes = settings.resolution === ScreenSpaceReflectionResolution.Full;
    const material = this._material;
    const materialData = material.shaderData;

    if (isFullRes) {
      materialData.enableMacro(SSRPyramidBuilder._colorPyramidFullResMacro);
    } else {
      this._destTexelSize.set(1 / width, 1 / height, width, height);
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
      this._engine,
      srcColorTex,
      prevColorPyramidRT,
      0,
      PipelineUtils.defaultViewport,
      material,
      SSRShaderPass.CaptureColor,
      scaleOffset
    );
    if (isFullRes) {
      materialData.disableMacro(SSRPyramidBuilder._colorPyramidFullResMacro);
    }

    prevColorTex.generateMipmaps();
  }
}
