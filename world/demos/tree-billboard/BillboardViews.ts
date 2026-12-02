export const BILLBOARD_VERTICAL_VIEWS = 8;
export const BILLBOARD_VIEWS = BILLBOARD_VERTICAL_VIEWS + 1;
export const BILLBOARD_ATLAS_AXIS = 3;
export type BillboardDirection = readonly [number, number, number];

export function billboardDirection(view: number): BillboardDirection {
  if (view === BILLBOARD_VERTICAL_VIEWS) return [0, 1, 0];
  const angle = (view * Math.PI * 2) / BILLBOARD_VERTICAL_VIEWS;
  return [Math.sin(angle), 0, Math.cos(angle)];
}

/** Eight upright faces (opposing faces share a plane) and one upward-facing card. */
export function billboardCardGeometry(side: number) {
  const positions: [number, number, number][] = [];
  const uvs: [number, number][] = [];
  const frames: number[] = [];
  const indices: number[] = [];
  const corners = [
    [0, 1],
    [1, 1],
    [1, 0],
    [0, 0]
  ] as const;
  for (let frame = 0; frame < BILLBOARD_VIEWS; frame++) {
    const [nx, , nz] = billboardDirection(frame);
    for (const [u, v] of corners) {
      const x = (u - 0.5) * side;
      const y = (0.5 - v) * side;
      // Top capture uses +Z as camera up: screen right is -X.
      positions.push(frame === BILLBOARD_VERTICAL_VIEWS ? [-x, 0, y] : [nz * x, y, -nx * x]);
      uvs.push([u, v]);
      frames.push(frame);
    }
    const offset = frame * 4;
    indices.push(...[0, 1, 2, 0, 2, 3].map((index) => index + offset));
  }
  return { positions, uvs, frames, indices };
}
