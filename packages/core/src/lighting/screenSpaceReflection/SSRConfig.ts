import { Matrix, Vector4 } from "@galacean/engine-math";
import type { IHardwareRenderer } from "../../renderingHardwareInterface";
import { ShaderMacro } from "../../shader";
import { TextureFormat } from "../../texture";
import { ScreenSpaceReflectionResolution } from "../enums/ScreenSpaceReflectionResolution";
import type { ScreenSpaceReflection } from "./ScreenSpaceReflection";

/**
 * Runtime lifecycle state of the per-camera SSR state machine.
 * @internal
 */
export enum SSRRuntimeState {
  Disabled = "disabled",
  Skipped = "skipped",
  WarmupColor = "warmup-color",
  Active = "active",
  ContextLost = "context-lost"
}

/**
 * Pass order in ScreenSpaceReflection.shader.
 * @internal
 */
export enum SSRShaderPass {
  BuildLinearDepth = 0,
  Trace = 1,
  CaptureColor = 2
}

/**
 * Shared macro enabling RG8-packed linear eye depth encoding/decoding across linear-depth and trace passes.
 * @internal
 */
export const SSR_PACKED_DEPTH_MACRO = ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8");

const HALF_MAX_STEPS = 16;
const FULL_MAX_STEPS = 24;
const HALF_MAX_COLOR_MIP = 5;
const FULL_MAX_COLOR_MIP = 6;

/**
 * GPU formats and encodings selected for this camera.
 * @internal
 */
export class SSRCapabilities {
  depthColorFormat: TextureFormat = TextureFormat.R16_SFloat;
  ssrColorFormat: TextureFormat = TextureFormat.R16G16B16A16_SFloat;
  ssrColorSRGB: boolean = false;
  colorPyramidFormat: TextureFormat = TextureFormat.R11G11B10_UFloat;
  colorPyramidSRGB: boolean = false;
  usesPackedDepthRG8: boolean = false;
}

/**
 * Settings, transforms and target sizes shared by the SSR stages of one camera.
 * @internal
 */
export class SSRFrameConfig {
  settings!: ScreenSpaceReflection;
  readonly currentVPMat = new Matrix();
  readonly currentViewZRow = new Vector4();
  width: number = 0;
  height: number = 0;
  maxSteps: number = HALF_MAX_STEPS;
  maxColorMip: number = 0;
  isHDR: boolean = false;
}

/**
 * SSR resolution scaling, hardware format capability probing, and per-frame configuration helpers.
 * @internal
 */
export class SSRConfig {
  /**
   * Probe RHI render-target format support and write effective SSR precision formats into `out` in place.
   */
  static detectCapabilities(rhi: IHardwareRenderer, isHDR: boolean, out: SSRCapabilities): void {
    out.usesPackedDepthRG8 = !rhi.supportsRenderTargetColorFormat(TextureFormat.R16_SFloat);
    out.depthColorFormat = out.usesPackedDepthRG8 ? TextureFormat.R8G8_UNorm : TextureFormat.R16_SFloat;

    const supportsRGBA16F = rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat);
    out.ssrColorFormat = isHDR && supportsRGBA16F ? TextureFormat.R16G16B16A16_SFloat : TextureFormat.R8G8B8A8_UNorm;
    out.ssrColorSRGB = out.ssrColorFormat === TextureFormat.R8G8B8A8_UNorm;

    // Prefer R11G11B10_UFloat even in LDR when supported: avoids sRGB conversion overhead
    // and guarantees linear hardware mipmap filtering at 32 bpp.
    if (rhi.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)) {
      out.colorPyramidFormat = TextureFormat.R11G11B10_UFloat;
      out.colorPyramidSRGB = false;
    } else if (isHDR && supportsRGBA16F) {
      out.colorPyramidFormat = TextureFormat.R16G16B16A16_SFloat;
      out.colorPyramidSRGB = false;
    } else {
      out.colorPyramidFormat = TextureFormat.R8G8B8A8_UNorm;
      out.colorPyramidSRGB = true;
    }
  }

  /**
   * Populate exact target dimensions, step budget, and color-pyramid mip cap in `frame` in place.
   */
  static applyResolution(vpW: number, vpH: number, settings: ScreenSpaceReflection, frame: SSRFrameConfig): void {
    const isFull = settings.resolution === ScreenSpaceReflectionResolution.Full;
    const scale = isFull ? 1.0 : 0.5;
    const width = Math.max(1, Math.floor(vpW * scale));
    const height = Math.max(1, Math.floor(vpH * scale));
    frame.settings = settings;
    frame.width = width;
    frame.height = height;
    frame.maxSteps = isFull ? FULL_MAX_STEPS : HALF_MAX_STEPS;
    frame.maxColorMip = Math.min(
      isFull ? FULL_MAX_COLOR_MIP : HALF_MAX_COLOR_MIP,
      Math.floor(Math.log2(Math.min(width, height)))
    );
  }
}
