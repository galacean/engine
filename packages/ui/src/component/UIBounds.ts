import { BoundingBox, Matrix, Ray, Vector2, Vector3, Vector4 } from "@galacean/engine";

const vertex = new Vector4();
const axisX = new Vector3();
const axisY = new Vector3();
const normal = new Vector3();
const offset = new Vector3();

/** Intersect using only the world XY basis so a flattened Z scale still supports picking. */
export function intersectRayXYBasis(
  ray: Ray,
  world: Matrix,
  outLocal: Vector3,
  parallelTolerance: number
): number | null {
  const e = world.elements;
  axisX.set(e[0], e[1], e[2]);
  axisY.set(e[4], e[5], e[6]);
  Vector3.cross(axisX, axisY, normal);
  const det = normal.lengthSquared();
  const denominator = Vector3.dot(ray.direction, normal);
  if (!(det > 0) || denominator * denominator <= parallelTolerance * ray.direction.lengthSquared() * det) return null;

  offset.set(ray.origin.x - e[12], ray.origin.y - e[13], ray.origin.z - e[14]);
  const t = -Vector3.dot(offset, normal) / denominator;
  const d = ray.direction;
  offset.set(offset.x + t * d.x, offset.y + t * d.y, offset.z + t * d.z);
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
  outNormal: Vector3,
  vp?: Matrix
): number | null {
  const t = intersectRayXYBasis(ray, world, outLocal, 0);
  if (t === null) return null;
  if (vp) {
    Vector3.transformToVec4(ray.getPoint(t, offset), vp, vertex);
    if (!(vertex.w > 0 && Math.abs(vertex.z) <= vertex.w)) return null;
  } else if (!(t >= minDistance && t <= maxDistance)) {
    return null;
  }
  const e = world.elements;
  const sign = normal.x * e[8] + normal.y * e[9] + normal.z * e[10] < 0 ? 1 : -1;
  Vector3.scale(normal, sign / normal.length(), outNormal);
  return t;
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
  let allOut = 7,
    anyOut = false;
  for (let i = 0; i < 8; i++) {
    vertex.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z, 1);
    Vector4.transform(vertex, vp, vertex);
    const { x, y, z, w } = vertex;
    const outCode = (w <= 0 ? 1 : 0) | (w + z < 0 ? 2 : 0) | (w - z < 0 ? 4 : 0);
    allOut &= outCode;
    if (outCode) {
      anyOut = true;
    } else if (!anyOut) {
      const nx = x / w,
        ny = y / w;
      out.set(Math.min(out.x, nx), Math.min(out.y, ny), Math.max(out.z, nx), Math.max(out.w, ny));
    }
  }
  if (allOut) out.set(Infinity, Infinity, -Infinity, -Infinity);
  else if (anyOut) out.set(-1, -1, 1, 1);
}
