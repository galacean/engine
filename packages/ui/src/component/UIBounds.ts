import { BoundingBox, Matrix, Vector2, Vector4 } from "@galacean/engine";

const vertices = Array.from({ length: 8 }, () => new Vector4());

export function includePoint(x: number, y: number, w: number, out: Vector4): void {
  if (w <= 0) return;
  x /= w;
  y /= w;
  out.set(Math.min(out.x, x), Math.min(out.y, y), Math.max(out.z, x), Math.max(out.w, y));
}

/** Clip an edge against w+z and w-z while its coordinates are still homogeneous. */
export function includeEdge(a: Vector4, b: Vector4, out: Vector4): void {
  let lo = 0,
    hi = 1;
  for (let sign = -1; sign <= 1; sign += 2) {
    const fa = a.w + sign * a.z,
      fb = b.w + sign * b.z;
    if (fa < 0 && fb < 0) return;
    if (fa < 0) lo = Math.max(lo, fa / (fa - fb));
    if (fb < 0) hi = Math.min(hi, fa / (fa - fb));
  }
  if (lo > hi) return;
  const dx = b.x - a.x,
    dy = b.y - a.y,
    dw = b.w - a.w;
  includePoint(a.x + lo * dx, a.y + lo * dy, a.w + lo * dw, out);
  includePoint(a.x + hi * dx, a.y + hi * dy, a.w + hi * dw, out);
}

/** Conservative receiver bounds in the same space as ResolvedUIMask.bounds. */
export function projectBounds(box: BoundingBox, vp: Matrix | null, out: Vector4, overlayOrigin?: Vector2): void {
  const { min, max } = box;
  if (!vp) {
    const x = overlayOrigin?.x ?? 0,
      y = overlayOrigin?.y ?? 0;
    out.set(min.x - x, min.y - y, max.x - x, max.y - y);
    return;
  }
  out.set(Infinity, Infinity, -Infinity, -Infinity);
  let unclipped = true;
  for (let i = 0; i < 8; i++) {
    const p = vertices[i];
    p.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z, 1);
    Vector4.transform(p, vp, p);
    if (p.w > 0 && Math.abs(p.z) <= p.w) includePoint(p.x, p.y, p.w, out);
    else unclipped = false;
  }
  if (unclipped) return;
  for (let i = 0; i < 8; i++) {
    for (let axis = 1; axis <= 4; axis *= 2) {
      if (!(i & axis)) includeEdge(vertices[i], vertices[i | axis], out);
    }
  }
}
