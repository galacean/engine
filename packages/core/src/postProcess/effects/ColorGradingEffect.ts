import { Matrix, Vector4 } from "@galacean/engine-math";
import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

// Row-major transforms between linear RGB and LMS cone responses.
const LINEAR_TO_LMS = [0.390405, 0.549941, 0.00892632, 0.0708416, 0.963172, 0.00135775, 0.0231082, 0.128021, 0.936245];
const LMS_TO_LINEAR = [2.85847, -1.62879, -0.024891, -0.210182, 1.1582, 0.000324281, -0.041812, -0.118169, 1.06867];
const D65_X = 0.31271;
const DAYLIGHT_4000K_X_OFFSET = 0.382343625 - D65_X;
// Cone responses to linear RGB white (1, 1, 1).
const D65_LMS = [
  LINEAR_TO_LMS[0] + LINEAR_TO_LMS[1] + LINEAR_TO_LMS[2],
  LINEAR_TO_LMS[3] + LINEAR_TO_LMS[4] + LINEAR_TO_LMS[5],
  LINEAR_TO_LMS[6] + LINEAR_TO_LMS[7] + LINEAR_TO_LMS[8]
];

/**
 * Applies white balance, contrast, and saturation after bloom and before tonemapping.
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
    const y = 2.87 * x - 3 * x * x - 0.27509507 + tint * 0.066;
    // Convert the selected white point to XYZ with unit luminance, then adapt its LMS responses to D65.
    const X = x / y;
    const Z = (1 - x - y) / y;
    const gainL = D65_LMS[0] / (0.7328 * X + 0.4296 - 0.1624 * Z);
    const gainM = D65_LMS[1] / (-0.7036 * X + 1.6975 + 0.0061 * Z);
    const gainS = D65_LMS[2] / (0.003 * X + 0.0136 + 0.9834 * Z);
    const elements = out.elements;
    for (let col = 0; col < 3; col++) {
      const l = LINEAR_TO_LMS[col] * gainL;
      const m = LINEAR_TO_LMS[3 + col] * gainM;
      const s = LINEAR_TO_LMS[6 + col] * gainS;
      const offset = col * 4;
      elements[offset] = LMS_TO_LINEAR[0] * l + LMS_TO_LINEAR[1] * m + LMS_TO_LINEAR[2] * s;
      elements[offset + 1] = LMS_TO_LINEAR[3] * l + LMS_TO_LINEAR[4] * m + LMS_TO_LINEAR[5] * s;
      elements[offset + 2] = LMS_TO_LINEAR[6] * l + LMS_TO_LINEAR[7] * m + LMS_TO_LINEAR[8] * s;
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
