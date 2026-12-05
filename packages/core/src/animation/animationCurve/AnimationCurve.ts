import { TypedArray } from "../../base/Constant";
import { InterpolationType } from "../enums/InterpolationType";
import { IEvaluateData } from "../internal/animationCurveOwner/AnimationCurveOwner";
import { Keyframe, KeyframeValueType } from "../Keyframe";
import { IAnimationCurveCalculator } from "./interfaces/IAnimationCurveCalculator";

const EMPTY_FLOAT64 = new Float64Array(0);

/**
 * Store a collection of Keyframes that can be evaluated over time.
 */
export abstract class AnimationCurve<V extends KeyframeValueType> {
  /** @internal */
  static readonly _keyValueSize: number | null = null;

  /** @internal */
  static _lengthVersion = 0;

  protected _values: TypedArray | V[];
  protected _valueSize: number = 0;

  private _hasTangents: boolean = false;
  private _evaluateData?: IEvaluateData<V>;
  private _interpolation: InterpolationType;
  private _times: TypedArray = EMPTY_FLOAT64;
  private _keyCount: number = 0;
  private _isBufferShared: boolean = false;

  protected static _evaluateHermiteScalar(
    p0: number,
    t0: number,
    t1: number,
    p1: number,
    a: number,
    bd: number,
    cd: number,
    d: number
  ): number {
    return Number.isFinite(t0) && Number.isFinite(t1) ? a * p0 + bd * t0 + cd * t1 + d * p1 : p0;
  }

  /**
   * The interpolationType of the animation curve.
   */
  get interpolation(): InterpolationType {
    return this._interpolation;
  }

  set interpolation(value: InterpolationType) {
    if (!this._type._supportInterpolationMode && value !== InterpolationType.Step) {
      this._interpolation = InterpolationType.Step;
      console.warn("The interpolation type must be `InterpolationType.Step`.");
    } else {
      this._interpolation = value;
    }
  }

  /**
   * Animation curve length in seconds (`0` when empty or the final timestamp is non-positive).
   */
  get length(): number {
    const last = this._keyCount > 0 ? this._times[this._keyCount - 1] : 0;
    return last > 0 ? last : 0;
  }

  /**
   * Number of keyframes stored in the curve.
   */
  get keyCount(): number {
    return this._keyCount;
  }

  constructor() {
    const type = this._type;
    this._interpolation = type._supportInterpolationMode ? InterpolationType.Linear : InterpolationType.Step;
    this._valueSize = type._keyValueSize ?? 0;
    this._values = type._keyValueSize === null ? [] : EMPTY_FLOAT64;
  }

  /**
   * Add a new key to the curve.
   * Timestamps and numeric values are copied into the curve.
   * @param key - The keyframe
   * @returns Index of the inserted keyframe in ascending time order
   * @throws RangeError If the key time is NaN.
   * @throws Error If an array key changes the existing value width or a tangent length differs from its value length.
   */
  addKey(key: Keyframe<V>): number {
    return this._editKey(this._keyCount, key);
  }

  /**
   * Read a snapshot of the keyframe at the specified index.
   * Call `setKey` to apply edits to the returned snapshot.
   * On interpolatable curves, omitted tangents and tangents with no non-NaN components read back as `undefined`.
   * @param index - Integer keyframe index in `[0, keyCount)`
   * @param out - Optional keyframe instance to populate and return (compatible `value` and tangent objects are reused in place)
   * @throws RangeError If `index` is not an integer in `[0, keyCount)`
   */
  getKey(index: number, out?: Keyframe<V>): Keyframe<V> {
    this._checkIndex(index);
    const key = out ?? new Keyframe<V>();
    key.time = this._times[index];
    const width = this._valueSize;
    let offset = index * (width || 1);
    let inOffset = -1;
    let outOffset = -1;
    if (this._hasTangents) {
      offset = (index * 3 + 1) * width;
      inOffset = this._getTangentOffset(offset - width);
      outOffset = this._getTangentOffset(offset + width);
    }
    this._readKeyAt(offset, key, inOffset, outOffset);
    return key;
  }

  /**
   * Replace the keyframe at the specified index while maintaining ascending time order.
   * @param index - Integer keyframe index in `[0, keyCount)`
   * @param key - Replacement keyframe (timestamps and numeric values are copied into storage)
   * @returns Index of the keyframe after reordering
   * @throws RangeError If `index` is not an integer in `[0, keyCount)` or the key time is NaN.
   * @throws Error If a multi-key array curve changes width or a tangent differs from its value width.
   */
  setKey(index: number, key: Keyframe<V>): number {
    this._checkIndex(index);
    return this._editKey(index, key);
  }

  /**
   * Copy the keyframes and sort them by ascending time. Equal timestamps keep their input order.
   * @param keys - Keyframes to copy into the curve
   * @throws RangeError If any key time is NaN.
   * @throws Error If array values have different widths or a tangent differs from its value width.
   */
  setKeys(keys: readonly Keyframe<V>[]): void {
    const count = keys.length;
    if (count === 0) {
      this.clearKeys();
      return;
    }

    const type = this._type;
    const discrete = type._keyValueSize === null;
    let width = 0;
    let hasTangents = false;
    let ordered = true;
    for (let i = 0; i < count; i++) {
      const key = keys[i];
      const size = this._validateKey(key);
      if (i === 0) {
        width = size;
      } else {
        if (size !== width) {
          throw new Error(`Keyframe value length ${size} does not match curve value size ${width}.`);
        }
        if (key.time < keys[i - 1].time) ordered = false;
      }
      if (type._supportInterpolationMode && (key.inTangent !== undefined || key.outTangent !== undefined)) {
        hasTangents = true;
      }
    }

    const sortedKeys = ordered ? keys : keys.slice().sort((a, b) => a.time - b.time);
    const times = new Float64Array(count);
    const values = discrete ? new Array<V>(count) : new Float64Array(count * width * (hasTangents ? 3 : 1));
    for (let i = 0; i < count; i++) {
      const key = sortedKeys[i];
      times[i] = key.time;
      this._writeKey(values, i, key, width, hasTangents);
    }
    this._replaceKeys(times, values, width, hasTangents, false);
  }

  /**
   * Evaluate the curve at time.
   * @param time - Time in seconds
   * @returns Evaluated value, or `undefined` when the curve has no keys; mutable math/array results reuse an internal buffer overwritten by subsequent calls
   */
  evaluate(time: number): V | undefined {
    if (!this._keyCount) {
      console.warn(`This curve don't have any keyframes: `, this);
      return;
    }
    const evaluateData = (this._evaluateData ??= { curKeyframeIndex: 0, value: this._createEvaluateValue() });
    const result = this._evaluate(time, evaluateData);
    // Clear cached non-copy values so evaluating once does not retain references after curve edits
    if (!this._type._isCopyMode) evaluateData.value = null!;
    return result;
  }

  /**
   * Remove the keyframe at the specified index.
   * @param index - Integer keyframe index in `[0, keyCount)`
   * @throws RangeError If `index` is not an integer in `[0, keyCount)`
   */
  removeKey(index: number): void {
    this._checkIndex(index);
    const count = this._keyCount;
    if (count === 1) {
      this.clearKeys();
      return;
    }

    const lastLength = this.length;
    this._ensureWritable(count, false);
    if (index + 1 < count) {
      this._moveKeys(index, index + 1, count);
    }
    this._keyCount = count - 1;
    if (Array.isArray(this._values)) {
      this._values.length = this._keyCount;
    }
    this._updateLengthVersion(lastLength);
  }

  /**
   * Remove all keyframes from the curve.
   */
  clearKeys(): void {
    const width = this._type._keyValueSize;
    this._replaceKeys(EMPTY_FLOAT64, width === null ? [] : EMPTY_FLOAT64, width ?? 0, false, false);
    this._evaluateData = undefined;
  }

  /**
   * @internal
   */
  _evaluate(time: number, evaluateData: IEvaluateData<V>): V | undefined {
    const length = this._keyCount;
    if (!length) {
      console.warn(`This curve don't have any keyframes: `, this);
      return;
    }

    const curIndex = this._findKeyframeIndex(time, evaluateData.curKeyframeIndex);
    evaluateData.curKeyframeIndex = curIndex;
    const nextIndex = curIndex + 1;
    const width = this._valueSize;
    const hasTangents = this._hasTangents;
    const stride = width === 0 && Array.isArray(this._values) ? 1 : hasTangents ? width * 3 : width;
    const baseOffset = hasTangents ? width : 0;
    const interpolation = this._interpolation;

    let value: V;
    if (curIndex === -1) {
      value = this._evaluateKey(baseOffset, evaluateData.value);
    } else if (
      nextIndex === length ||
      interpolation === InterpolationType.Step ||
      (interpolation !== InterpolationType.Linear && !hasTangents)
    ) {
      value = this._evaluateKey(curIndex * stride + baseOffset, evaluateData.value);
    } else {
      const times = this._times;
      const curFrameTime = times[curIndex];
      const duration = times[nextIndex] - curFrameTime;
      const t = (time - curFrameTime) / duration;
      const start = curIndex * stride + baseOffset;
      const end = start + stride;
      if (interpolation === InterpolationType.Linear) {
        value = this._evaluateLinear(start, end, t, evaluateData.value);
      } else {
        const t2 = t * t;
        const t3 = t2 * t;
        const d = -2.0 * t3 + 3.0 * t2;
        value = this._evaluateHermite(
          start,
          end,
          1.0 - d,
          (t3 - 2.0 * t2 + t) * duration,
          (t3 - t2) * duration,
          d,
          evaluateData.value
        );
      }
    }

    evaluateData.value = value;
    return value;
  }

  /**
   * @internal
   */
  _evaluateAdditive(time: number, evaluateData: IEvaluateData<V>): V {
    const result = this._evaluate(time, evaluateData);
    return result !== undefined && this._type._supportInterpolationMode
      ? (evaluateData.value = this._subtractFirstKey(result, this._hasTangents ? this._valueSize : 0))
      : result!;
  }

  /**
   * @internal
   */
  _setKeyBuffers(times: TypedArray, values: TypedArray | V[], hasTangents: boolean): void {
    // Loaders may finish populating borrowed values before publishing the clip
    // Published buffers are read-only and curve edits detach them on first write
    const discrete = this._type._keyValueSize === null;
    if (hasTangents && !this._type._supportInterpolationMode) {
      throw new Error("This animation curve does not support tangents.");
    }
    if (Array.isArray(values) !== discrete) {
      throw new Error(
        discrete ? "Discrete keyframe values must use an Array." : "Numeric keyframe values must use a typed array."
      );
    }

    const count = times.length;
    if (count === 0) {
      if (values.length !== 0) {
        throw new Error(`Expected 0 keyframe values for 0 timestamps, got ${values.length}.`);
      }
      this.clearKeys();
      return;
    }

    const scalarCount = count * (hasTangents ? 3 : 1);
    const width = discrete ? 1 : this._type._keyValueSize || values.length / scalarCount;
    if (!Number.isInteger(width) || values.length !== scalarCount * width) {
      throw new Error(`Keyframe value buffer length ${values.length} does not match ${count} timestamps.`);
    }
    this._replaceKeys(times, values, discrete ? 0 : width, hasTangents, true);
  }

  protected _createEvaluateValue(): V {
    return null!;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Mutable subclasses reuse the output buffer
  protected _evaluateKey(offset: number, _out: V): V {
    return this._values[offset] as V;
  }

  protected _evaluateLinear(start: number, _end: number, _t: number, out: V): V {
    return this._evaluateKey(start, out);
  }

  protected _evaluateHermite(start: number, _end: number, _a: number, _bd: number, _cd: number, _d: number, out: V): V {
    return this._evaluateKey(start, out);
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Interpolatable subclasses read the first value at this offset
  protected _subtractFirstKey(out: V, _offset: number): V {
    return out;
  }

  protected _readKeyAt(offset: number, out: Keyframe<V>, inOffset: number, outOffset: number): void {
    const values = this._values;
    out.value = values[offset] as V;
    out.inTangent = inOffset >= 0 ? (values[inOffset] as Keyframe<V>["inTangent"]) : undefined;
    out.outTangent = outOffset >= 0 ? (values[outOffset] as Keyframe<V>["outTangent"]) : undefined;
  }

  protected _writeValue(values: Float64Array, offset: number, _width: number, value: unknown): void {
    values[offset] = value as number;
  }

  private get _type(): IAnimationCurveCalculator<V> {
    return (<unknown>this.constructor) as IAnimationCurveCalculator<V>;
  }

  private _findKeyframeIndex(time: number, curIndex: number): number {
    const times = this._times;
    const length = this._keyCount;
    if (curIndex >= -1 && curIndex < length) {
      if (curIndex >= 0 && time < times[curIndex]) {
        if (curIndex === 0 || time >= times[curIndex - 1]) return curIndex - 1;
      } else {
        const next = curIndex + 1;
        if (next === length || time < times[next]) return curIndex;
        if (next + 1 === length || time < times[next + 1]) return next;
      }
    }

    // Find the first strictly later key so equal times use the last duplicate and NaN selects the final key
    let low = 0;
    let high = length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (time < times[mid]) high = mid;
      else low = mid + 1;
    }
    return low - 1;
  }

  private _editKey(index: number, key: Keyframe<V>): number {
    const lastLength = this.length;
    const count = this._keyCount;
    const append = index === count;
    const width = this._validateKey(key);
    if (width !== this._valueSize) {
      if (count !== 0 && (append || count !== 1)) {
        throw new Error(`Keyframe value length ${width} does not match curve value size ${this._valueSize}.`);
      }
      this._values = EMPTY_FLOAT64;
      this._evaluateData = undefined;
      this._valueSize = width;
      this._hasTangents = false;
    }

    const needTangents =
      this._type._supportInterpolationMode && (key.inTangent !== undefined || key.outTangent !== undefined);
    const nextCount = append ? count + 1 : count;
    this._ensureWritable(nextCount, needTangents);
    const values = this._values as Float64Array | V[];
    if (append && Array.isArray(values)) values.length = nextCount;

    const times = this._times;
    const time = key.time;
    let target = index;
    if (index > 0 && time < times[index - 1]) {
      while (target > 0 && time < times[target - 1]) {
        target--;
      }
      this._moveKeys(target + 1, target, index);
    } else if (index + 1 < count && time > times[index + 1]) {
      while (target + 1 < count && time > times[target + 1]) {
        target++;
      }
      this._moveKeys(index, index + 1, target + 1);
    }

    this._writeKey(values, target, key, width, this._hasTangents);
    times[target] = time;
    this._keyCount = nextCount;
    this._updateLengthVersion(lastLength);
    return target;
  }

  private _validateKey(key: Keyframe<V>): number {
    if (Number.isNaN(key.time)) throw new RangeError("Keyframe time cannot be NaN.");
    const fixedWidth = this._type._keyValueSize;
    if (fixedWidth !== 0) return fixedWidth ?? 0;

    const { value, inTangent, outTangent } = key as Keyframe<number[] | Float32Array>;
    const width = value.length;
    if (
      (inTangent !== undefined && inTangent.length !== width) ||
      (outTangent !== undefined && outTangent.length !== width)
    ) {
      throw new Error(`Keyframe tangent length must match value length ${width}.`);
    }
    return width;
  }

  private _getTangentOffset(offset: number): number {
    const values = this._values;
    for (let i = offset, end = offset + this._valueSize; i < end; i++) {
      if (!Number.isNaN(values[i])) return offset;
    }
    return -1;
  }

  private _writeKey(
    values: Float64Array | V[],
    index: number,
    key: Keyframe<V>,
    width: number,
    hasTangents: boolean
  ): void {
    if (Array.isArray(values)) {
      values[index] = key.value;
      return;
    }

    const offset = hasTangents ? index * width * 3 + width : index * width;
    this._writeValue(values, offset, width, key.value);
    if (hasTangents) {
      if (key.inTangent === undefined) values.fill(NaN, offset - width, offset);
      else this._writeValue(values, offset - width, width, key.inTangent);
      if (key.outTangent === undefined) values.fill(NaN, offset + width, offset + width * 2);
      else this._writeValue(values, offset + width, width, key.outTangent);
    }
  }

  private _ensureWritable(minKeyCount: number, needTangents: boolean): void {
    const oldTimes = this._times;
    // Copy borrowed timestamps into an owned Float64Array before mutating so added keys keep double precision
    if (this._isBufferShared || oldTimes.length < minKeyCount) {
      const nextCap = oldTimes.length < minKeyCount ? Math.max(4, minKeyCount, oldTimes.length * 2) : oldTimes.length;
      const nextTimes = new Float64Array(nextCap);
      nextTimes.set(oldTimes);
      this._times = nextTimes;
    }

    const oldValues = this._values;
    if (Array.isArray(oldValues)) {
      if (this._isBufferShared) this._values = oldValues.slice();
      this._isBufferShared = false;
      return;
    }

    const count = this._keyCount;
    const valueSize = this._valueSize;
    const newHasTangents = this._hasTangents || needTangents;
    const newStride = newHasTangents ? valueSize * 3 : valueSize;
    const promoteTangents = needTangents && !this._hasTangents;
    const minValuesLength = minKeyCount * newStride;

    if (promoteTangents || this._isBufferShared || oldValues.length < minValuesLength) {
      const nextValuesCap = this._times.length * newStride;
      const nextValues = nextValuesCap > 0 ? new Float64Array(nextValuesCap) : EMPTY_FLOAT64;
      if (promoteTangents && oldValues.length > 0) {
        // Encode absent tangents as NaN so Hermite segments without tangents step-hold p0 instead of using slope 0
        nextValues.fill(NaN, 0, count * newStride);
        for (let i = 0; i < count; i++) {
          const srcBase = i * valueSize;
          const dstBase = i * newStride + valueSize;
          for (let j = 0; j < valueSize; j++) {
            nextValues[dstBase + j] = oldValues[srcBase + j];
          }
        }
      } else {
        nextValues.set(oldValues);
      }
      this._values = nextValues;
    }

    this._hasTangents = newHasTangents;
    this._isBufferShared = false;
  }

  private _moveKeys(dstIndex: number, srcIndex: number, endIndex: number): void {
    this._times.copyWithin(dstIndex, srcIndex, endIndex);
    const values = this._values;
    const stride = Array.isArray(values) ? 1 : this._valueSize * (this._hasTangents ? 3 : 1);
    values.copyWithin(dstIndex * stride, srcIndex * stride, endIndex * stride);
  }

  private _replaceKeys(
    times: TypedArray,
    values: TypedArray | V[],
    width: number,
    hasTangents: boolean,
    shared: boolean
  ): void {
    const lastLength = this.length;
    if (this._valueSize !== width) this._evaluateData = undefined;
    this._values = values;
    this._times = times;
    this._keyCount = times.length;
    this._valueSize = width;
    this._hasTangents = hasTangents;
    this._isBufferShared = shared;
    this._updateLengthVersion(lastLength);
  }

  private _updateLengthVersion(lastLength: number): void {
    if (lastLength !== this.length) AnimationCurve._lengthVersion++;
  }

  private _checkIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this._keyCount) {
      throw new RangeError(`Keyframe index ${index} out of range [0, ${this._keyCount}).`);
    }
  }
}
