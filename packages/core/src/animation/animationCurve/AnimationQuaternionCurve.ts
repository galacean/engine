import { MathUtil, Quaternion, Vector4 } from "@galacean/engine-math";
import { StaticInterfaceImplement } from "../../base/StaticInterfaceImplement";
import { evaluateHermiteScalar } from "../internal/AnimationCurvePack";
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

  protected override _evaluateLinear(curIndex: number, nextIndex: number, t: number, out: Quaternion): Quaternion {
    const values = this._values;
    const stride = this._hasTangents ? 12 : 4;
    const valueOffset = this._hasTangents ? 4 : 0;
    const o0 = curIndex * stride + valueOffset;
    const o1 = nextIndex * stride + valueOffset;
    const q0 = AnimationQuaternionCurve._tempQuat0.set(values[o0], values[o0 + 1], values[o0 + 2], values[o0 + 3]);
    const q1 = AnimationQuaternionCurve._tempQuat1.set(values[o1], values[o1 + 1], values[o1 + 2], values[o1 + 3]);
    Quaternion.slerp(q0, q1, t, out);
    return out;
  }

  protected override _evaluateHermite(
    curIndex: number,
    nextIndex: number,
    a: number,
    bd: number,
    cd: number,
    d: number,
    out: Quaternion
  ): Quaternion {
    const values = this._values;
    const o0 = curIndex * 12 + 4;
    const o1 = nextIndex * 12;
    const p0x = values[o0];
    const p0y = values[o0 + 1];
    const p0z = values[o0 + 2];
    const p0w = values[o0 + 3];
    const x = evaluateHermiteScalar(p0x, values[o0 + 4], values[o1], values[o1 + 4], a, bd, cd, d);
    const y = evaluateHermiteScalar(p0y, values[o0 + 5], values[o1 + 1], values[o1 + 5], a, bd, cd, d);
    const z = evaluateHermiteScalar(p0z, values[o0 + 6], values[o1 + 2], values[o1 + 6], a, bd, cd, d);
    const w = evaluateHermiteScalar(p0w, values[o0 + 7], values[o1 + 3], values[o1 + 7], a, bd, cd, d);
    const len = Math.sqrt(x * x + y * y + z * z + w * w);
    if (len > MathUtil.zeroTolerance) {
      const invLen = 1 / len;
      return out.set(x * invLen, y * invLen, z * invLen, w * invLen);
    }
    return out.set(p0x, p0y, p0z, p0w);
  }

  protected override _subtractFirstKey(out: Quaternion): Quaternion {
    const values = this._values;
    const offset = this._hasTangents ? 4 : 0;
    const base = AnimationQuaternionCurve._tempQuat0.set(
      values[offset],
      values[offset + 1],
      values[offset + 2],
      values[offset + 3]
    );
    return AnimationQuaternionCurve._subtractValue(out, base, out);
  }
}
