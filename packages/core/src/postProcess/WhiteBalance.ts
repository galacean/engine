import { Matrix, Vector3 } from "@galacean/engine-math";

// Row-major transforms between linear RGB and the LMS cone responses.
const LINEAR_TO_LMS = [0.390405, 0.549941, 0.00892632, 0.0708416, 0.963172, 0.00135775, 0.0231082, 0.128021, 0.936245];
const LMS_TO_LINEAR = [2.85847, -1.62879, -0.024891, -0.210182, 1.1582, 0.000324281, -0.041812, -0.118169, 1.06867];
const D65_X = 0.31271;
const DAYLIGHT_4000K_X_OFFSET = 0.382343625 - D65_X;
// The reference white is linear RGB (1, 1, 1) in the same LMS basis as the pixels.
const d65Lms = new Vector3(
  LINEAR_TO_LMS[0] + LINEAR_TO_LMS[1] + LINEAR_TO_LMS[2],
  LINEAR_TO_LMS[3] + LINEAR_TO_LMS[4] + LINEAR_TO_LMS[5],
  LINEAR_TO_LMS[6] + LINEAR_TO_LMS[7] + LINEAR_TO_LMS[8]
);
const balance = new Vector3();

/** @internal Computes the LMS gains that adapt the selected white point to D65. */
export function computeWhiteBalanceGains(temperature: number, tint: number, out: Vector3): Vector3 {
  const x = D65_X - temperature * (temperature < 0 ? DAYLIGHT_4000K_X_OFFSET : 0.066);
  const daylightY = 2.87 * x - 3 * x * x - 0.27509507;
  ciexyToLms(x, daylightY + tint * 0.066, out);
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
  // XYZ is normalized to unit luminance (Y = 1).
  const X = x / y;
  const Z = (1 - x - y) / y;
  return out.set(0.7328 * X + 0.4296 - 0.1624 * Z, -0.7036 * X + 1.6975 + 0.0061 * Z, 0.003 * X + 0.0136 + 0.9834 * Z);
}
