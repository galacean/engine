import { Color, Vector4 } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationComponentCurve } from "./AnimationComponentCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Color>>()
export class AnimationColorCurve extends AnimationComponentCurve<Color> {
  /** @internal */
  static override readonly _keyValueSize = 4;

  protected static override readonly _componentType = Color;
  protected static override readonly _tangentType = Vector4;
}
