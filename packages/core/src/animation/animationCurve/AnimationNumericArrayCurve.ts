import { TypedArray } from "../../base/Constant";
import { AnimationCurveLayerOwner } from "../internal/AnimationCurveLayerOwner";
import { AnimationCurveOwner } from "../internal/animationCurveOwner/AnimationCurveOwner";
import { Keyframe } from "../Keyframe";
import { AnimationCurve } from "./AnimationCurve";

/**
 * @internal
 */
export abstract class AnimationNumericArrayCurve<V extends NumericArray> extends AnimationCurve<V> {
  /** @internal */
  static override readonly _keyValueSize = 0;
  /** @internal */
  static readonly _isCopyMode = true;
  /** @internal */
  static readonly _supportInterpolationMode = true;

  protected static readonly _createArray: (length: number) => NumericArray;

  protected declare _values: TypedArray;

  /**
   * @internal
   */
  static _initializeOwner<T extends NumericArray>(owner: AnimationCurveOwner<T>): void {
    const size = owner.referenceTargetValue.length;
    const createArray = this._createArray as (length: number) => T;
    owner.defaultValue = createArray(size);
    owner.fixedPoseValue = createArray(size);
    owner.baseEvaluateData.value = createArray(size);
    owner.crossEvaluateData.value = createArray(size);
  }

  /**
   * @internal
   */
  static _initializeLayerOwner(owner: AnimationCurveLayerOwner): void {
    const size = (owner.curveOwner.referenceTargetValue as NumericArray).length;
    owner.finalValue = this._createArray(size);
  }

  /**
   * @internal
   */
  static _lerpValue<T extends NumericArray>(source: T, target: T, weight: number, out: T): T {
    const count = Math.min(source.length, target.length);
    for (let i = 0; i < count; i++) {
      const from = source[i];
      out[i] = from + (target[i] - from) * weight;
    }
    if (out.length > count && Array.isArray(out)) out.length = count;
    return out;
  }

  /**
   * @internal
   */
  static _subtractValue<T extends NumericArray>(source: T, base: T, out: T): T {
    const count = Math.min(source.length, base.length);
    for (let i = 0; i < count; i++) {
      out[i] = source[i] - base[i];
    }
    if (out.length > count && Array.isArray(out)) out.length = count;
    return out;
  }

  /**
   * @internal
   */
  static _getZeroValue<T extends NumericArray>(out: T, reference?: T): T {
    if (Array.isArray(out) && reference) {
      const size = reference.length;
      for (let i = 0; i < size; i++) out[i] = 0;
      if (out.length > size) out.length = size;
    } else {
      out.fill(0);
    }
    return out;
  }

  /**
   * @internal
   */
  static _additiveValue<T extends NumericArray>(value: T, weight: number, out: T): T {
    for (let i = 0, n = Math.min(out.length, value.length); i < n; i++) {
      out[i] += value[i] * weight;
    }
    return out;
  }

  /**
   * @internal
   */
  static _setValue<T extends NumericArray>(source: T, out: T): T {
    const count = source.length;
    for (let i = 0; i < count; i++) {
      out[i] = source[i];
    }
    if (out.length > count && Array.isArray(out)) out.length = count;
    return out;
  }

  protected override _createEvaluateValue(): V {
    return (this.constructor as typeof AnimationNumericArrayCurve)._createArray(this._valueSize) as V;
  }

  protected override _evaluateKey(offset: number, out: V): V {
    return this._readArray(offset, out);
  }

  protected override _evaluateLinear(start: number, end: number, t: number, out: V): V {
    const values = this._values;
    for (let i = 0, n = this._prepareOutputLength(out); i < n; i++) {
      const from = values[start + i];
      out[i] = from + (values[end + i] - from) * t;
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
    const outOffset = start + width;
    const inOffset = end - width;
    for (let i = 0, n = this._prepareOutputLength(out); i < n; i++) {
      out[i] = AnimationCurve._evaluateHermiteScalar(
        values[start + i],
        values[outOffset + i],
        values[inOffset + i],
        values[end + i],
        a,
        bd,
        cd,
        d
      );
    }
    return out;
  }

  protected override _subtractFirstKey(out: V, offset: number): V {
    const width = this._valueSize;
    const values = this._values;
    for (let i = 0, n = Math.min(out.length, width); i < n; i++) {
      out[i] -= values[offset + i];
    }
    return out;
  }

  protected override _readKeyAt(offset: number, out: Keyframe<V, number[]>, inOffset: number, outOffset: number): void {
    const existing = out.value;
    out.value = this._readArray(
      offset,
      existing && (existing.length === this._valueSize || Array.isArray(existing))
        ? existing
        : this._createEvaluateValue()
    );
    out.inTangent = inOffset >= 0 ? this._readArray(inOffset, out.inTangent ?? []) : undefined;
    out.outTangent = outOffset >= 0 ? this._readArray(outOffset, out.outTangent ?? []) : undefined;
  }

  protected override _writeValue(values: Float64Array, offset: number, value: unknown): void {
    values.set(value as NumericArray, offset);
  }

  private _readArray<T extends NumericArray>(offset: number, out: T): T {
    const values = this._values;
    for (let i = 0, n = this._prepareOutputLength(out); i < n; i++) {
      out[i] = values[offset + i];
    }
    return out;
  }

  private _prepareOutputLength(out: NumericArray): number {
    const width = this._valueSize;
    if (out.length === width) return width;
    if (Array.isArray(out)) {
      if (out.length > width) out.length = width;
      return width;
    }
    // Fixed-length Float32Array (e.g. remapped blendShapeWeights) keeps its length and zero-fills beyond the track
    if (out.length < width) return out.length;
    out.fill(0, width);
    return width;
  }
}

type NumericArray = number[] | Float32Array;
