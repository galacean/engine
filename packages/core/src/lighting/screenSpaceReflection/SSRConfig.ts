import { Matrix, Vector4 } from "@galacean/engine-math";
import { DepthPrepass } from "../../RenderPipeline/DepthPrepass";
import type { IHardwareRenderer } from "../../renderingHardwareInterface";
import { ShaderMacro } from "../../shader";
import { TextureFormat } from "../../texture";
import type { ScreenSpaceReflection } from "./ScreenSpaceReflection";
import { ScreenSpaceReflectionQuality } from "../enums/ScreenSpaceReflectionQuality";

/**
 * Runtime lifecycle state of the per-camera SSR state machine.
 * @internal
 */
export enum SSRRuntimeState {
  Disabled = "disabled",
  Skipped = "skipped",
  WarmupColor = "warmup-color",
  FirstTrace = "first-trace",
  ActiveSteady = "active-steady",
  ContextLost = "context-lost"
}

/**
 * Pass order in ScreenSpaceReflection.shader.
 * @internal
 */
export enum SSRShaderPass {
  BuildHiZMip0,
  BuildHiZMipN,
  CopyTexture,
  HiZTrace,
  TemporalResolve,
  ColorPyramidPrefilter,
  ColorPyramidDownsample,
  BilateralUpsample
}

/**
 * Shared macro enabling RG8-packed linear eye depth encoding/decoding across Hi-Z, trace, and temporal passes.
 * @internal
 */
export const SSR_PACKED_DEPTH_MACRO = ShaderMacro.getByName("SSR_PACKED_DEPTH_RG8");

const MAX_HIZ_MIP = 6;
const MAX_COLOR_PYRAMID_MIP = 5;
const MAX_COLOR_PYRAMID_MIP_FULL = 6;
const MAX_NON_VERY_HIGH_LONG_EDGE = 960;

/**
 * Immutable quality preset parameters indexed by `ScreenSpaceReflectionQuality`.
 * @internal
 */
export interface SSRQualityPreset {
  readonly traceScale: number;
  readonly colorScale: number;
  readonly maxSteps: number;
  readonly useTemporal: boolean;
  readonly useBilateral: boolean;
  readonly useHighVirtual: boolean;
  readonly useLinearTrace: boolean;
  readonly maxColorMipCap: number;
  readonly capLongEdge: boolean;
}

const QUALITY_PRESETS: Readonly<Record<ScreenSpaceReflectionQuality, SSRQualityPreset>> = {
  [ScreenSpaceReflectionQuality.Low]: {
    traceScale: 0.25,
    colorScale: 0.5,
    maxSteps: 12,
    useTemporal: false,
    useBilateral: false,
    useHighVirtual: false,
    useLinearTrace: true,
    maxColorMipCap: MAX_COLOR_PYRAMID_MIP,
    capLongEdge: true
  },
  [ScreenSpaceReflectionQuality.Medium]: {
    traceScale: 0.5,
    colorScale: 0.5,
    maxSteps: 28,
    useTemporal: true,
    useBilateral: false,
    useHighVirtual: false,
    useLinearTrace: true,
    maxColorMipCap: MAX_COLOR_PYRAMID_MIP,
    capLongEdge: true
  },
  [ScreenSpaceReflectionQuality.High]: {
    traceScale: 0.5,
    colorScale: 0.5,
    maxSteps: 28,
    useTemporal: true,
    useBilateral: true,
    useHighVirtual: true,
    useLinearTrace: false,
    maxColorMipCap: MAX_COLOR_PYRAMID_MIP,
    capLongEdge: true
  },
  [ScreenSpaceReflectionQuality.VeryHigh]: {
    traceScale: 1.0,
    colorScale: 1.0,
    maxSteps: 64,
    useTemporal: true,
    useBilateral: false,
    useHighVirtual: true,
    useLinearTrace: false,
    maxColorMipCap: MAX_COLOR_PYRAMID_MIP_FULL,
    capLongEdge: false
  }
};

/**
 * GPU formats and encodings selected for this camera.
 * @internal
 */
export class SSRCapabilities {
  depthColorFormat: TextureFormat = TextureFormat.R16_SFloat;
  normalRoughnessFormat: TextureFormat = TextureFormat.R16G16B16A16_SFloat;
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
  readonly invProjMat = new Matrix();
  readonly invViewMat = new Matrix();
  readonly currentVPMat = new Matrix();
  readonly currentViewZRow = new Vector4();
  preset: SSRQualityPreset = QUALITY_PRESETS[ScreenSpaceReflectionQuality.Medium];
  traceWidth: number = 0;
  traceHeight: number = 0;
  colorWidth: number = 0;
  colorHeight: number = 0;
  maxHiZMip: number = 0;
  maxColorMip: number = 0;
  isHDR: boolean = false;
  isFullResColorPyramid: boolean = false;
}

/**
 * SSR pipeline preset resolution, hardware format capability probing, and per-frame configuration helpers.
 * @internal
 */
export class SSRConfig {
  /**
   * Probe RHI render-target format support and write effective SSR precision formats into `out` in place.
   */
  static detectCapabilities(rhi: IHardwareRenderer, isHDR: boolean, out: SSRCapabilities): void {
    out.usesPackedDepthRG8 = !rhi.supportsRenderTargetColorFormat(TextureFormat.R16_SFloat);
    out.depthColorFormat = out.usesPackedDepthRG8 ? TextureFormat.R8G8_UNorm : TextureFormat.R16_SFloat;

    const normalRoughnessFormat = DepthPrepass.resolveNormalRoughnessFormat(rhi);
    const supportsRGBA16F = normalRoughnessFormat === TextureFormat.R16G16B16A16_SFloat;
    out.normalRoughnessFormat = normalRoughnessFormat;
    out.ssrColorFormat = isHDR && supportsRGBA16F ? TextureFormat.R16G16B16A16_SFloat : TextureFormat.R8G8B8A8_UNorm;
    out.ssrColorSRGB = out.ssrColorFormat === TextureFormat.R8G8B8A8_UNorm;

    // Intentionally prefer R11G11B10_UFloat even in LDR when supported: avoids sRGB conversion overhead
    // and guarantees linear hardware mipmap filtering on non-VeryHigh tiers at the same 32 bpp.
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
   * Populate resolved trace/color dimensions, settings, and preset reference in `frame` in place.
   */
  static applyQualityPreset(vpW: number, vpH: number, settings: ScreenSpaceReflection, frame: SSRFrameConfig): void {
    const preset = QUALITY_PRESETS[settings.quality];
    frame.settings = settings;
    let scale = preset.traceScale;
    let colorScale = preset.colorScale;
    if (preset.capLongEdge) {
      // Non-VeryHigh presets cap the long edge at 960px while clamping scale to at least 0.25x on ultra-high-res viewports.
      const maxCappedScale = MAX_NON_VERY_HIGH_LONG_EDGE / Math.max(vpW, vpH);
      scale = Math.max(0.25, Math.min(scale, maxCappedScale));
      colorScale = Math.max(0.25, Math.min(colorScale, maxCappedScale));
    }
    const traceWidth = Math.max(1, Math.floor(vpW * scale));
    const traceHeight = Math.max(1, Math.floor(vpH * scale));
    const colorWidth = Math.max(1, Math.floor(vpW * colorScale));
    const colorHeight = Math.max(1, Math.floor(vpH * colorScale));
    frame.preset = preset;
    frame.traceWidth = traceWidth;
    frame.traceHeight = traceHeight;
    frame.colorWidth = colorWidth;
    frame.colorHeight = colorHeight;
    frame.maxHiZMip = preset.useLinearTrace
      ? 0
      : Math.min(MAX_HIZ_MIP, Math.floor(Math.log2(Math.min(traceWidth, traceHeight))));
    frame.maxColorMip = Math.min(preset.maxColorMipCap, Math.floor(Math.log2(Math.min(colorWidth, colorHeight))));
    frame.isFullResColorPyramid = colorScale >= 1.0;
  }
}
