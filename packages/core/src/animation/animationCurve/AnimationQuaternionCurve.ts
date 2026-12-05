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

  private static _tempConjugateQuat = new Quaternion();
  private static _tempQuat0 = new Quaternion();
  private static _tempQuat1 = new Quaternion();

  /**
   * @internal
   */
  static override _lerpValue<T>(
    src: T & Quaternion,
    dest: T & Quaternion,
    weight: number,
    out: T & Quaternion
  ): T & Quaternion {
    Quaternion.slerp(src, dest, weight, out);
    return out;
  }

  /**
   * @internal
   */
  static override _additiveValue<T>(value: T & Quaternion, weight: number, out: T & Quaternion): T & Quaternion {
    const scaled = AnimationQuaternionCurve._tempQuat0;
    scaled.set(value.x * weight, value.y * weight, value.z * weight, value.w);
    scaled.normalize();
    out.multiply(scaled);
    return out;
  }

  /**
   * @internal
   */
  static override _subtractValue<T>(src: T & Quaternion, base: T & Quaternion, out: T & Quaternion): T & Quaternion {
    const { _tempConjugateQuat: conjugate } = AnimationQuaternionCurve;
    Quaternion.conjugate(base, conjugate);
    Quaternion.multiply(conjugate, src, out);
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
    const q0 = this._evaluateKey(start, AnimationQuaternionCurve._tempQuat0);
    const q1 = this._evaluateKey(end, AnimationQuaternionCurve._tempQuat1);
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
    const value = super._evaluateHermite(start, end, a, bd, cd, d, AnimationQuaternionCurve._tempQuat0);
    const length = value.length();
    if (length > MathUtil.zeroTolerance) {
      Quaternion.scale(value, 1 / length, out);
      return out;
    }
    return this._evaluateKey(start, out);
  }

  protected override _subtractFirstKey(out: Quaternion, offset: number): Quaternion {
    const base = this._evaluateKey(offset, AnimationQuaternionCurve._tempQuat0);
    return AnimationQuaternionCurve._subtractValue(out, base, out);
  }
}
