import { expect, it } from "vitest";
import {
  BILLBOARD_ATLAS_AXIS,
  BILLBOARD_VERTICAL_VIEWS,
  BILLBOARD_VIEWS,
  billboardCardGeometry,
  billboardDirection
} from "../../demos/tree-billboard/BillboardViews";

it("submits eight outward upright faces and one upward horizontal face", () => {
  const { positions, frames, indices } = billboardCardGeometry(12);
  expect(positions).toHaveLength(36);
  expect(indices).toHaveLength(54);
  expect(new Set(frames).size).toBe(BILLBOARD_VIEWS);
  expect(BILLBOARD_ATLAS_AXIS ** 2).toBe(BILLBOARD_VIEWS);
  for (let face = 0; face < BILLBOARD_VIEWS; face++) {
    const expectedNormal = billboardDirection(face);
    expect(expectedNormal[1]).toBe(face === BILLBOARD_VERTICAL_VIEWS ? 1 : 0);
    for (let triangle = 0; triangle < 2; triangle++) {
      const [a, b, c] = indices.slice(face * 6 + triangle * 3, face * 6 + triangle * 3 + 3).map((i) => {
        expect(frames[i]).toBe(face);
        return positions[i];
      });
      const u = b.map((v, axis) => v - a[axis]);
      const v = c.map((n, axis) => n - a[axis]);
      const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      normal.forEach((n, axis) => expect(n / Math.hypot(...normal)).toBeCloseTo(expectedNormal[axis], 12));
    }
  }
});

it("maps the top capture's screen-right -X and screen-up +Z without a mirrored canopy", () => {
  const { positions, uvs } = billboardCardGeometry(12);
  positions.slice(32).forEach(([x, y, z], index) => {
    const [u, v] = uvs[32 + index];
    expect(x).toBe((0.5 - u) * 12);
    expect(y).toBe(0);
    expect(z).toBe((0.5 - v) * 12);
  });
});
