import {
  BoundingBox,
  Entity,
  Matrix,
  Matrix3x3,
  Ray,
  Texture2D,
  type Vector2,
  Vector3,
  Vector4
} from "@galacean/engine";
import { UIMaskMode } from "../../enums/UIMaskMode";
import type { UIMask } from "../advanced/UIMask";
import type { UITransform } from "../UITransform";
import { SpriteMaskShape } from "./SpriteMaskShape";

const epsilon = 1e-12;
const localRect = new Vector4();
const clipMatrix = new Matrix();
const homography = new Matrix3x3();
const axisX = new Vector3();
const axisY = new Vector3();
const normal = new Vector3();
const offset = new Vector3();
const clipPoint = new Vector4();

function readBasis(world: Matrix): void {
  const e = world.elements;
  axisX.set(e[0], e[1], e[2]);
  axisY.set(e[4], e[5], e[6]);
  Vector3.cross(axisX, axisY, normal);
}

// Intersect using only the world XY basis so a flattened Z scale still supports picking.
function intersectBasis(ray: Ray, world: Matrix, outLocal: Vector3, parallelTolerance: number): number | null {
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
  const t = intersectBasis(ray, world, outLocal, 0);
  if (t === null || !(t >= minDistance && t <= maxDistance)) return null;
  const e = world.elements;
  // Match local forward (-Z) under reflections and use the XY winding when Z is flat.
  const sign = normal.x * e[8] + normal.y * e[9] + normal.z * e[10] < 0 ? 1 : -1;
  Vector3.scale(normal, sign / normal.length(), outNormal);
  return t;
}

const vertices = Array.from({ length: 8 }, () => new Vector4());

function getLocalRect(mask: UIMask, out: Vector4): boolean {
  const { size, pivot } = mask.entity.transform as UITransform;
  const shape = mask.shape;
  let left = 0,
    bottom = 0,
    right = 1,
    top = 1;
  if (shape instanceof SpriteMaskShape) {
    if (!shape.sprite?.texture) return false;
    const positions = shape.sprite._getPositions();
    left = positions[0].x;
    bottom = positions[0].y;
    right = positions[3].x;
    top = positions[3].y;
  }
  out.set((left - pivot.x) * size.x, (bottom - pivot.y) * size.y, (right - pivot.x) * size.x, (top - pivot.y) * size.y);
  return out.x < out.z && out.y < out.w;
}

/** Transform the original quad into canvas XY without inflating it to a world AABB first. */
export function toCanvasRect(entity: Entity, canvas: Entity, rect: Vector4): boolean {
  const matrix = clipMatrix;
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

export function maskCanvasRect(mask: UIMask, canvas: Entity, out: Vector4): boolean {
  return getLocalRect(mask, out) && toCanvasRect(mask.entity, canvas, out);
}

/** Raw shape coverage for picking. The receiver's hit point never sets the mask depth. */
export function containsMaskPoint(
  mask: UIMask,
  ray: Ray,
  overlay: boolean,
  maxDistance: number,
  vp?: Matrix,
  overlayOrigin?: Vector2
): boolean {
  if (!getLocalRect(mask, localRect)) return false;
  const world = mask.entity.transform.worldMatrix;
  let u: number, v: number;
  if (overlay) {
    readBasis(world);
    if (normal.z === 0) return false;
    const e = world.elements;
    const dx = ray.origin.x - e[12];
    const dy = ray.origin.y - e[13];
    u = (dx * axisY.y - dy * axisY.x) / normal.z;
    v = (axisX.x * dy - axisX.y * dx) / normal.z;
  } else {
    const t = intersectBasis(ray, world, offset, epsilon * epsilon);
    if (t === null) return false;
    u = offset.x;
    v = offset.y;
    if (vp) {
      Vector3.transformToVec4(ray.getPoint(t, offset), vp, clipPoint);
      if (clipPoint.w <= 0 || Math.abs(clipPoint.z) > clipPoint.w) return false;
    } else if (t < 0 || t > maxDistance) {
      return false;
    }
  }
  // Invert the projected XY basis at the hit. Its inverse rows are the gradients of local U and V.
  if (vp) Matrix.multiply(vp, world, clipMatrix);
  const m = (vp ? clipMatrix : world).elements;
  const w = vp ? clipPoint.w : 1;
  const x = vp ? clipPoint.x / w : ray.origin.x - (overlayOrigin?.x ?? 0);
  const y = vp ? clipPoint.y / w : ray.origin.y - (overlayOrigin?.y ?? 0);
  const ax = m[0] - x * m[3],
    ay = m[1] - y * m[3];
  const bx = m[4] - x * m[7],
    by = m[5] - y * m[7];
  const det = ax * by - ay * bx;
  if (det === 0) {
    // A direct 3D ray can hit a vertical mask without supplying a camera projection.
    return !vp && !overlay && u >= localRect.x && u < localRect.z && v >= localRect.y && v < localRect.w;
  }
  const scale = w / det;
  const tolX = overlay ? 1 / 1024 : (1 + Math.abs(x)) * 4.7683716e-7;
  const tolY = overlay ? 1 / 1024 : (1 + Math.abs(y)) * 4.7683716e-7;
  return (
    insideInterval(u, localRect.x, localRect.z, by * scale, -bx * scale, tolX, tolY, overlay) &&
    insideInterval(v, localRect.y, localRect.w, -ay * scale, ax * scale, tolX, tolY, overlay)
  );
}

// Same sample-space roundoff and inward-normal tie-break as MaskClip.glsl.
function insideInterval(
  value: number,
  low: number,
  high: number,
  gx: number,
  gy: number,
  tolX: number,
  tolY: number,
  overlay: boolean
): boolean {
  const tol = Math.abs(gx) * tolX + Math.abs(gy) * tolY;
  const ownsLow = Math.abs(gx) > 1e-7 * Math.abs(gy) ? gx > 0 : overlay ? gy > 0 : gy < 0;
  return ownsLow ? value >= low - tol && value < high - tol : value > low + tol && value <= high + tol;
}

function includePoint(x: number, y: number, w: number, out: Vector4): void {
  if (w <= 0) return;
  x /= w;
  y /= w;
  out.set(Math.min(out.x, x), Math.min(out.y, y), Math.max(out.z, x), Math.max(out.w, y));
}

/** Clip an edge against w+z and w-z while its coordinates are still homogeneous. */
function includeEdge(a: Vector4, b: Vector4, out: Vector4): void {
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

/** Conservative receiver bounds in the same space as MaskPlane.bounds. */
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

/** Resolved once for each ancestor and view. Unit XY spans the unshrunk effective quad. */
export class MaskPlane {
  readonly world = new Matrix();
  readonly inverse = new Matrix();
  readonly bounds = new Vector4();
  readonly uv = new Vector4();
  readonly sampling = new Vector4();
  readonly corners = Array.from({ length: 4 }, () => new Vector4());
  outside = false;
  texture: Texture2D | null = null;
  rectangular = false;

  resolve(mask: UIMask, vp: Matrix | null, aspect: number, overlayOrigin?: Vector2): boolean {
    this.outside = mask.mode === UIMaskMode.VisibleOutside;
    const shape = mask.shape;
    this.texture = shape instanceof SpriteMaskShape ? (shape.sprite?.texture ?? null) : null;
    if (!getLocalRect(mask, localRect)) return false;
    if (shape instanceof SpriteMaskShape) {
      if (!this.texture) return false;
      const uv = shape.sprite!._getUVs();
      this.uv.set(uv[0].x, uv[0].y, uv[3].x, uv[3].y);
      this.sampling.set(0.5 / this.texture.width, 0.5 / this.texture.height, shape.alphaThreshold, 0);
    }
    const w = mask.entity.transform.worldMatrix;
    // Map the normalized effective quad to local coordinates before applying the world transform.
    // prettier-ignore
    this.world.set(
      localRect.z - localRect.x, 0, 0, 0,
      0, localRect.w - localRect.y, 0, 0,
      0, 0, 1, 0,
      localRect.x, localRect.y, 0, 1
    );
    Matrix.multiply(w, this.world, this.world);
    if (!vp && overlayOrigin) {
      // Keep the stencil quad and shader inverse in canvas pixels. Subtract the origin before float32 rounding.
      const e = w.elements;
      this.world.elements[12] = e[12] - overlayOrigin.x + e[0] * localRect.x + e[4] * localRect.y;
      this.world.elements[13] = e[13] - overlayOrigin.y + e[1] * localRect.x + e[5] * localRect.y;
    }
    const projected = vp ? clipMatrix : this.world;
    if (vp) Matrix.multiply(vp, this.world, projected);
    const m = projected.elements;
    // Select the clip X, Y and W rows of the planar transform, in column-major order.
    homography.set(m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]);
    const determinant = homography.determinant();
    // Compare against the Hadamard bound so changing homogeneous or world units preserves coverage.
    const columnScale = Math.hypot(m[0], m[1], m[3]) * Math.hypot(m[4], m[5], m[7]) * Math.hypot(m[12], m[13], m[15]);
    if (!(Math.abs(determinant) > epsilon * columnScale)) return false;
    Matrix3x3.invert(homography, homography);
    const inverse = homography.elements;
    const packed = this.inverse.elements;
    for (let col = 0; col < 3; col++) {
      const x = inverse[3 * col],
        y = inverse[3 * col + 1],
        w = inverse[3 * col + 2];
      packed[4 * col] = x;
      packed[4 * col + 1] = y;
      packed[4 * col + 2] = w;
      packed[4 * col + 3] = vp ? m[2] * x + m[6] * y + m[14] * w : 0;
    }

    if (!packed.every(Number.isFinite)) return false;

    const points = this.corners;
    this.bounds.set(Infinity, Infinity, -Infinity, -Infinity);
    let unclipped = true;
    for (let i = 0; i < 4; i++) {
      const p = points[i];
      p.set(i & 1, i >> 1, 0, 1);
      Vector4.transform(p, projected, p);
      if (!vp) p.z = 0;
      unclipped &&= p.w > 0 && Math.abs(p.z) <= p.w;
    }
    if (unclipped) {
      for (const p of points) includePoint(p.x, p.y, p.w, this.bounds);
    } else {
      includeEdge(points[0], points[1], this.bounds);
      includeEdge(points[1], points[3], this.bounds);
      includeEdge(points[3], points[2], this.bounds);
      includeEdge(points[2], points[0], this.bounds);
    }
    // Under perspective, a projective quad with varying w cannot be an affine rectangle.
    const dot = m[0] * m[4] * aspect * aspect + m[1] * m[5];
    const lengthProduct = Math.hypot(m[0] * aspect, m[1]) * Math.hypot(m[4] * aspect, m[5]);
    this.rectangular = unclipped && m[3] === 0 && m[7] === 0 && Math.abs(dot) <= 1e-7 * lengthProduct;
    return this.bounds.x <= this.bounds.z && this.bounds.y <= this.bounds.w;
  }
}
