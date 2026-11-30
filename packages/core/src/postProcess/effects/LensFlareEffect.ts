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
  screenSpaceIntensity = new PostProcessEffectFloatParameter(0, 0, 4);
  /** Linear brightness threshold with a soft knee. Use a value below one for LDR cameras. */
  screenSpaceThreshold = new PostProcessEffectFloatParameter(1, 0);
  /** Contribution of the mirrored ghosts. */
  screenSpaceGhostIntensity = new PostProcessEffectFloatParameter(1, 0, 1);
  /** Separation of the mirrored ghosts along the optical axis. */
  screenSpaceGhostSpacing = new PostProcessEffectFloatParameter(1, 0.25, 2);
  /** Maximum displacement of each outer color channel as a fraction of the viewport height. */
  screenSpaceChromaticAberration = new PostProcessEffectFloatParameter(0.004, 0, 0.05);
  /** Contribution of the annular halo. */
  screenSpaceHaloIntensity = new PostProcessEffectFloatParameter(0.3, 0, 1);
  /** Halo radius as a fraction of the viewport height. */
  screenSpaceHaloRadius = new PostProcessEffectFloatParameter(0.34, 0, 0.5);
  /** Width of the halo from its centerline to either edge, as a fraction of the viewport height. */
  screenSpaceHaloThickness = new PostProcessEffectFloatParameter(0.085, 0, 0.25);
  /** Strength of the radial starburst modulation on ghosts and halo. */
  screenSpaceStarburstIntensity = new PostProcessEffectFloatParameter(0.2, 0, 1);
  /** Contribution of the horizontal streaks from screen-space highlights. */
  screenSpaceStreakIntensity = new PostProcessEffectFloatParameter(0.5, 0, 1);
  /** Horizontal streak radius as a fraction of the viewport height. */
  screenSpaceStreakLength = new PostProcessEffectFloatParameter(0.05, 0, 0.25);

  /** @inheritdoc */
  override isValid(): boolean {
    return (
      this.enabled &&
      this.screenSpaceIntensity.value > 0 &&
      this.screenSpaceThreshold.value >= 0 &&
      this.screenSpaceGhostIntensity.value + this._haloWeight + this._streakWeight > 0
    );
  }

  /** @internal */
  get _haloWeight(): number {
    return this.screenSpaceHaloRadius.value > 0 && this.screenSpaceHaloThickness.value > 0
      ? this.screenSpaceHaloIntensity.value
      : 0;
  }

  /** @internal */
  get _streakWeight(): number {
    return this.screenSpaceStreakLength.value > 0 ? this.screenSpaceStreakIntensity.value : 0;
  }
}
