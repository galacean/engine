import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectEnumParameter, PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

/** Resolution of the lens flare relative to the source texture. */
export enum LensFlareResolution {
  /** Use half the source texture resolution on each axis. */
  Half,
  /** Use a quarter of the source texture resolution on each axis. */
  Quarter
}

/**
 * Screen-space lens flare generated from bright pixels in the composited camera color.
 * @remarks The flare is added before tone mapping. It also illuminates `BloomEffect.dirtTexture` when Bloom and lens dirt are enabled.
 */
export class LensFlareEffect extends PostProcessEffect {
  /** @internal */
  static readonly _ghostMacro = ShaderMacro.getByName("LENS_FLARE_GHOST");
  /** @internal */
  static readonly _haloMacro = ShaderMacro.getByName("LENS_FLARE_HALO");
  /** @internal */
  static readonly _streakMacro = ShaderMacro.getByName("LENS_FLARE_STREAK");
  /** @internal */
  static readonly _thresholdProp = ShaderProperty.getByName("material_LensFlareThreshold");
  /** @internal */
  static readonly _weightsProp = ShaderProperty.getByName("material_LensFlareWeights");
  /** @internal */
  static readonly _shapeProp = ShaderProperty.getByName("material_LensFlareShape");
  /** @internal */
  static readonly _ghostStepProp = ShaderProperty.getByName("material_LensFlareGhostStep");
  /** @internal */
  static readonly _ghostTextureProp = ShaderProperty.getByName("material_LensFlareGhostTexture");
  /** @internal */
  static readonly _streakStepProp = ShaderProperty.getByName("material_LensFlareStreakStep");
  /** @internal */
  static readonly _streakTextureProp = ShaderProperty.getByName("material_LensFlareStreakTexture");

  // Uber shader properties
  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("ENABLE_EFFECT_LENS_FLARE");
  /** @internal */
  static readonly _textureProp = ShaderProperty.getByName("material_LensFlareTexture");
  /** @internal */
  static readonly _intensityProp = ShaderProperty.getByName("material_LensFlareIntensity");

  // The lower bound of the 0.25 soft knee reaches HDR_SAFE_MAX (64512) at this threshold.
  private static readonly _maxEffectiveThreshold = 64512 / 0.75;

  /**
   * Overall intensity of the lens flare.
   * @remarks Use a finite, nonnegative intensity. Set to `0` to disable the effect.
   * @defaultValue `0`
   */
  intensity = new PostProcessEffectFloatParameter(0, 0);

  /**
   * Base resolution of the lens flare relative to the source texture.
   * @defaultValue `LensFlareResolution.Quarter`
   */
  resolution = new PostProcessEffectEnumParameter(LensFlareResolution, LensFlareResolution.Quarter);

  /**
   * Linear brightness threshold for extracting flare highlights with a soft knee.
   * @remarks Brightness is the largest RGB channel. The threshold is clamped to a minimum of `0`.
   * Use a value below `1` for LDR cameras or set it to `Infinity` to disable the effect.
   * @defaultValue `2`
   */
  threshold = new PostProcessEffectFloatParameter(2, 0);

  /**
   * Radial chromatic dispersion of the ghosts and halo.
   * @remarks Clamped to `[0, 1]` and scaled by the shorter viewport dimension. Set to `0` to disable dispersion.
   * @defaultValue `0.12`
   */
  chromaticAberration = new PostProcessEffectFloatParameter(0.12, 0, 1);

  /**
   * Intensity of the mirrored ghosts, scaled by `intensity`.
   * @remarks Use a finite, nonnegative intensity. Set to `0` to disable ghosts.
   * @defaultValue `0.6`
   */
  ghostIntensity = new PostProcessEffectFloatParameter(0.6, 0);

  /**
   * Intensity of the annular halo, scaled by `intensity`.
   * @remarks Use a finite, nonnegative intensity. Set to `0` to disable the halo.
   * @defaultValue `0.3`
   */
  haloIntensity = new PostProcessEffectFloatParameter(0.3, 0);

  /**
   * Intensity of the horizontal streaks, scaled by `intensity`.
   * @remarks Use a finite, nonnegative intensity. Streaks are disabled when this value or `streakLength` is `0`.
   * @defaultValue `0`
   */
  streakIntensity = new PostProcessEffectFloatParameter(0, 0);

  /**
   * Horizontal extent of the streaks.
   * @remarks Clamped to `[0, 1]` and scaled by the shorter viewport dimension. Set to `0` to disable streaks.
   * @defaultValue `0.5`
   */
  streakLength = new PostProcessEffectFloatParameter(0.5, 0, 1);

  /**
   * @inheritdoc
   */
  override isValid(): boolean {
    const intensity = this.intensity.value;
    const peak = Math.max(this.ghostIntensity.value, this.haloIntensity.value, this._getEffectiveStreakIntensity());
    return (
      this.enabled &&
      Number.isFinite(intensity) &&
      intensity > 0 &&
      this.threshold.value < LensFlareEffect._maxEffectiveThreshold &&
      Number.isFinite(peak) &&
      peak > 0
    );
  }

  /**
   * @internal
   */
  _getEffectiveStreakIntensity(): number {
    return this.streakLength.value > 0 ? this.streakIntensity.value : 0;
  }
}
