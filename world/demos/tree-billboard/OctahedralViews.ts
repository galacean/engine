/** Half-grid upper-hemisphere captures. Odd grids round the image budget up. */
export const OCTAHEDRAL_AXIS = 7;
export const OCTAHEDRAL_GRID_SIZES = [4, 5, 6, 7, 8, 9] as const;
export function octahedralGridSize(value = OCTAHEDRAL_AXIS): number {
  if (!Number.isInteger(value) || value < 4 || value > 9) throw new RangeError("Octahedral grid must be 4–9.");
  return value;
}
export type Direction = readonly [number, number, number];
export type ViewWeight = readonly [x: number, y: number, weight: number];

export function octahedralLayout(axis = OCTAHEDRAL_AXIS) {
  return { columns: axis, rows: Math.ceil(axis / 2), views: Math.ceil((axis * axis) / 2) };
}

/** Keep alternating lattice points, then pack their images without empty rows. */
export function isCaptureView(x: number, y: number, axis = OCTAHEDRAL_AXIS): boolean {
  return x >= 0 && y >= 0 && x < axis && y < axis && (x + y) % 2 === 0;
}

export function captureTile(x: number, y: number, axis = OCTAHEDRAL_AXIS): readonly [number, number] {
  const index = Math.floor((y * axis + x) / 2);
  return [index % axis, Math.floor(index / axis)];
}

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

/** Interpolate only captured vertices of the rotated, half-density lattice. */
export function neighboringViews([x, y, z]: Direction, axis = OCTAHEDRAL_AXIS): readonly ViewWeight[] {
  // Below the capture hemisphere, keep the azimuth and use horizon views.
  const length = Math.abs(x) + Math.max(0, y) + Math.abs(z);
  const u = length > 0 ? (x - z) / length : 0;
  const v = length > 0 ? (x + z) / length : 0;
  const gx = (u * 0.5 + 0.5) * (axis - 1);
  const gy = (v * 0.5 + 0.5) * (axis - 1);
  const limit = Math.floor((axis - 1) / 2);
  const sx = (gx + gy) / 2;
  // Even grids omit two corner samples. Interpolate their adjacent horizon views.
  const sy = Math.max(-limit, Math.min(limit, (gy - gx) / 2));
  const iy = Math.max(-limit, Math.min(limit - 1, Math.floor(sy)));
  const edge = Math.max(iy, -iy - 1);
  const ix = Math.max(edge, Math.min(axis - 2 - edge, Math.floor(sx)));
  const fx = sx - ix;
  const fy = sy - iy;
  const a = [ix - iy, ix + iy] as const;
  const b = [a[0] + 1, a[1] + 1] as const;
  const c = [a[0] - 1, a[1] + 1] as const;
  const d = [a[0], a[1] + 2] as const;
  const lower = (): ViewWeight[] => [
    [...a, 1 - fx - fy],
    [...b, fx],
    [...c, fy]
  ];
  const upper = (): ViewWeight[] => [
    [...b, 1 - fy],
    [...c, 1 - fx],
    [...d, fx + fy - 1]
  ];
  const right = (): ViewWeight[] => [
    [...a, 1 - fx],
    [...b, fx - fy],
    [...d, fy]
  ];
  const left = (): ViewWeight[] => [
    [...a, 1 - fy],
    [...c, fy - fx],
    [...d, fx]
  ];
  // Boundary triangles must not reference an uncaptured cell, even at zero weight.
  if (!isCaptureView(...a, axis)) return upper();
  if (!isCaptureView(...d, axis)) return lower();
  if (!isCaptureView(...b, axis)) return left();
  if (!isCaptureView(...c, axis)) return right();
  if (ix < (axis - 1) / 2 === iy < 0) return fx + fy <= 1 ? lower() : upper();
  return fx >= fy ? right() : left();
}
