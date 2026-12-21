import { Color, Matrix, Matrix3x3, Vector3, Vector4 } from "@galacean/engine-math";
import { Logger } from "../../base/Logger";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ShaderMacro, ShaderProperty } from "../../shader";
import { Texture, Texture2D } from "../../texture";
import { PostProcessEffect } from "../PostProcessEffect";
import {
  PostProcessEffectColorParameter,
  PostProcessEffectFloatParameter,
  PostProcessEffectTextureParameter
} from "../PostProcessEffectParameter";

const LINEAR_TO_LMS = new Matrix3x3(
  0.390405,
  0.0708416,
  0.0231082,
  0.549941,
  0.963172,
  0.128021,
  0.00892632,
  0.00135775,
  0.936245
);
const LMS_TO_LINEAR = LINEAR_TO_LMS.clone().invert();
const D65_X = 0.31271;
const D65_Y = daylightY(D65_X);
const D65_UNIT_X = D65_X / D65_Y;
const D65_UNIT_Z = (1 - D65_X - D65_Y) / D65_Y;
const DAYLIGHT_4000K_X_OFFSET = 0.382343625 - D65_X;
const warnedLookupTextures = new WeakSet<Texture>();

function daylightY(x: number): number {
  return 2.87 * x - 3 * x * x - 0.27509507;
}

// Compare both white points in the same cone response at unit luminance (Y = 1).
function coneGainDelta(X: number, Z: number, a: number, b: number, c: number): number {
  return (a * D65_UNIT_X + b + c * D65_UNIT_Z) / (a * X + b + c * Z) - 1;
}

function tintStrength({ r, g, b, a }: Color): number {
  if (!Number.isFinite(a) || !Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return 0;
  return Math.min(1, Math.max(0, a));
}

// Blend tint contributions by strength so a zero-strength color cannot bleed into a neighboring volume.
class TonalColorParameter extends PostProcessEffectColorParameter {
  override _lerp(to: Color, factor: number): void {
    const from = this.value;
    const weight = tintStrength(to) * factor;
    const blended = from.a * (1 - factor) + weight;
    if (weight > 0) Color.lerp(from, to, weight / blended, from);
    from.a = blended;
  }
}

function hasTint(color: Color): boolean {
  return (color.r !== 1 || color.g !== 1 || color.b !== 1) && tintStrength(color) > 0;
}

/**
 * Applies white balance, contrast, saturation, and tonal tints after Bloom and Lens Flare composition and before Tonemapping.
 * @remarks An optional display LUT follows tonemapping. Both stages preserve alpha.
 */
export class ColorGradingEffect extends PostProcessEffect {
  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("ENABLE_EFFECT_COLOR_GRADING");
  /** @internal */
  static readonly _gradingParams = ShaderProperty.getByName("material_ColorGradingParams");
  /** @internal */
  static readonly _shadowDeltaProp = ShaderProperty.getByName("material_ShadowGainDelta");
  /** @internal */
  static readonly _midtoneGainProp = ShaderProperty.getByName("material_MidtoneGain");
  /** @internal */
  static readonly _highlightDeltaProp = ShaderProperty.getByName("material_HighlightGainDelta");
  /** @internal */
  static readonly _lookupMacro = ShaderMacro.getByName("ENABLE_COLOR_LOOKUP");
  /** @internal */
  static readonly _lookupProp = ShaderProperty.getByName("material_ColorLookup");
  /** @internal */
  static readonly _lookupBlendProp = ShaderProperty.getByName("material_ColorLookupBlend");
  /** @internal */
  static readonly _lookupWeightsProp = ShaderProperty.getByName("material_ColorLookupWeights");
  /** @internal */
  static readonly _contrastParams = ShaderProperty.getByName("material_ColorGradingContrast");
  /** @internal */
  static readonly _whiteBalanceMatrixProp = ShaderProperty.getByName("material_WhiteBalanceMatrix");

  /** @internal */
  static _computeTonalGain(color: Color, out: Vector3): Vector3 {
    const { r, g, b, a } = color;
    return out.set(1 + (r - 1) * a, 1 + (g - 1) * a, 1 + (b - 1) * a);
  }

  /** @internal */
  static _computeContrastParams(contrast: number, out: Vector4): void {
    // LogC3 EI 1000 logarithmic branch, pivoted at 18% scene-linear gray.
    const middleGray = 0.18;
    const offset = 0.047996 * middleGray;
    const scale = (middleGray + offset) ** (1 - contrast);
    const blackLevel = contrast < 1 ? scale * offset ** contrast - offset : 0;
    out.set(contrast, scale, offset, blackLevel);
  }

  /** @internal */
  static _computeWhiteBalanceMatrix(temperature: number, tint: number, out: Matrix): Matrix {
    out.identity();
    if (temperature === 0 && tint === 0) return out;

    const x = D65_X - temperature * (temperature < 0 ? DAYLIGHT_4000K_X_OFFSET : 0.066);
    const y = daylightY(x) + tint * 0.066;
    const X = x / y;
    const Z = (1 - x - y) / y;
    const deltaL = coneGainDelta(X, Z, 0.7328, 0.4296, -0.1624);
    const deltaM = coneGainDelta(X, Z, -0.7036, 1.6975, 0.0061);
    const deltaS = coneGainDelta(X, Z, 0.003, 0.0136, 0.9834);
    // Add only the change in cone gains to identity so neutral white balance is exact.
    const toLMS = LINEAR_TO_LMS.elements;
    const toRGB = LMS_TO_LINEAR.elements;
    const elements = out.elements;
    for (let col = 0; col < 3; col++) {
      const l = toLMS[col * 3] * deltaL;
      const m = toLMS[col * 3 + 1] * deltaM;
      const s = toLMS[col * 3 + 2] * deltaS;
      const offset = col * 4;
      elements[offset] += toRGB[0] * l + toRGB[3] * m + toRGB[6] * s;
      elements[offset + 1] += toRGB[1] * l + toRGB[4] * m + toRGB[7] * s;
      elements[offset + 2] += toRGB[2] * l + toRGB[5] * m + toRGB[8] * s;
    }
    return out;
  }

  /**
   * White-balance offset from cool (-1) to warm (1).
   * @defaultValue `0`
   */
  temperature = new PostProcessEffectFloatParameter(0, -1, 1);
  /**
   * White-balance offset from green (-1) to magenta (1).
   * @defaultValue `0`
   */
  tint = new PostProcessEffectFloatParameter(0, -1, 1);
  /**
   * Logarithmic contrast multiplier around 18% gray, from 0 to 2.
   * @defaultValue `1`
   */
  contrast = new PostProcessEffectFloatParameter(1, 0, 2);
  /**
   * Multiplier for color differences from Rec. 709 luminance gray, from 0 to 2.
   * @defaultValue `1`
   */
  saturation = new PostProcessEffectFloatParameter(1, 0, 2);
  /** Shadow tint below 18% gray. Linear RGB multiplies the scene color. Alpha controls strength. White is neutral. */
  readonly shadows: PostProcessEffectColorParameter = new TonalColorParameter(new Color());
  /** Midtone tint centered on 18% gray. Linear RGB multiplies the scene color. Alpha controls strength. White is neutral. */
  readonly midtones: PostProcessEffectColorParameter = new TonalColorParameter(new Color());
  /** Highlight tint above 18% gray. Linear RGB multiplies the scene color. Alpha controls strength. White is neutral. */
  readonly highlights: PostProcessEffectColorParameter = new TonalColorParameter(new Color());
  /**
   * Optional display LUT with N square blue slices arranged in a horizontal strip (N² × N).
   * @remarks Use a linear data texture (isSRGBColorSpace = false) to preserve the sRGB code values.
   * Red increases to the right and green increases down each slice.
   * @defaultValue `null`
   */
  readonly lutTexture = new PostProcessEffectTextureParameter(null);
  /**
   * Strength of the custom LUT, from 0 (unchanged) to 1 (full effect).
   * @defaultValue `1`
   */
  lutIntensity = new PostProcessEffectFloatParameter(1, 0, 1);

  /** @internal Contributions to the display lookup on the manager's blended effect only. */
  @ignoreClone
  _lookupWeights?: Map<Texture2D, number>;

  /** @inheritdoc */
  override isValid(): boolean {
    if (!this.enabled) return false;
    return (
      this._hasAdjustments() ||
      this._hasTonalRanges() ||
      (this._lookupWeights ? this._lookupWeights.size > 0 : !!this._getLookup())
    );
  }

  /** @internal */
  override _lerp(to: ColorGradingEffect, factor: number): void {
    if (factor <= 0) return;
    super._lerp(to, factor);
    if (!to.lutTexture.enabled && !to.lutIntensity.enabled) return;
    // Texture parameters normally switch at any positive weight. Blend the mapped colors instead.
    const lookup = this._getLookup();
    if (!lookup && !this._lookupWeights) return;
    const weights = (this._lookupWeights ??= new Map<Texture2D, number>());
    if (factor === 1) {
      weights.clear();
    } else {
      for (const [texture, weight] of weights) weights.set(texture, weight * (1 - factor));
    }
    if (lookup) {
      const intensity = to.lutIntensity.enabled ? to.lutIntensity.value : this.lutIntensity.value;
      if (intensity > 0) weights.set(lookup, (weights.get(lookup) ?? 0) + factor * intensity);
    }
  }

  /** @internal */
  _hasAdjustments(): boolean {
    if (!this.enabled) return false;
    const temperature = this.temperature.value;
    const tint = this.tint.value;
    const contrast = this.contrast.value;
    const saturation = this.saturation.value;
    return (
      Number.isFinite(temperature) &&
      Number.isFinite(tint) &&
      Number.isFinite(contrast) &&
      Number.isFinite(saturation) &&
      (temperature !== 0 || tint !== 0 || contrast !== 1 || saturation !== 1)
    );
  }

  /** @internal */
  _hasTonalRanges(): boolean {
    return (
      this.enabled && (hasTint(this.shadows.value) || hasTint(this.midtones.value) || hasTint(this.highlights.value))
    );
  }

  private _getLookup(): Texture2D | null {
    const texture = this.lutTexture.value;
    if (!texture || texture.destroyed || !(this.lutIntensity.value > 0)) return null;
    const { width, height, isSRGBColorSpace } = texture;
    if (texture instanceof Texture2D && !isSRGBColorSpace && height > 1 && width === height * height) return texture;

    if (Logger.isEnabled && !warnedLookupTextures.has(texture)) {
      warnedLookupTextures.add(texture);
      Logger.warn(
        `ColorGradingEffect ignored LUT "${texture.name || texture.instanceId}" (${width} × ${height}, isSRGBColorSpace = ${isSRGBColorSpace}). ` +
          "Use an N² × N Texture2D (N > 1) with isSRGBColorSpace set to false."
      );
    }
    return null;
  }
}
