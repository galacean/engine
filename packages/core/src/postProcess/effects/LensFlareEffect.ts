import { Color, Vector3 } from "@galacean/engine-math";
import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import {
  PostProcessEffectBoolParameter,
  PostProcessEffectColorParameter,
  PostProcessEffectFloatParameter,
  PostProcessEffectVector3Parameter
} from "../PostProcessEffectParameter";

/** Camera lens flare from the scene sun and from bright pixels in the camera color. */
export class LensFlareEffect extends PostProcessEffect {
  /** @internal */
  static readonly _sunMacro = ShaderMacro.getByName("ENABLE_EFFECT_SUN_LENS_FLARE");
  /** @internal */
  static readonly _sunTexture = ShaderProperty.getByName("material_SunLensFlareTexture");
  /** @internal */
  static readonly _screenSpaceMacro = ShaderMacro.getByName("ENABLE_EFFECT_SCREEN_SPACE_LENS_FLARE");
  /** @internal */
  static readonly _screenSpaceTexture = ShaderProperty.getByName("material_ScreenSpaceLensFlareTexture");
  /** @internal */
  static readonly _screenSpaceComposite = ShaderProperty.getByName("material_ScreenSpaceLensFlareComposite");

  /** Overall intensity of the procedural flare from the scene sun. */
  sunIntensity = new PostProcessEffectFloatParameter(0, 0, 4);
  /** Multiplier for the sun core glow and starburst frills. */
  sunGlareIntensity = new PostProcessEffectFloatParameter(0.75, 0, 4);
  /** Multiplier for the circular, pinpoint, and hexagonal optical-axis ghosts from the sun. */
  sunGhostIntensity = new PostProcessEffectFloatParameter(1.2, 0, 4);
  /** Scale of ghost spread along the sun-to-center optical axis. */
  sunGhostSpread = new PostProcessEffectFloatParameter(1, 0.25, 2.5);
  /** Saturation of spectral rainbow dispersion on sun ghosts, from sun tint to full chromatic color. */
  sunGhostChromaticity = new PostProcessEffectFloatParameter(0.8, 0, 1);
  /** Linear RGB tint applied to the sun glare and ghosts. */
  sunTint = new PostProcessEffectColorParameter(new Color(1, 0.94, 0.84, 1));
  /** Use camera depth around the solar disk to occlude the sun flare behind scene geometry. */
  sunDepthOcclusion = new PostProcessEffectBoolParameter(true);
  /** Sun occlusion time constant in seconds. Zero disables temporal smoothing. */
  sunTemporalSmoothing = new PostProcessEffectFloatParameter(0.08, 0, 0.5);
  /**
   * Optional light propagation direction matching `DirectLight.direction`.
   * When left at zero, the effect uses the explicit or automatically selected scene sun.
   */
  sunDirectionOverride = new PostProcessEffectVector3Parameter(new Vector3(), false);

  /** Overall intensity of the ghosts and streaks generated from bright pixels in the camera color. */
  screenSpaceIntensity = new PostProcessEffectFloatParameter(0, 0, 4);
  /** Linear brightness threshold for screen-space highlights. Use a value below one for LDR cameras. */
  screenSpaceThreshold = new PostProcessEffectFloatParameter(1, 0);
  /** Contribution of the screen-space ghosts. */
  screenSpaceGhostIntensity = new PostProcessEffectFloatParameter(1, 0, 1);
  /** Contribution of the horizontal streaks from screen-space highlights. */
  screenSpaceStreakIntensity = new PostProcessEffectFloatParameter(0.5, 0, 1);

  /** @inheritdoc */
  override isValid(): boolean {
    return this._hasSunFlare() || this._hasScreenSpaceFlare();
  }

  /** @internal */
  _hasSunFlare(): boolean {
    return (
      this.enabled && this.sunIntensity.value > 0 && this.sunGlareIntensity.value + this.sunGhostIntensity.value > 0
    );
  }

  /** @internal */
  _hasScreenSpaceFlare(): boolean {
    return (
      this.enabled &&
      this.screenSpaceIntensity.value > 0 &&
      this.screenSpaceGhostIntensity.value + this.screenSpaceStreakIntensity.value > 0
    );
  }
}
