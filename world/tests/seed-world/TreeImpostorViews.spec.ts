import { describe, expect, it } from "vitest";
import {
  captureDirection,
  captureTile,
  isCaptureView,
  neighboringViews,
  OCTAHEDRAL_GRID_SIZES,
  octahedralGridSize,
  octahedralLayout,
  type Direction
} from "../../demos/tree-billboard/OctahedralViews";
import { mipmappedTextureBytes } from "../../demos/tree-billboard/TextureMemory";

function direction(heading: number, elevation: number): Direction {
  const az = (heading * Math.PI) / 180;
  const el = (elevation * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
}

describe.each([
  [4, 8],
  [5, 13],
  [6, 18],
  [7, 25],
  [8, 32],
  [9, 41]
])("%i-wide hemisphere with %i captured images", (axis, count) => {
  it("captures the requested half-grid budget with no lower-hemisphere or duplicate views", () => {
    const captures: Direction[] = [];
    const tiles: number[] = [];
    const { columns, rows, views } = octahedralLayout(axis);
    for (let y = 0; y < axis; y++) {
      for (let x = 0; x < axis; x++) {
        if (!isCaptureView(x, y, axis)) continue;
        captures.push(captureDirection(x, y, axis));
        const [column, row] = captureTile(x, y, axis);
        expect(column).toBeLessThan(columns);
        expect(row).toBeLessThan(rows);
        tiles.push(row * columns + column);
      }
    }
    expect(captures).toHaveLength(count);
    expect(views).toBe(count);
    expect(tiles).toEqual(Array.from({ length: count }, (_, i) => i));
    expect(columns * rows).toBeLessThan(axis * axis);
    expect(captures.every((d) => d[1] >= 0 && Math.abs(Math.hypot(...d) - 1) < 1e-12)).toBe(true);
    expect(new Set(captures.map((d) => d.map((v) => v.toFixed(9)).join(","))).size).toBe(count);
    expect(captures.filter((d) => d[1] === 0)).toHaveLength(2 * (axis - 1));
    if (axis % 2) expect(captureDirection((axis - 1) / 2, (axis - 1) / 2, axis)).toEqual([0, 1, 0]);
    else expect(captures.every((d) => d[1] < 1)).toBe(true);
  });

  it("reconstructs directions across the hemisphere with valid three-view weights", () => {
    let maximumError = 0;
    for (let elevation = 0; elevation <= 90; elevation++) {
      for (let heading = 0; heading <= 360; heading++) {
        const expected = direction(heading, elevation);
        const frames = neighboringViews(expected, axis);
        let total = 0;
        const projected = [0, 0, 0];
        for (const [x, y, weight] of frames) {
          if (!isCaptureView(x, y, axis) || weight < -1e-12) {
            throw new Error(`Invalid view at ${heading}, ${elevation}`);
          }
          total += weight;
          const d = captureDirection(x, y, axis);
          const l1 = Math.abs(d[0]) + d[1] + Math.abs(d[2]);
          for (let axis = 0; axis < 3; axis++) projected[axis] += (weight * d[axis]) / l1;
        }
        const length = Math.hypot(...projected);
        const expectedL1 = expected.reduce((sum, v) => sum + Math.abs(v), 0);
        const horizonLimit = (2 * Math.floor((axis - 1) / 2)) / (axis - 1);
        maximumError = Math.max(
          maximumError,
          Math.abs(total - 1),
          Math.abs(projected[0] - expected[0] / expectedL1),
          Math.abs(projected[2] - Math.max(-horizonLimit, Math.min(horizonLimit, expected[2] / expectedL1)))
        );
        // Odd grids include the zenith and every face crease. Even grids interpolate across them.
        if (axis % 2)
          maximumError = Math.max(
            maximumError,
            ...projected.map((v, component) => Math.abs(v / length - expected[component]))
          );
        if (!Number.isFinite(length) || length === 0) throw new Error("Invalid interpolated direction");
      }
    }
    expect(maximumError).toBeLessThan(1e-12);
  });

  it("uses the matching horizon views when the camera is below the tree center", () => {
    for (const elevation of [-0.01, -5, -15]) {
      for (let heading = 0; heading < 360; heading += 7) {
        const frames = neighboringViews(direction(heading, elevation), axis);
        const horizon = neighboringViews(direction(heading, 0), axis);
        for (const [x, y, weight] of frames) {
          expect(weight).toBeCloseTo(horizon.find(([hx, hy]) => x === hx && y === hy)?.[2] ?? 0, 12);
          if (weight > 1e-12) expect(captureDirection(x, y, axis)[1]).toBe(0);
        }
      }
    }
  });

  it("has no weight jump at the yaw seam or octahedron face boundaries", () => {
    const weights = (d: Direction) => {
      const result = new Array<number>(axis * axis).fill(0);
      for (const [x, y, weight] of neighboringViews(d, axis)) result[y * axis + x] += weight;
      return result;
    };
    for (const elevation of [0, 19, 45, 89]) {
      for (let heading = 0; heading <= 360; heading += 45) {
        const before = weights(direction(heading - 1e-6, elevation));
        const after = weights(direction(heading + 1e-6, elevation));
        expect(before.reduce((sum, v, i) => sum + Math.abs(v - after[i]), 0)).toBeLessThan(1e-6);
      }
    }
  });
});

it("counts actual mip dimensions for square, rectangular and odd-sized textures", () => {
  expect(mipmappedTextureBytes(1, 1, 4)).toBe(4);
  expect(mipmappedTextureBytes(2, 2, 4)).toBe(20);
  expect(mipmappedTextureBytes(4, 2, 4)).toBe(44);
  expect(mipmappedTextureBytes(7, 7, 8)).toBe(472);
  expect(mipmappedTextureBytes(896, 896, 12)).toBe(12844980);
});

it("rejects invalid grid sizes before allocating captures", () => {
  expect(octahedralGridSize()).toBe(7);
  for (const size of OCTAHEDRAL_GRID_SIZES) expect(octahedralGridSize(size)).toBe(size);
  for (const size of [0, 3, 4.5, 10, NaN, Infinity]) expect(() => octahedralGridSize(size)).toThrow(RangeError);
});
