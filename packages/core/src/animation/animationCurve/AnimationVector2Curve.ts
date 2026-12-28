import { Vector2 } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationMathCurve } from "./AnimationMathCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Vector2>>()
export class AnimationVector2Curve extends AnimationMathCurve<Vector2> {
  /** @internal */
  static override readonly _keyValueSize = 2;

  protected static override readonly _valueType = Vector2;
  protected static override readonly _tempValue = new Vector2();
}
