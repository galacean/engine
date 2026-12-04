import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationCurve } from "./AnimationCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<boolean>>()
export class AnimationBoolCurve extends AnimationCurve<boolean> {
  /** @internal */
  static readonly _isCopyMode = false;
  /** @internal */
  static readonly _supportInterpolationMode = false;

  /**
   * @internal
   */
  static _lerpValue(srcValue: boolean, _destValue: boolean): boolean {
    return srcValue;
  }

  /**
   * @internal
   */
  static _additiveValue(value: boolean, _weight: number, _source: boolean): boolean {
    return value;
  }
}
