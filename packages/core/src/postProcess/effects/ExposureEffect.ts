import { ShaderMacro, ShaderProperty } from "../../shader";
import { PostProcessEffect } from "../PostProcessEffect";
import { PostProcessEffectEnumParameter, PostProcessEffectFloatParameter } from "../PostProcessEffectParameter";

/**
 * Exposure calculation mode.
 */
export enum ExposureMode {
  /** Apply a constant multiplier of `2^compensation`. */
  Fixed,
  /** Adapt exposure to the metered scene EV within `[minEV, maxEV]`. */
  Automatic
}

/**
 * Controls scene exposure before Bloom and Tonemapping.
 */
export class ExposureEffect extends PostProcessEffect {
  /** @internal */
  static readonly _paramsProp = ShaderProperty.getByName("material_ExposureParams");
  /** @internal */
  static readonly _compensationProp = ShaderProperty.getByName("material_ExposureCompensation");
  /** @internal */
  static readonly _stepProp = ShaderProperty.getByName("material_ExposureStep");
  /** @internal */
  static readonly _historyTextureProp = ShaderProperty.getByName("material_ExposureHistoryTexture");

  /** @internal */
  static readonly _enableMacro = ShaderMacro.getByName("ENABLE_EFFECT_EXPOSURE");
  /** @internal */
  static readonly _autoMacro = ShaderMacro.getByName("EXPOSURE_AUTO");
  /** @internal */
  static readonly _exposureProp = ShaderProperty.getByName("material_Exposure");
  /** @internal */
  static readonly _exposureTextureProp = ShaderProperty.getByName("material_ExposureTexture");

  /** Exposure calculation mode. */
  mode = new PostProcessEffectEnumParameter(ExposureMode, ExposureMode.Fixed);
  /** Exposure compensation in EV stops (`+1` doubles brightness, `-1` halves it). */
  compensation = new PostProcessEffectFloatParameter(0, -16, 16);
  /** Minimum metered scene EV in automatic mode. */
  minEV = new PostProcessEffectFloatParameter(-4, -16, 16);
  /** Maximum metered scene EV in automatic mode. */
  maxEV = new PostProcessEffectFloatParameter(8, -16, 16);
  /** Adaptation rate when scene luminance increases. */
  speedUp = new PostProcessEffectFloatParameter(3, 0.1, 20);
  /** Adaptation rate when scene luminance decreases. */
  speedDown = new PostProcessEffectFloatParameter(1, 0.1, 20);

  /** @inheritdoc */
  override isValid(): boolean {
    return this.enabled && (this.mode.value === ExposureMode.Automatic || this.compensation.value !== 0);
  }
}
