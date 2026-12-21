import { Vector4 } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationMathCurve } from "./AnimationMathCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Vector4>>()
export class AnimationVector4Curve extends AnimationMathCurve<Vector4> {
  /** @internal */
  static override readonly _keyValueSize = 4;

  protected static override readonly _valueType = Vector4;
}
