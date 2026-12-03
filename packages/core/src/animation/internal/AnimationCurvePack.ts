import { Color, Quaternion, Rect, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { TypedArray } from "../../base/Constant";
import { Keyframe } from "../Keyframe";

/**
 * Evaluate one scalar cubic Hermite component using out-tangent `t0`, next in-tangent `t1`, and precomputed basis terms.
 * Falls back to step hold (`p0`) when either tangent is non-finite.
 */
export function evaluateHermiteScalar(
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

export function readObjectKey<V extends ArrayValue, T extends ArrayValue>(
  values: TypedArray,
  offset: number,
  inOffset: number,
  outOffset: number,
  out: Keyframe<V, T>,
  Value: new () => V,
  Tangent: new () => T
): void {
  (out.value ||= new Value()).copyFromArray(values, offset);
  if (inOffset >= 0) (out.inTangent ||= new Tangent()).copyFromArray(values, inOffset);
  else out.inTangent = undefined;
  if (outOffset >= 0) (out.outTangent ||= new Tangent()).copyFromArray(values, outOffset);
  else out.outTangent = undefined;
}

export function writeKeyComponents(
  values: Float64Array,
  offset: number,
  width: number,
  value: NumericValue | undefined
): void {
  if (value === undefined) {
    values.fill(NaN, offset, offset + width);
  } else if (typeof value === "number") {
    values[offset] = value;
  } else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    for (let i = 0; i < width; i++) {
      values[offset + i] = value[i];
    }
  } else if (value instanceof Rect) {
    values[offset] = value.x;
    values[offset + 1] = value.y;
    values[offset + 2] = value.width;
    values[offset + 3] = value.height;
  } else {
    value.copyToArray(values, offset);
  }
}

type ArrayValue = Color | Quaternion | Vector2 | Vector3 | Vector4;
export type NumericValue = ArrayValue | Rect | number | number[] | Float32Array;
