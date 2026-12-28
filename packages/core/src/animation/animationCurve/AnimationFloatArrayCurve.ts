import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationNumericArrayCurve } from "./AnimationNumericArrayCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Float32Array>>()
export class AnimationFloatArrayCurve extends AnimationNumericArrayCurve<Float32Array> {
  protected static override readonly _createArray = (length: number): Float32Array => new Float32Array(length);
}
