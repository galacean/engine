/** A packed upper hemisphere. Odd grids capture zenith; even grids interpolate it. */
export const OCTAHEDRAL_AXIS = 7;
export const OCTAHEDRAL_GRID_SIZES = [4, 5, 6, 7, 8, 9] as const;
export function octahedralGridSize(value = OCTAHEDRAL_AXIS): number {
  if (!Number.isInteger(value) || value < 4 || value > 9) throw new RangeError("Octahedral grid must be 4–9.");
  return value;
}
export type Direction = readonly [number, number, number];
export type ViewWeight = readonly [x: number, y: number, weight: number];

export function captureDirection(x: number, y: number, axis = OCTAHEDRAL_AXIS): Direction {
  const u = (2 * x) / (axis - 1) - 1;
  const v = (2 * y) / (axis - 1) - 1;
  // Rotate and shrink the square into the upper octahedron's diamond.
  const nx = (u + v) * 0.5;
  const nz = (v - u) * 0.5;
  const ny = 1 - Math.max(Math.abs(u), Math.abs(v));
  const length = Math.hypot(nx, ny, nz);
  return [nx / length, ny / length, nz / length];
}

/** Piecewise triangular interpolation follows the octahedron's face boundaries. */
export function neighboringViews([x, y, z]: Direction, axis = OCTAHEDRAL_AXIS): readonly ViewWeight[] {
  // Below the capture hemisphere, keep the azimuth and use horizon views.
  const length = Math.abs(x) + Math.max(0, y) + Math.abs(z);
  const u = length > 0 ? (x - z) / length : 0;
  const v = length > 0 ? (x + z) / length : 0;
  const gx = (u * 0.5 + 0.5) * (axis - 1);
  const gy = (v * 0.5 + 0.5) * (axis - 1);
  const ix = Math.min(axis - 2, Math.floor(gx));
  const iy = Math.min(axis - 2, Math.floor(gy));
  const fx = gx - ix;
  const fy = gy - iy;
  const middle = (axis - 1) / 2;
  // The hemisphere's face boundaries run along the two square diagonals.
  if (ix < middle !== iy < middle) {
    return fx + fy <= 1
      ? [
          [ix, iy, 1 - fx - fy],
          [ix + 1, iy, fx],
          [ix, iy + 1, fy]
        ]
      : [
          [ix + 1, iy + 1, fx + fy - 1],
          [ix, iy + 1, 1 - fx],
          [ix + 1, iy, 1 - fy]
        ];
  }
  return fx >= fy
    ? [
        [ix, iy, 1 - fx],
        [ix + 1, iy, fx - fy],
        [ix + 1, iy + 1, fy]
      ]
    : [
        [ix, iy, 1 - fy],
        [ix + 1, iy + 1, fx],
        [ix, iy + 1, fy - fx]
      ];
}
