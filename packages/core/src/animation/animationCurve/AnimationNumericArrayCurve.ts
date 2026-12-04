import { TypedArray } from "../../base/Constant";
import { evaluateHermiteScalar } from "../internal/AnimationCurvePack";
import { Keyframe } from "../Keyframe";
import { AnimationCurve } from "./AnimationCurve";

/** @internal */
export abstract class AnimationNumericArrayCurve<V extends NumericArray> extends AnimationCurve<V> {
  /** @internal */
  static override readonly _keyValueSize = 0;
  /** @internal */
  static readonly _isCopyMode = true;
  /** @internal */
  static readonly _supportInterpolationMode = true;

  /** @internal */
  static _lerpValue<T extends NumericArray>(src: T, dest: T, weight: number, out: T): T {
    const isArray = Array.isArray(out);
    const count = isArray ? src.length : out.length;
    for (let i = 0; i < count; i++) {
      const start = src[i];
      out[i] = start + (dest[i] - start) * weight;
    }
    if (isArray && out.length > count) out.length = count;
    return out;
  }

  /** @internal */
  static _subtractValue<T extends NumericArray>(src: T, base: T, out: T): T {
    const count = src.length;
    for (let i = 0; i < count; i++) {
      out[i] = src[i] - base[i];
    }
    if (Array.isArray(out) && out.length > count) out.length = count;
    return out;
  }

  /** @internal */
  static _getZeroValue<T extends NumericArray>(out: T): T {
    out.fill(0);
    return out;
  }

  /** @internal */
  static _additiveValue<T extends NumericArray>(value: T, weight: number, out: T): T {
    for (let i = 0, n = out.length; i < n; i++) {
      out[i] += value[i] * weight;
    }
    return out;
  }

  /** @internal */
  static _setValue<T extends NumericArray>(source: T, out: T): T {
    const isArray = Array.isArray(out);
    const count = isArray ? source.length : out.length;
    for (let i = 0; i < count; i++) {
      out[i] = source[i];
    }
    if (isArray && out.length > count) out.length = count;
    return out;
  }

  protected declare _values: TypedArray;

  protected override _evaluateKey(index: number, out: V): V {
    const width = this._valueSize;
    return this._copyComponents(this._hasTangents ? (index * 3 + 1) * width : index * width, out);
  }

  protected override _evaluateLinear(curIndex: number, nextIndex: number, t: number, out: V): V {
    const values = this._values;
    const width = this._valueSize;
    const stride = this._hasTangents ? width * 3 : width;
    const offset = this._hasTangents ? width : 0;
    const start = curIndex * stride + offset;
    const end = nextIndex * stride + offset;
    const count = this._prepareOutput(out);
    for (let i = 0; i < count; i++) {
      const value = values[start + i];
      out[i] = value + (values[end + i] - value) * t;
    }
    if (Array.isArray(out) && out.length > count) out.length = count;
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
    const start = (curIndex * 3 + 1) * width;
    const end = (nextIndex * 3 + 1) * width;
    const outTangent = start + width;
    const inTangent = end - width;
    const count = this._prepareOutput(out);
    for (let i = 0; i < count; i++) {
      out[i] = evaluateHermiteScalar(
        values[start + i],
        values[outTangent + i],
        values[inTangent + i],
        values[end + i],
        a,
        bd,
        cd,
        d
      );
    }
    if (Array.isArray(out) && out.length > count) out.length = count;
    return out;
  }

  protected override _subtractFirstKey(out: V): V {
    const width = this._valueSize;
    const offset = this._hasTangents ? width : 0;
    const values = this._values;
    for (let i = 0, n = Math.min(out.length, width); i < n; i++) {
      out[i] -= values[offset + i];
    }
    return out;
  }

  protected override _readKeyAt(offset: number, out: Keyframe<V, number[]>, inOffset: number, outOffset: number): void {
    out.value = this._copyComponents(offset, this._getKeyOutput(out.value));
    out.inTangent = inOffset >= 0 ? this._copyComponents(inOffset, out.inTangent ?? []) : undefined;
    out.outTangent = outOffset >= 0 ? this._copyComponents(outOffset, out.outTangent ?? []) : undefined;
  }

  protected abstract _getKeyOutput(value: V | undefined): V;

  private _copyComponents<T extends NumericArray>(offset: number, out: T): T {
    const values = this._values;
    const count = this._prepareOutput(out);
    for (let i = 0; i < count; i++) {
      out[i] = values[offset + i];
    }
    if (Array.isArray(out) && out.length > count) out.length = count;
    return out;
  }

  /** Remapped morph targets keep their own width and contribute zero beyond the track. */
  private _prepareOutput(out: NumericArray): number {
    const width = this._valueSize;
    if (!Array.isArray(out)) {
      if (out.length < width) return out.length;
      if (out.length > width) out.fill(0, width);
    }
    return width;
  }
}

type NumericArray = number[] | Float32Array;
