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
  static _lerpValue(source: number, target: number, weight: number): number {
    return source + (target - source) * weight;
  }

  /**
   * @internal
   */
  static _additiveValue(value: number, weight: number, base: number): number {
    return base + value * weight;
  }

  /**
   * @internal
   */
  static _subtractValue(source: number, base: number): number {
    return source - base;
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
