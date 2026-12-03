import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

/**
 * Applies white balance, contrast, and saturation after bloom and before tonemapping.
 * @remarks Grading preserves alpha and weights partially covered surface colors by their coverage.
 * A fully transparent clear contributes no color.
 */
export class ColorGradingEffect extends PostProcessEffect {
  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("ENABLE_EFFECT_COLOR_GRADING");
  /** @internal */
  static readonly _colorGradingParams = ShaderProperty.getByName("material_ColorGradingParams");
  /** @internal */
  static readonly _whiteBalanceMatrixProp = ShaderProperty.getByName("material_WhiteBalanceMatrix");
  /** @internal */
  static readonly _gradingClearProp = ShaderProperty.getByName("material_GradingClear");
  /** @internal */
  static readonly _gradingClearAlphaRangeProp = ShaderProperty.getByName("material_GradingClearAlphaRange");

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
    return (
      this.enabled &&
      (this.temperature.value !== 0 ||
        this.tint.value !== 0 ||
        this.contrast.value !== 1 ||
        this.saturation.value !== 1)
    );
  }
}
