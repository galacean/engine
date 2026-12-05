import { MathUtil, Vector4 } from "@galacean/engine-math";
import type { Color, Quaternion, Rect, Vector2, Vector3 } from "@galacean/engine-math";
import { TypedArray } from "../../base/Constant";
import { AnimationCurveLayerOwner } from "../internal/AnimationCurveLayerOwner";
import { AnimationCurveOwner } from "../internal/animationCurveOwner/AnimationCurveOwner";
import { Keyframe } from "../Keyframe";
import { AnimationCurve } from "./AnimationCurve";

/**
 * @internal
 */
export abstract class AnimationMathCurve<V extends MathValue> extends AnimationCurve<V> {
  /** @internal */
  static readonly _isCopyMode = true;
  /** @internal */
  static readonly _supportInterpolationMode: boolean = true;

  protected static readonly _valueType: MathValueType;
  protected static readonly _tangentType?: new () => Vector2 | Vector3 | Vector4;
  protected static readonly _tempValue: MathValue = new Vector4();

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
    const scaled = this._tempValue;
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

  protected override _evaluateKey(offset: number, out: V): V {
    (out as ArrayValue).copyFromArray(this._values, offset);
    return out;
  }

  protected override _evaluateLinear(start: number, end: number, t: number, out: V): V {
    const values = this._values;
    const width = this._valueSize;
    const x = MathUtil.lerp(values[start], values[end], t);
    const y = MathUtil.lerp(values[start + 1], values[end + 1], t);
    if (width === 2) {
      (out as Vector2).set(x, y);
    } else {
      const z = MathUtil.lerp(values[start + 2], values[end + 2], t);
      if (width === 3) {
        (out as Vector3).set(x, y, z);
      } else {
        out.set(x, y, z, MathUtil.lerp(values[start + 3], values[end + 3], t));
      }
    }
    return out;
  }

  protected override _evaluateHermite(
    start: number,
    end: number,
    a: number,
    bd: number,
    cd: number,
    d: number,
    out: V
  ): V {
    const values = this._values;
    const width = this._valueSize;
    const outT = start + width;
    const inT = end - width;
    const hermite = AnimationCurve._evaluateHermiteScalar;
    const x = hermite(values[start], values[outT], values[inT], values[end], a, bd, cd, d);
    const y = hermite(values[start + 1], values[outT + 1], values[inT + 1], values[end + 1], a, bd, cd, d);
    if (width === 2) {
      (out as Vector2).set(x, y);
    } else {
      const z = hermite(values[start + 2], values[outT + 2], values[inT + 2], values[end + 2], a, bd, cd, d);
      if (width === 3) {
        (out as Vector3).set(x, y, z);
      } else {
        out.set(x, y, z, hermite(values[start + 3], values[outT + 3], values[inT + 3], values[end + 3], a, bd, cd, d));
      }
    }
    return out;
  }

  protected override _subtractFirstKey(out: V, offset: number): V {
    const values = this._values;
    const width = this._valueSize;
    const type = this.constructor as typeof AnimationMathCurve;
    const base = type._tempValue;
    base.set(
      values[offset],
      values[offset + 1],
      width >= 3 ? values[offset + 2] : 0,
      width === 4 ? values[offset + 3] : 0
    );
    type._valueType.subtract!(out, base, out);
    return out;
  }

  protected override _readKeyAt(offset: number, out: Keyframe<V>, inOffset: number, outOffset: number): void {
    const type = this.constructor as typeof AnimationMathCurve;
    const Value = type._valueType as new () => ArrayValue;
    const Tangent = type._tangentType ?? Value;
    const key = out as Keyframe<ArrayValue, ArrayValue>;
    const values = this._values;
    (key.value ||= new Value()).copyFromArray(values, offset);
    if (inOffset >= 0) (key.inTangent ||= new Tangent()).copyFromArray(values, inOffset);
    else key.inTangent = undefined;
    if (outOffset >= 0) (key.outTangent ||= new Tangent()).copyFromArray(values, outOffset);
    else key.outTangent = undefined;
  }

  protected override _writeValue(values: Float64Array, offset: number, _width: number, value: unknown): void {
    (value as ArrayValue).copyToArray(values, offset);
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
