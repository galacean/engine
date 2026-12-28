import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationNumericArrayCurve } from "./AnimationNumericArrayCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<number[]>>()
export class AnimationArrayCurve extends AnimationNumericArrayCurve<number[]> {
  protected static override readonly _createArray = (length: number): number[] => new Array<number>(length).fill(0);
}
