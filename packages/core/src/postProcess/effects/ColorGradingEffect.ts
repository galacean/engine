import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

/**
 * Grades the image after bloom and before tonemapping using post-exposure, white balance, contrast, and saturation.
 */
export class ColorGradingEffect extends PostProcessEffect {
  /** Exposure compensation in EV stops. */
  postExposure = new PostProcessEffectFloatParameter(0, -10, 10);
  /** White-balance temperature in the artist-facing range [-100, 100]. */
  temperature = new PostProcessEffectFloatParameter(0, -100, 100);
  /** White-balance green/magenta tint in the artist-facing range [-100, 100]. */
  tint = new PostProcessEffectFloatParameter(0, -100, 100);
  /**
   * Logarithmic contrast around 18% gray in the range [-100, 100].
   * @remarks Transparent pixels are graded over the camera's solid clear color, or over black when
   * there is no solid color clear. Grading preserves the input alpha.
   */
  contrast = new PostProcessEffectFloatParameter(0, -100, 100);
  /** Scales color differences from Rec. 709 luminance gray in the range [-100, 100]. */
  saturation = new PostProcessEffectFloatParameter(0, -100, 100);

  /** @inheritdoc */
  override isValid(): boolean {
    return (
      this.enabled &&
      (this.postExposure.value !== 0 ||
        this.temperature.value !== 0 ||
        this.tint.value !== 0 ||
        this.contrast.value !== 0 ||
        this.saturation.value !== 0)
    );
  }
}
