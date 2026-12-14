import { Matrix, Matrix3x3, Vector4 } from "@galacean/engine-math";
import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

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

function daylightY(x: number): number {
  return 2.87 * x - 3 * x * x - 0.27509507;
}

// Compare both white points in the same cone response at unit luminance (Y = 1).
function coneGainDelta(X: number, Z: number, a: number, b: number, c: number): number {
  return (a * D65_UNIT_X + b + c * D65_UNIT_Z) / (a * X + b + c * Z) - 1;
}

/**
 * Applies white balance, contrast, and saturation after Bloom and Lens Flare composition and before Tonemapping.
 * @remarks Grading operates on the resolved scene RGB and preserves alpha.
 */
export class ColorGradingEffect extends PostProcessEffect {
  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("ENABLE_EFFECT_COLOR_GRADING");
  /** @internal */
  static readonly _contrastParams = ShaderProperty.getByName("material_ColorGradingContrast");
  /** @internal */
  static readonly _saturationProp = ShaderProperty.getByName("material_ColorGradingSaturation");
  /** @internal */
  static readonly _whiteBalanceMatrixProp = ShaderProperty.getByName("material_WhiteBalanceMatrix");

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

  /** @inheritdoc */
  override isValid(): boolean {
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
}
