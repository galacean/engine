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
   * Contrast in ARRI LogC space around middle gray in the artist-facing range [-100, 100].
   * @remarks On transparent output, surface colors follow their coverage and additive light preserves destination alpha.
   * Mixed surface and additive draws can require an extra color target when contrast is active.
   * Images loaded from a previous camera or produced by an earlier post pass are graded as a composite over black.
   */
  contrast = new PostProcessEffectFloatParameter(0, -100, 100);
  /** Luminance-preserving saturation in the artist-facing range [-100, 100]. */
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
