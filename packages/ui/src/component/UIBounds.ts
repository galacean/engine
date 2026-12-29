import { BoundingBox, type BoundingFrustum, type Canvas, Matrix, Ray, Vector3, Vector4 } from "@galacean/engine";

const vertex = new Vector4();
const scissorPixels = new Vector4();
const axisX = new Vector3();
const axisY = new Vector3();
const normal = new Vector3();
const offset = new Vector3();

/** Intersect using only the world XY basis so a flattened Z scale still supports picking. */
function intersectRayXYBasis(ray: Ray, world: Matrix, outLocal: Vector3): number | null {
  const e = world.elements;
  axisX.set(e[0], e[1], e[2]);
  axisY.set(e[4], e[5], e[6]);
  Vector3.cross(axisX, axisY, normal);
  const det = normal.lengthSquared();
  const denominator = Vector3.dot(ray.direction, normal);
  if (!(det > 0) || denominator === 0) return null;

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
  outLocal: Vector3,
  outNormal: Vector3,
  vp: Matrix | null,
  outScreen: Vector4
): number | null {
  const t = intersectRayXYBasis(ray, world, outLocal);
  if (t === null) return null;
  if (vp) {
    Vector3.transformToVec4(ray.getPoint(t, offset), vp, outScreen);
    if (!(outScreen.w > 0 && Math.abs(outScreen.z) <= outScreen.w)) return null;
  }
  const e = world.elements;
  const sign = normal.x * e[8] + normal.y * e[9] + normal.z * e[10] < 0 ? 1 : -1;
  Vector3.scale(normal, sign / normal.length(), outNormal);
  return t;
}

/** A shared translation and independent nonzero XY scales preserve rectangle overlap. */
export function preservesWorldXYOverlap(vp: Matrix): boolean {
  const e = vp.elements;
  return (
    e[0] !== 0 &&
    e[5] !== 0 &&
    e[15] > 0 &&
    e[1] === 0 &&
    e[4] === 0 &&
    e[8] === 0 &&
    e[9] === 0 &&
    e[3] === 0 &&
    e[7] === 0 &&
    e[11] === 0
  );
}

/** A view with independent clip axes has six world-axis limits. Use the camera's normalized planes. */
export function getAxisAlignedFrustumBounds(frustum: BoundingFrustum, out: BoundingBox): BoundingBox {
  const { left, right, bottom, top, near, far } = frustum;
  const x1 = -left.distance / left.normal.x,
    x2 = -right.distance / right.normal.x;
  const y1 = -bottom.distance / bottom.normal.y,
    y2 = -top.distance / top.normal.y;
  const z1 = -near.distance / near.normal.z,
    z2 = -far.distance / far.normal.z;
  out.min.set(Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2));
  out.max.set(Math.max(x1, x2), Math.max(y1, y2), Math.max(z1, z2));
  return out;
}

/** All corners have nonpositive clip W when the corner furthest in its gradient does. */
export function isBehindEye(box: BoundingBox, vp: Matrix): boolean {
  const { min, max } = box;
  const e = vp.elements;
  const x = e[3] >= 0 ? max.x : min.x;
  const y = e[7] >= 0 ? max.y : min.y;
  const z = e[11] >= 0 ? max.z : min.z;
  return x * e[3] + y * e[7] + z * e[11] + e[15] <= 0;
}

/** Project a box or planar quad. Depth crossings conservatively cover the viewport. */
export function projectBox(box: BoundingBox, matrix: Matrix, clipDepth: boolean, out: Vector4): boolean {
  const { min, max } = box;
  const planar = min.z === max.z;
  const e = matrix.elements;
  // Opposite corners give the full bounds when X and Y project independently and clip Z and W are constant.
  if (planar && e[1] === 0 && e[4] === 0 && e[2] === 0 && e[6] === 0 && e[3] === 0 && e[7] === 0) {
    const w = min.z * e[11] + e[15];
    if (w > 0 && (!clipDepth || Math.abs(min.z * e[10] + e[14]) <= w)) {
      const x0 = (min.x * e[0] + min.z * e[8] + e[12]) / w;
      const y0 = (min.y * e[5] + min.z * e[9] + e[13]) / w;
      const x1 = (max.x * e[0] + min.z * e[8] + e[12]) / w;
      const y1 = (max.y * e[5] + min.z * e[9] + e[13]) / w;
      out.set(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
      return true;
    }
  }

  out.set(Infinity, Infinity, -Infinity, -Infinity);
  let allOut = 7,
    anyOut = 0;
  const count = planar ? 4 : 8;
  for (let i = 0; i < count; i++) {
    vertex.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z, 1);
    Vector4.transform(vertex, matrix, vertex);
    const { x, y, z, w } = vertex;
    const code = clipDepth ? (w <= 0 ? 1 : 0) | (w + z < 0 ? 2 : 0) | (w - z < 0 ? 4 : 0) : 0;
    allOut &= code;
    anyOut |= code;
    if (!anyOut)
      out.set(Math.min(out.x, x / w), Math.min(out.y, y / w), Math.max(out.z, x / w), Math.max(out.w, y / w));
  }
  if (allOut) out.set(Infinity, Infinity, -Infinity, -Infinity);
  else if (anyOut) out.set(-1, -1, 1, 1);
  return !anyOut;
}

/** Intersect a with b in place. Both store (left, bottom, right, top). */
export function intersectBounds(a: Vector4, b: Vector4): void {
  a.set(Math.max(a.x, b.x), Math.max(a.y, b.y), Math.min(a.z, b.z), Math.min(a.w, b.w));
}

/** Shared by Overlay scissor rounding and picking, in canvas pixels. */
export const overlayMaskEdgeTolerance = 1 / 1024;

/** NDC roundoff band for camera mask edges and pointer hits. */
export function cameraMaskEdgeTolerance(coordinate: number): number {
  return (1 + Math.abs(coordinate)) * 4.7683716e-7;
}

/** First pixel center on or beyond an NDC edge. Shared by Scissor and single-sample Stencil. */
function pixelEdge(edge: number, pixels: number): number {
  if (edge <= -1 || pixels === 0) return 0;
  if (edge >= 1) return pixels;
  const pixel = Math.floor((edge + 1) * 0.5 * pixels);
  const center = Math.fround((pixel + 0.5 - 0.5 * pixels) * Math.fround(2 / pixels));
  const tolerance = Math.fround(cameraMaskEdgeTolerance(center));
  return center >= Math.fround(Math.fround(edge) - tolerance) ? pixel : pixel + 1;
}

function overlayEdge(edge: number, scale: number, pixels: number): number {
  return Math.max(0, Math.min(pixels, Math.ceil((edge - overlayMaskEdgeTolerance) * scale - 0.5)));
}

/** Viewport-local pixel bounds (left, bottom, right, top) shared by sorting and drawing. */
export function getScissorBounds(
  rect: Vector4,
  width: number,
  height: number,
  overlay: Canvas | null,
  flipY: boolean,
  out: Vector4
): void {
  if (overlay) {
    // An external framebuffer can have a different resolution from the canvas.
    const sx = width / overlay.width;
    const sy = height / overlay.height;
    out.set(
      overlayEdge(rect.x, sx, width),
      overlayEdge(rect.y, sy, height),
      overlayEdge(rect.z, sx, width),
      overlayEdge(rect.w, sy, height)
    );
  } else {
    out.set(
      pixelEdge(rect.x, width),
      pixelEdge(flipY ? -rect.w : rect.y, height),
      pixelEdge(rect.z, width),
      pixelEdge(flipY ? -rect.y : rect.w, height)
    );
  }
}

/** Map whole pixels admitted by the scissor back to canvas coordinates or unflipped NDC. */
export function intersectScissorBounds(
  bounds: Vector4,
  rect: Vector4,
  width: number,
  height: number,
  overlay: Canvas | null,
  flipY: boolean
): void {
  if (width <= 0 || height <= 0) return;
  getScissorBounds(rect, width, height, overlay, flipY, scissorPixels);
  const { x, y, z, w } = scissorPixels;
  if (overlay) {
    const sx = overlay.width / width;
    const sy = overlay.height / height;
    scissorPixels.set(x * sx, y * sy, z * sx, w * sy);
  } else {
    const sx = 2 / width;
    const sy = 2 / height;
    scissorPixels.set(x * sx - 1, flipY ? 1 - w * sy : y * sy - 1, z * sx - 1, flipY ? 1 - y * sy : w * sy - 1);
  }
  intersectBounds(bounds, scissorPixels);
}

// Resolve points on a shared edge consistently, accounting for camera projection orientation.
export function insideMaskEdge(
  edge: number,
  gx: number,
  gy: number,
  tolX: number,
  tolY: number,
  flipY: boolean
): boolean {
  if (Math.abs(edge) > Math.abs(gx) * tolX + Math.abs(gy) * tolY) return edge > 0;
  return Math.abs(gx) > 1e-7 * Math.abs(gy) ? gx > 0 : flipY ? gy < 0 : gy > 0;
}

/** Bounds and conditioning of a well-scaled affine overlay. Borderline inputs use the full projection test. */
export function projectOverlayMask(m: Float32Array, out: Vector4): boolean {
  if (m[3] !== 0 || m[7] !== 0 || m[15] !== 1) return false;
  const a = m[0],
    b = m[1],
    c = m[4],
    d = m[5],
    x = m[12],
    y = m[13];
  const scale = Math.max(1, Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d), Math.abs(x), Math.abs(y));
  // Column norms are at most sqrt(2)*scale, sqrt(2)*scale, sqrt(3)*scale. This also bounds every cofactor.
  if (!(Math.abs(a * d - b * c) > 4e-12 * scale * scale * scale)) return false;
  out.set(
    Math.min(0, a) + Math.min(0, c) + x,
    Math.min(0, b) + Math.min(0, d) + y,
    Math.max(0, a) + Math.max(0, c) + x,
    Math.max(0, b) + Math.max(0, d) + y
  );
  return true;
}
