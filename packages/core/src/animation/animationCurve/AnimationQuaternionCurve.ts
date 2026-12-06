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
    const values = this._values;
    const outT = start + 4;
    const inT = end - 4;
    const hermite = AnimationMathCurve._evaluateHermiteScalar;
    const x = hermite(values[start], values[outT], values[inT], values[end], a, bd, cd, d);
    const y = hermite(values[start + 1], values[outT + 1], values[inT + 1], values[end + 1], a, bd, cd, d);
    const z = hermite(values[start + 2], values[outT + 2], values[inT + 2], values[end + 2], a, bd, cd, d);
    const w = hermite(values[start + 3], values[outT + 3], values[inT + 3], values[end + 3], a, bd, cd, d);
    const length = Math.sqrt(x * x + y * y + z * z + w * w);
    if (length > MathUtil.zeroTolerance) {
      const invLength = 1 / length;
      return out.set(x * invLength, y * invLength, z * invLength, w * invLength);
    }
    return this._evaluateKey(start, out);
  }
}
