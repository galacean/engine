export const BILLBOARD_VERTICAL_VIEWS = 8;
export const BILLBOARD_VIEWS = BILLBOARD_VERTICAL_VIEWS + 1;
export const BILLBOARD_ATLAS_AXIS = 3;
export type BillboardDirection = readonly [number, number, number];

export function billboardDirection(view: number): BillboardDirection {
  if (view === BILLBOARD_VERTICAL_VIEWS) return [0, 1, 0];
  const angle = (view * Math.PI * 2) / BILLBOARD_VERTICAL_VIEWS;
  return [Math.sin(angle), 0, Math.cos(angle)];
}

/** Nearest of eight horizon views and zenith; below the tree uses a horizon view. */
export function billboardView([x, y, z]: BillboardDirection): number {
  const side =
    (Math.round((Math.atan2(x, z) * BILLBOARD_VERTICAL_VIEWS) / (Math.PI * 2)) + BILLBOARD_VERTICAL_VIEWS) %
    BILLBOARD_VERTICAL_VIEWS;
  const [nx, , nz] = billboardDirection(side);
  return y > x * nx + z * nz ? BILLBOARD_VERTICAL_VIEWS : side;
}
