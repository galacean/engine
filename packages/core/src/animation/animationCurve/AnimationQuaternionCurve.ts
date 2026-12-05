import { MathUtil, Quaternion, Vector4 } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { AnimationMathCurve } from "./AnimationMathCurve";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
@StaticInterfaceImplement<IAnimationCurveCalculator<Quaternion>>()
export class AnimationQuaternionCurve extends AnimationMathCurve<Quaternion> {
  /** @internal */
  static override readonly _keyValueSize = 4;

  protected static override readonly _valueType = Quaternion;
  protected static override readonly _tangentType = Vector4;
  protected static override readonly _tempValue = new Quaternion();

  private static readonly _tempQuat = new Quaternion();

  /**
   * @internal
   */
  static override _lerpValue<T>(
    source: T & Quaternion,
    target: T & Quaternion,
    weight: number,
    out: T & Quaternion
  ): T & Quaternion {
    Quaternion.slerp(source, target, weight, out);
    return out;
  }

  /**
   * @internal
   */
  static override _additiveValue<T>(value: T & Quaternion, weight: number, out: T & Quaternion): T & Quaternion {
    if (weight === 0) return out;
    const scaled = AnimationQuaternionCurve._tempValue;
    scaled.set(value.x * weight, value.y * weight, value.z * weight, value.w);
    const length = scaled.length();
    if (length > MathUtil.zeroTolerance) {
      Quaternion.scale(scaled, 1 / length, scaled);
      Quaternion.multiply(out, scaled, out);
    }
    return out;
  }

  /**
   * @internal
   */
  static override _subtractValue<T>(source: T & Quaternion, base: T & Quaternion, out: T & Quaternion): T & Quaternion {
    const conjugate = AnimationQuaternionCurve._tempQuat;
    Quaternion.conjugate(base, conjugate);
    Quaternion.multiply(conjugate, source, out);
    return out;
  }

  /**
   * @internal
   */
  static override _getZeroValue<T>(out: T & Quaternion): T & Quaternion {
    out.set(0, 0, 0, 1);
    return out;
  }

  protected override _evaluateLinear(start: number, end: number, t: number, out: Quaternion): Quaternion {
    const q0 = this._evaluateKey(start, AnimationQuaternionCurve._tempValue);
    const q1 = this._evaluateKey(end, AnimationQuaternionCurve._tempQuat);
    Quaternion.slerp(q0, q1, t, out);
    return out;
  }

  protected override _evaluateHermite(
    start: number,
    end: number,
    a: number,
    bd: number,
    cd: number,
    d: number,
    out: Quaternion
  ): Quaternion {
    const value = super._evaluateHermite(start, end, a, bd, cd, d, AnimationQuaternionCurve._tempValue);
    const length = value.length();
    if (length > MathUtil.zeroTolerance) {
      Quaternion.scale(value, 1 / length, out);
      return out;
    }
    return this._evaluateKey(start, out);
  }
}
