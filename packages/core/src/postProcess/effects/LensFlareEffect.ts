import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

/** Screen-space lens flare generated from bright pixels in the composited camera color. */
export class LensFlareEffect extends PostProcessEffect {
  /** @internal */
  static readonly _screenSpaceMacro = ShaderMacro.getByName("ENABLE_EFFECT_SCREEN_SPACE_LENS_FLARE");
  /** @internal */
  static readonly _screenSpaceTexture = ShaderProperty.getByName("material_ScreenSpaceLensFlareTexture");
  /** @internal */
  static readonly _screenSpaceComposite = ShaderProperty.getByName("material_ScreenSpaceLensFlareComposite");

  /** Overall intensity of the screen-space flare. */
  intensity = new PostProcessEffectFloatParameter(0, 0, 4);
  /** Linear brightness threshold with a soft knee. Use a value below one for LDR cameras. */
  threshold = new PostProcessEffectFloatParameter(1, 0);
  /** Contribution of the mirrored ghosts. */
  ghostIntensity = new PostProcessEffectFloatParameter(1, 0, 1);
  /** Separation of the mirrored ghosts along the optical axis. */
  ghostSpacing = new PostProcessEffectFloatParameter(1, 0.25, 2);
  /** Maximum displacement of each outer color channel as a fraction of the viewport height. */
  chromaticAberration = new PostProcessEffectFloatParameter(0.004, 0, 0.05);
  /** Contribution of the annular halo. */
  haloIntensity = new PostProcessEffectFloatParameter(0.3, 0, 1);
  /** Halo radius as a fraction of the viewport height. */
  haloRadius = new PostProcessEffectFloatParameter(0.34, 0, 0.5);
  /** Width of the halo from its centerline to either edge, as a fraction of the viewport height. */
  haloThickness = new PostProcessEffectFloatParameter(0.085, 0, 0.25);
  /** Strength of the radial starburst modulation on ghosts and halo. */
  starburstIntensity = new PostProcessEffectFloatParameter(0.2, 0, 1);
  /** Contribution of the horizontal streaks from screen-space highlights. */
  streakIntensity = new PostProcessEffectFloatParameter(0.5, 0, 1);
  /** Horizontal streak radius as a fraction of the viewport height. */
  streakLength = new PostProcessEffectFloatParameter(0.05, 0, 0.25);

  /** @inheritdoc */
  override isValid(): boolean {
    return (
      this.enabled &&
      this.intensity.value > 0 &&
      this.threshold.value >= 0 &&
      this.ghostIntensity.value + this._haloWeight + this._streakWeight > 0
    );
  }

  /** @internal */
  get _haloWeight(): number {
    return this.haloRadius.value > 0 && this.haloThickness.value > 0 ? this.haloIntensity.value : 0;
  }

  /** @internal */
  get _streakWeight(): number {
    return this.streakLength.value > 0 ? this.streakIntensity.value : 0;
  }
}
