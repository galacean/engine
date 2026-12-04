import { Color, MathUtil, Vector4 } from "@galacean/engine-math";
import type { Quaternion, Rect, Vector2, Vector3 } from "@galacean/engine-math";
import { TypedArray } from "../../base/Constant";
import { AnimationCurveLayerOwner } from "../internal/AnimationCurveLayerOwner";
import { AnimationCurveOwner } from "../internal/animationCurveOwner/AnimationCurveOwner";
import { evaluateHermiteScalar, readObjectKey } from "../internal/AnimationCurvePack";
import { Keyframe } from "../Keyframe";
import { AnimationCurve } from "./AnimationCurve";

/**
 * Internal base for `@galacean/engine-math` value curves with component-wise linear and Hermite interpolation.
 * Quaternion curves specialize rotation math, and Rect curves use step interpolation.
 * @internal
 */
export abstract class AnimationMathCurve<V extends MathValue> extends AnimationCurve<V> {
  /** @internal */
  static readonly _isCopyMode = true;
  /** @internal */
  static readonly _supportInterpolationMode: boolean = true;

  protected static readonly _valueType: MathValueType;
  protected static readonly _tangentType?: new () => Vector2 | Vector3 | Vector4;

  private static _tempColor = new Color();
  private static _tempVector = new Vector4();

  protected declare _values: TypedArray;

  /**
   * @internal
   */
  static _initializeOwner<T extends MathValue>(owner: AnimationCurveOwner<T>): void {
    const Value = this._valueType as new () => T;
    owner.defaultValue = new Value();
    owner.fixedPoseValue = new Value();
    owner.baseEvaluateData.value = new Value();
    if (this._supportInterpolationMode) {
      owner.crossEvaluateData.value = new Value();
    }
  }

  /**
   * @internal
   */
  static _initializeLayerOwner(owner: AnimationCurveLayerOwner): void {
    owner.finalValue = new this._valueType();
  }

  /**
   * @internal
   */
  static _lerpValue<T extends MathValue>(source: T, target: T, weight: number, out: T): T {
    this._valueType.lerp!(source, target, weight, out);
    return out;
  }

  /**
   * @internal
   */
  static _additiveValue<T extends MathValue>(value: T, weight: number, out: T): T {
    const Value = this._valueType;
    const scaled = Value === Color ? AnimationMathCurve._tempColor : AnimationMathCurve._tempVector;
    Value.scale!(value, weight, scaled);
    Value.add!(out, scaled, out);
    return out;
  }

  /**
   * @internal
   */
  static _subtractValue<T extends MathValue>(source: T, base: T, out: T): T {
    this._valueType.subtract!(source, base, out);
    return out;
  }

  /**
   * @internal
   */
  static _getZeroValue<T extends MathValue>(out: T): T {
    out.set(0, 0, 0, 0);
    return out;
  }

  /**
   * @internal
   */
  static _setValue<T extends MathValue & { copyFrom(value: T): void }>(source: T, out: T): T {
    out.copyFrom(source);
    return out;
  }

  protected override _createEvaluateValue(): V {
    return new (this.constructor as typeof AnimationMathCurve)._valueType() as V;
  }

  protected override _evaluateKey(index: number, out: V): V {
    const width = this._valueSize;
    const offset = this._hasTangents ? index * width * 3 + width : index * width;
    (out as ArrayValue).copyFromArray(this._values, offset);
    return out;
  }

  protected override _evaluateLinear(curIndex: number, nextIndex: number, t: number, out: V): V {
    const values = this._values;
    const width = this._valueSize;
    const stride = this._hasTangents ? width * 3 : width;
    const valueOffset = this._hasTangents ? width : 0;
    const start = curIndex * stride + valueOffset;
    const end = nextIndex * stride + valueOffset;
    out.set(
      MathUtil.lerp(values[start], values[end], t),
      MathUtil.lerp(values[start + 1], values[end + 1], t),
      width >= 3 ? MathUtil.lerp(values[start + 2], values[end + 2], t) : 0,
      width === 4 ? MathUtil.lerp(values[start + 3], values[end + 3], t) : 0
    );
    return out;
  }

  protected override _evaluateHermite(
    curIndex: number,
    nextIndex: number,
    a: number,
    bd: number,
    cd: number,
    d: number,
    out: V
  ): V {
    const values = this._values;
    const width = this._valueSize;
    const stride = width * 3;
    const start = curIndex * stride + width;
    const end = nextIndex * stride + width;
    const outTangent = start + width;
    const inTangent = end - width;
    out.set(
      evaluateHermiteScalar(values[start], values[outTangent], values[inTangent], values[end], a, bd, cd, d),
      evaluateHermiteScalar(
        values[start + 1],
        values[outTangent + 1],
        values[inTangent + 1],
        values[end + 1],
        a,
        bd,
        cd,
        d
      ),
      width >= 3
        ? evaluateHermiteScalar(
            values[start + 2],
            values[outTangent + 2],
            values[inTangent + 2],
            values[end + 2],
            a,
            bd,
            cd,
            d
          )
        : 0,
      width === 4
        ? evaluateHermiteScalar(
            values[start + 3],
            values[outTangent + 3],
            values[inTangent + 3],
            values[end + 3],
            a,
            bd,
            cd,
            d
          )
        : 0
    );
    return out;
  }

  protected override _subtractFirstKey(out: V): V {
    const type = this.constructor as typeof AnimationMathCurve;
    if (!type._supportInterpolationMode) {
      // Discrete curves keep the sampled key on additive layers
      return out;
    }

    const values = this._values;
    const width = this._valueSize;
    const offset = this._hasTangents ? width : 0;
    const Value = type._valueType;
    const base = Value === Color ? AnimationMathCurve._tempColor : AnimationMathCurve._tempVector;
    base.set(
      values[offset],
      values[offset + 1],
      width >= 3 ? values[offset + 2] : 0,
      width === 4 ? values[offset + 3] : 0
    );
    Value.subtract!(out, base, out);
    return out;
  }

  protected override _readKeyAt(offset: number, out: Keyframe<V>, inOffset: number, outOffset: number): void {
    const type = this.constructor as typeof AnimationMathCurve;
    const Value = type._valueType as new () => ArrayValue;
    readObjectKey(
      this._values,
      offset,
      inOffset,
      outOffset,
      out as Keyframe<ArrayValue>,
      Value,
      type._tangentType ?? Value
    );
  }
}

type MathValue = Vector2 | Vector3 | Vector4 | Color | Quaternion | Rect;
type ArrayValue = Exclude<MathValue, Rect>;

interface MathValueType {
  new (): MathValue;
  lerp?(start: MathValue, end: MathValue, t: number, out: MathValue): void;
  scale?(value: MathValue, scale: number, out: MathValue): void;
  add?(left: MathValue, right: MathValue, out: MathValue): void;
  subtract?(left: MathValue, right: MathValue, out: MathValue): void;
}
