import { BoundingBox, Entity, Matrix, Ray, Vector2, Vector3, Vector4 } from "@galacean/engine";

const vertices = Array.from({ length: 8 }, () => new Vector4());
const canvasMatrix = new Matrix();
const axisX = new Vector3();
const axisY = new Vector3();
const normal = new Vector3();
const offset = new Vector3();

function readBasis(world: Matrix): void {
  const e = world.elements;
  axisX.set(e[0], e[1], e[2]);
  axisY.set(e[4], e[5], e[6]);
  Vector3.cross(axisX, axisY, normal);
}

/** Intersect using only the world XY basis so a flattened Z scale still supports picking. */
export function intersectRayXYBasis(
  ray: Ray,
  world: Matrix,
  outLocal: Vector3,
  parallelTolerance: number
): number | null {
  const e = world.elements;
  readBasis(world);
  const det = normal.lengthSquared();
  const denominator = Vector3.dot(ray.direction, normal);
  if (!(det > 0) || denominator * denominator <= parallelTolerance * ray.direction.lengthSquared() * det) return null;

  offset.set(ray.origin.x - e[12], ray.origin.y - e[13], ray.origin.z - e[14]);
  const t = -Vector3.dot(offset, normal) / denominator;
  const d = ray.direction;
  offset.set(offset.x + t * d.x, offset.y + t * d.y, offset.z + t * d.z);
  // Invert the Gram matrix of the XY basis. Its determinant is |axisX × axisY|².
  const dx = Vector3.dot(axisX, offset);
  const dy = Vector3.dot(axisY, offset);
  const xy = Vector3.dot(axisX, axisY);
  outLocal.set((axisY.lengthSquared() * dx - xy * dy) / det, (axisX.lengthSquared() * dy - xy * dx) / det, 0);
  return t;
}

export function intersectRayXYPlane(
  ray: Ray,
  world: Matrix,
  minDistance: number,
  maxDistance: number,
  outLocal: Vector3,
  outNormal: Vector3
): number | null {
  const t = intersectRayXYBasis(ray, world, outLocal, 0);
  if (t === null || !(t >= minDistance && t <= maxDistance)) return null;
  const e = world.elements;
  // Match local forward (-Z) under reflections and use the XY winding when Z is flat.
  const sign = normal.x * e[8] + normal.y * e[9] + normal.z * e[10] < 0 ? 1 : -1;
  Vector3.scale(normal, sign / normal.length(), outNormal);
  return t;
}

/** Transform the original quad into canvas XY without inflating it to a world AABB first. */
export function toCanvasRect(entity: Entity, canvas: Entity, rect: Vector4): boolean {
  const matrix = canvasMatrix;
  matrix.identity();
  for (let node = entity; node !== canvas; node = node.parent!) {
    Matrix.multiply(node.transform.localMatrix, matrix, matrix);
  }
  const m = matrix.elements;
  if (m[2] !== 0 || m[6] !== 0 || m[14] !== 0) return false;
  const x = rect.x * m[0] + rect.y * m[4] + m[12];
  const y = rect.x * m[1] + rect.y * m[5] + m[13];
  const w = rect.z - rect.x,
    h = rect.w - rect.y;
  const dx = w * m[0],
    dy = w * m[1],
    ex = h * m[4],
    ey = h * m[5];
  rect.set(
    x + Math.min(0, dx) + Math.min(0, ex),
    y + Math.min(0, dy) + Math.min(0, ey),
    x + Math.max(0, dx) + Math.max(0, ex),
    y + Math.max(0, dy) + Math.max(0, ey)
  );
  return true;
}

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
