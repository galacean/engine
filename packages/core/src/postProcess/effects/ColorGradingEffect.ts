import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

/**
 * Grades the image after bloom and before tonemapping using post-exposure, white balance, contrast, and saturation.
 * @remarks Transparent pixels are graded over the camera's solid clear color, or over black when
 * there is no solid color clear. Grading preserves the input alpha.
 */
export class ColorGradingEffect extends PostProcessEffect {
  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("ENABLE_EFFECT_COLOR_GRADING");
  /** @internal */
  static readonly _colorGradingParams = ShaderProperty.getByName("material_ColorGradingParams");
  /** @internal */
  static readonly _whiteBalanceMatrixProp = ShaderProperty.getByName("material_WhiteBalanceMatrix");
  /** @internal */
  static readonly _gradingBackdropProp = ShaderProperty.getByName("material_GradingBackdrop");

  /** Exposure compensation in EV stops from -10 to 10. Defaults to 0. */
  postExposure = new PostProcessEffectFloatParameter(0, -10, 10);
  /** White-balance offset from cool (-1) to warm (1). Defaults to 0. */
  temperature = new PostProcessEffectFloatParameter(0, -1, 1);
  /** White-balance offset from green (-1) to magenta (1). Defaults to 0. */
  tint = new PostProcessEffectFloatParameter(0, -1, 1);
  /** Logarithmic contrast multiplier around 18% gray, from 0 to 2. Defaults to 1. */
  contrast = new PostProcessEffectFloatParameter(1, 0, 2);
  /** Multiplier for color differences from Rec. 709 luminance gray, from 0 to 2. Defaults to 1. */
  saturation = new PostProcessEffectFloatParameter(1, 0, 2);

  /** @inheritdoc */
  override isValid(): boolean {
    return (
      this.enabled &&
      (this.postExposure.value !== 0 ||
        this.temperature.value !== 0 ||
        this.tint.value !== 0 ||
        this.contrast.value !== 1 ||
        this.saturation.value !== 1)
    );
  }
}
