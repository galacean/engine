import { Rect } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationMathCurve } from "./AnimationMathCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Rect>>()
export class AnimationRectCurve extends AnimationMathCurve<Rect> {
  /** @internal */
  static override readonly _keyValueSize = 4;
  /** @internal */
  static override readonly _supportInterpolationMode = false;

  protected static override readonly _valueType = Rect;
}
