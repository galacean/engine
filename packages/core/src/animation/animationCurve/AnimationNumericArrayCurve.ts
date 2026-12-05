import { TypedArray } from "../../base/Constant";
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

  protected declare _values: TypedArray;

  /**
   * @internal
   */
  static _lerpValue<T extends NumericArray>(src: T, dest: T, weight: number, out: T): T {
    const count = Math.min(src.length, dest.length);
    for (let i = 0; i < count; i++) {
      const start = src[i];
      out[i] = start + (dest[i] - start) * weight;
    }
    if (out.length > count && Array.isArray(out)) out.length = count;
    return out;
  }

  /**
   * @internal
   */
  static _subtractValue<T extends NumericArray>(src: T, base: T, out: T): T {
    const count = Math.min(src.length, base.length);
    for (let i = 0; i < count; i++) {
      out[i] = src[i] - base[i];
    }
    if (out.length > count && Array.isArray(out)) out.length = count;
    return out;
  }

  /**
   * @internal
   */
  static _getZeroValue<T extends NumericArray>(out: T): T {
    out.fill(0);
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

  protected abstract override _createEvaluateValue(): V;

  protected override _evaluateKey(offset: number, out: V): V {
    return this._copyComponents(offset, out);
  }

  protected override _evaluateLinear(start: number, end: number, t: number, out: V): V {
    const values = this._values;
    for (let i = 0, n = this._prepareOutput(out); i < n; i++) {
      const value = values[start + i];
      out[i] = value + (values[end + i] - value) * t;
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
    const outTangent = start + width;
    const inTangent = end - width;
    for (let i = 0, n = this._prepareOutput(out); i < n; i++) {
      out[i] = AnimationCurve._evaluateHermiteScalar(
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
    out.value = this._copyComponents(
      offset,
      existing && (existing.length === this._valueSize || Array.isArray(existing))
        ? existing
        : this._createEvaluateValue()
    );
    out.inTangent = inOffset >= 0 ? this._copyComponents(inOffset, out.inTangent ?? []) : undefined;
    out.outTangent = outOffset >= 0 ? this._copyComponents(outOffset, out.outTangent ?? []) : undefined;
  }

  protected override _writeValue(values: Float64Array, offset: number, width: number, value: unknown): void {
    const array = value as NumericArray;
    for (let i = 0; i < width; i++) {
      values[offset + i] = array[i];
    }
  }

  private _copyComponents<T extends NumericArray>(offset: number, out: T): T {
    const values = this._values;
    for (let i = 0, n = this._prepareOutput(out); i < n; i++) {
      out[i] = values[offset + i];
    }
    return out;
  }

  // Remapped morph targets keep their own width and contribute zero beyond the track
  private _prepareOutput(out: NumericArray): number {
    const width = this._valueSize;
    if (Array.isArray(out)) {
      if (out.length > width) out.length = width;
      return width;
    }
    if (out.length < width) return out.length;
    if (out.length > width) out.fill(0, width);
    return width;
  }
}

type NumericArray = number[] | Float32Array;
