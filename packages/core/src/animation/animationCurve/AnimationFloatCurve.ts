import { TypedArray } from "../../base/Constant";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationCurve } from "./AnimationCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<number>>()
export class AnimationFloatCurve extends AnimationCurve<number> {
  /** @internal */
  static override readonly _keyValueSize = 1;
  /** @internal */
  static readonly _isCopyMode = false;
  /** @internal */
  static readonly _supportInterpolationMode = true;

  protected declare _values: TypedArray;

  /**
   * @internal
   */
  static _lerpValue(srcValue: number, destValue: number, crossWeight: number): number {
    return srcValue + (destValue - srcValue) * crossWeight;
  }

  /**
   * @internal
   */
  static _additiveValue(value: number, weight: number, source: number): number {
    return source + value * weight;
  }

  /**
   * @internal
   */
  static _subtractValue(src: number, base: number): number {
    return src - base;
  }

  /**
   * @internal
   */
  static _getZeroValue(): number {
    return 0;
  }

  protected override _evaluateLinear(start: number, end: number, t: number): number {
    const values = this._values;
    const p0 = values[start];
    return p0 + (values[end] - p0) * t;
  }

  protected override _evaluateHermite(
    start: number,
    end: number,
    a: number,
    bd: number,
    cd: number,
    d: number
  ): number {
    const values = this._values;
    return AnimationCurve._evaluateHermiteScalar(
      values[start],
      values[start + 1],
      values[end - 1],
      values[end],
      a,
      bd,
      cd,
      d
    );
  }

  protected override _subtractFirstKey(out: number, offset: number): number {
    return out - this._values[offset];
  }
}
