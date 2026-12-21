import { Color, Vector4 } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationMathCurve } from "./AnimationMathCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Color>>()
export class AnimationColorCurve extends AnimationMathCurve<Color> {
  /** @internal */
  static override readonly _keyValueSize = 4;

  protected static override readonly _valueType = Color;
  protected static override readonly _tangentType = Vector4;
  protected static override readonly _tempValue = new Color();
}
