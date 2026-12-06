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

/** Screen-space lens flare generated from bright pixels in the composited camera color. */
export class LensFlareEffect extends PostProcessEffect {
  // LensFlare shader properties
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

  // Twice HDR_SAFE_MAX (64512) puts the soft knee above all supported highlights.
  private static readonly _maxThreshold = 2 * 64512;

  /** Overall intensity of the screen-space flare. */
  intensity = new PostProcessEffectFloatParameter(0, 0, 4);
  /** Resolution of the lens flare render targets. */
  resolution = new PostProcessEffectEnumParameter(LensFlareResolution, LensFlareResolution.Quarter);
  /** Linear brightness threshold with a soft knee. Use a value below one for LDR cameras. */
  threshold = new PostProcessEffectFloatParameter(2, 0, LensFlareEffect._maxThreshold);
  /** Maximum displacement of each outer color channel as a fraction of the viewport height. */
  chromaticAberration = new PostProcessEffectFloatParameter(0.006, 0, 0.05);
  /** Blend weight of the mirrored ghosts. */
  ghostWeight = new PostProcessEffectFloatParameter(0.6, 0, 1);
  /** Blend weight of the annular halo. */
  haloWeight = new PostProcessEffectFloatParameter(0.3, 0, 1);
  /** Blend weight of the horizontal streaks. */
  streakWeight = new PostProcessEffectFloatParameter(0, 0, 1);
  /**
   * Horizontal streak radius as a fraction of the viewport height.
   * @remarks The effective radius is capped at the viewport width.
   */
  streakLength = new PostProcessEffectFloatParameter(0.05, 0, 0.25);

  /**
   * @inheritdoc
   */
  override isValid(): boolean {
    return (
      this.enabled &&
      this.intensity.value > 0 &&
      this.threshold.value < LensFlareEffect._maxThreshold &&
      this.ghostWeight.value + this.haloWeight.value + this._getEffectiveStreakWeight() > 0
    );
  }

  /**
   * @internal
   */
  _getEffectiveStreakWeight(): number {
    return this.streakLength.value > 0 ? this.streakWeight.value : 0;
  }
}
