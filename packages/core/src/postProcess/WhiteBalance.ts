import { Matrix, Vector3 } from "@galacean/engine-math";

// Row-major transforms between linear RGB and the LMS cone responses.
const LINEAR_TO_LMS = [0.390405, 0.549941, 0.00892632, 0.0708416, 0.963172, 0.00135775, 0.0231082, 0.128021, 0.936245];
const LMS_TO_LINEAR = [2.85847, -1.62879, -0.024891, -0.210182, 1.1582, 0.000324281, -0.041812, -0.118169, 1.06867];
const D65_X = 0.31271;
const d65Lms = ciexyToLms(D65_X, 0.32902, new Vector3());
const balance = new Vector3();

/** @internal Computes the LMS gains that adapt the selected white point to D65. */
export function computeWhiteBalanceGains(temperature: number, tint: number, out: Vector3): Vector3 {
  // Temperature moves the white point along the daylight locus. Tint offsets its y chromaticity.
  const temperatureShift = temperature / 60;
  const tintShift = tint / 60;
  const x = D65_X - temperatureShift * (temperatureShift < 0 ? 0.1 : 0.05);
  const daylightY = 2.87 * x - 3 * x * x - 0.27509507;
  ciexyToLms(x, daylightY + tintShift * 0.05, out);
  Vector3.divide(d65Lms, out, out);
  return out;
}

/** @internal Folds RGB to LMS, the channel gains, and LMS to RGB into one shader matrix. */
export function computeWhiteBalanceMatrix(temperature: number, tint: number, out: Matrix): Matrix {
  out.identity();
  if (temperature === 0 && tint === 0) return out;

  computeWhiteBalanceGains(temperature, tint, balance);
  const elements = out.elements;
  // Each column is the adapted RGB of one input primary in the column-major shader matrix.
  for (let column = 0; column < 3; column++) {
    const l = LINEAR_TO_LMS[column] * balance.x;
    const m = LINEAR_TO_LMS[3 + column] * balance.y;
    const s = LINEAR_TO_LMS[6 + column] * balance.z;
    const offset = column * 4;
    elements[offset] = LMS_TO_LINEAR[0] * l + LMS_TO_LINEAR[1] * m + LMS_TO_LINEAR[2] * s;
    elements[offset + 1] = LMS_TO_LINEAR[3] * l + LMS_TO_LINEAR[4] * m + LMS_TO_LINEAR[5] * s;
    elements[offset + 2] = LMS_TO_LINEAR[6] * l + LMS_TO_LINEAR[7] * m + LMS_TO_LINEAR[8] * s;
  }
  return out;
}

function ciexyToLms(x: number, y: number, out: Vector3): Vector3 {
  y = Math.max(y, 1e-5);
  // XYZ is normalized to unit luminance (Y = 1).
  const X = x / y;
  const Z = (1 - x - y) / y;
  return out.set(0.7328 * X + 0.4296 - 0.1624 * Z, -0.7036 * X + 1.6975 + 0.0061 * Z, 0.003 * X + 0.0136 + 0.9834 * Z);
}
