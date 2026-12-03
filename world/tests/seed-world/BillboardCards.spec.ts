import { expect, it } from "vitest";
import {
  BILLBOARD_ATLAS_AXIS,
  BILLBOARD_VERTICAL_VIEWS,
  BILLBOARD_VIEWS,
  billboardDirection,
  billboardView
} from "../../demos/tree-billboard/BillboardViews";

it("stores eight unique side views and one top view in a 3 × 3 atlas", () => {
  const directions = Array.from({ length: BILLBOARD_VIEWS }, (_, view) => billboardDirection(view));
  expect(directions).toHaveLength(9);
  expect(BILLBOARD_ATLAS_AXIS ** 2).toBe(9);
  expect(new Set(directions.map((d) => d.join(","))).size).toBe(9);
  for (const [view, direction] of directions.entries()) {
    expect(Math.hypot(...direction)).toBeCloseTo(1, 12);
    expect(billboardView(direction)).toBe(view);
  }
  expect(directions[BILLBOARD_VERTICAL_VIEWS]).toEqual([0, 1, 0]);
});

it("selects the nearest capture around the yaw seam, above and below the tree", () => {
  for (let degrees = -360; degrees <= 360; degrees += 7) {
    for (let elevation = -30; elevation <= 90; elevation += 10) {
      const azimuth = (degrees * Math.PI) / 180,
        tilt = (elevation * Math.PI) / 180;
      const direction = [
        Math.sin(azimuth) * Math.cos(tilt),
        Math.sin(tilt),
        Math.cos(azimuth) * Math.cos(tilt)
      ] as const;
      const scores = Array.from({ length: BILLBOARD_VIEWS }, (_, view) =>
        billboardDirection(view).reduce((sum, v, i) => sum + v * direction[i], 0)
      );
      expect(scores[billboardView(direction)]).toBeCloseTo(Math.max(...scores), 12);
    }
  }
});
