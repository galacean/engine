import { Entity, Matrix, Ray, Vector2, Vector3, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import type { UIMask } from "../UIMask";
import { intersectRayXYBasis, toCanvasRect } from "../../UIBounds";
import { getMaskLocalRect, ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskRenderData } from "./UIMaskClipMode";
import { UIShaderMaskHandler } from "./UIShaderMaskHandler";

const epsilon = 1e-12;
const pickLocalRect = new Vector4();
const pickClipMatrix = new Matrix();
const pickOffset = new Vector3();
const pickClipPoint = new Vector4();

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

/** Raw shape coverage for picking. The receiver's hit point never sets the mask depth. */
function containsMaskPoint(
  mask: UIMask,
  ray: Ray,
  overlay: boolean,
  maxDistance: number,
  vp?: Matrix,
  overlayOrigin?: Vector2
): boolean {
  if (!getMaskLocalRect(mask, pickLocalRect)) return false;
  const world = mask.entity.transform.worldMatrix;
  let u: number, v: number;
  if (overlay) {
    const e = world.elements;
    const nz = e[0] * e[5] - e[1] * e[4];
    if (nz === 0) return false;
    const dx = ray.origin.x - e[12];
    const dy = ray.origin.y - e[13];
    u = (dx * e[5] - dy * e[4]) / nz;
    v = (e[0] * dy - e[1] * dx) / nz;
  } else {
    const t = intersectRayXYBasis(ray, world, pickOffset, epsilon * epsilon);
    if (t === null) return false;
    u = pickOffset.x;
    v = pickOffset.y;
    if (vp) {
      Vector3.transformToVec4(ray.getPoint(t, pickOffset), vp, pickClipPoint);
      if (pickClipPoint.w <= 0 || Math.abs(pickClipPoint.z) > pickClipPoint.w) return false;
    } else if (t < 0 || t > maxDistance) {
      return false;
    }
  }
  // Invert the projected XY basis at the hit. Its inverse rows are the gradients of local U and V.
  if (vp) Matrix.multiply(vp, world, pickClipMatrix);
  const m = (vp ? pickClipMatrix : world).elements;
  const w = vp ? pickClipPoint.w : 1;
  const x = vp ? pickClipPoint.x / w : ray.origin.x - (overlayOrigin?.x ?? 0);
  const y = vp ? pickClipPoint.y / w : ray.origin.y - (overlayOrigin?.y ?? 0);
  const ax = m[0] - x * m[3],
    ay = m[1] - y * m[3];
  const bx = m[4] - x * m[7],
    by = m[5] - y * m[7];
  const det = ax * by - ay * bx;
  if (det === 0) {
    // A direct 3D ray can hit a vertical mask without supplying a camera projection.
    return (
      !vp && !overlay && u >= pickLocalRect.x && u < pickLocalRect.z && v >= pickLocalRect.y && v < pickLocalRect.w
    );
  }
  const scale = w / det;
  const tolX = overlay ? 1 / 1024 : (1 + Math.abs(x)) * 4.7683716e-7;
  const tolY = overlay ? 1 / 1024 : (1 + Math.abs(y)) * 4.7683716e-7;
  return (
    insideInterval(u, pickLocalRect.x, pickLocalRect.z, by * scale, -bx * scale, tolX, tolY, overlay) &&
    insideInterval(v, pickLocalRect.y, pickLocalRect.w, -ay * scale, ax * scale, tolX, tolY, overlay)
  );
}

export class UIMaskChain {
  private static _pickVersion = -1;
  private static _nextId = 0;
  static readonly empty = new UIMaskChain(null);
  readonly depth: number;
  // Draws with this mask chain share the resolved clip for the current view.
  readonly renderData = new UIMaskRenderData(UIMaskChain._nextId++);
  readonly insideBounds = new Vector4(-Infinity, -Infinity, Infinity, Infinity);
  culledEnd = 0;
  /** Exclusive renderer index after this branch in the canvas traversal. */
  subtreeEnd = 0;
  private readonly _plane = new ResolvedUIMask();
  private _planeVersion = -1;
  private _validPlane = false;
  private _version = -1;
  private _canvasVersion = -1;
  private _coplanar = false;
  private readonly _canvasBounds = new Vector4();
  private static readonly _maskRect = new Vector4();

  constructor(
    readonly parent: UIMaskChain | null,
    private readonly _mask?: UIMask
  ) {
    this.depth = parent ? parent.depth + 1 : 0;
  }

  resolve(vp: Matrix | null, aspect: number, version: number, overlayOrigin?: Vector2): void {
    if (this === UIMaskChain.empty || this._version === version) return;
    this._version = version;
    const bounds = this.insideBounds;
    bounds.set(-Infinity, -Infinity, Infinity, Infinity);
    const clip = this.renderData;
    const planes = clip.planes;
    planes.length = 0;
    this.culledEnd = 0;
    const ancestors = traversal;
    const activeAncestors = planeAncestors;
    for (let chain: UIMaskChain = this; chain.parent; chain = chain.parent) ancestors.push(chain);
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const ancestor = ancestors[i];
      const plane = ancestor._plane;
      if (ancestor._planeVersion !== version) {
        ancestor._validPlane = plane.resolve(ancestor._mask!, vp, aspect, overlayOrigin);
        ancestor._planeVersion = version;
      }
      if (!ancestor._validPlane) {
        if (plane.outside) continue;
        bounds.set(Infinity, Infinity, -Infinity, -Infinity);
        this.culledEnd = ancestor.subtreeEnd;
        break;
      }
      planes.push(plane);
      activeAncestors.push(ancestor);
      if (!plane.outside) this._intersectInside(plane);
      if (bounds.x >= bounds.z || bounds.y >= bounds.w) {
        bounds.set(Infinity, Infinity, -Infinity, -Infinity);
        this.culledEnd = ancestor.subtreeEnd;
        break;
      }
    }
    const emptyIndex = UIShaderMaskHandler.updateRenderData(clip, bounds);
    if (emptyIndex >= 0) this.culledEnd = activeAncestors[emptyIndex].subtreeEnd;
    ancestors.length = 0;
    activeAncestors.length = 0;
  }

  private _intersectInside(plane: ResolvedUIMask): void {
    const b = plane.bounds;
    const bounds = this.insideBounds;
    bounds.set(Math.max(bounds.x, b.x), Math.max(bounds.y, b.y), Math.min(bounds.z, b.z), Math.min(bounds.w, b.w));
  }

  isCoplanar(canvas: Matrix, receiver: Matrix): boolean {
    const c = canvas.elements;
    const nx = c[1] * c[6] - c[2] * c[5],
      ny = c[2] * c[4] - c[0] * c[6],
      nz = c[0] * c[5] - c[1] * c[4];
    const onCanvas = (plane: Matrix) => {
      const e = plane.elements;
      return (
        nx * e[0] + ny * e[1] + nz * e[2] === 0 &&
        nx * e[4] + ny * e[5] + nz * e[6] === 0 &&
        nx * (c[12] - e[12]) + ny * (c[13] - e[13]) + nz * (c[14] - e[14]) === 0
      );
    };
    return (
      this.renderData.planes.length > 0 &&
      (nx !== 0 || ny !== 0 || nz !== 0) &&
      onCanvas(receiver) &&
      this.renderData.planes.every((plane) => plane.outside || onCanvas(plane.world))
    );
  }

  /** Intersect with Inside ancestors in the same plane as the canvas and receiver. */
  clipCanvasRect(canvas: Entity, bounds: Vector4): boolean {
    if (this === UIMaskChain.empty) return true;
    const clip = this._canvasBounds;
    if (this._canvasVersion !== this._version) {
      this._canvasVersion = this._version;
      this._coplanar = true;
      clip.set(-Infinity, -Infinity, Infinity, Infinity);
      const rect = UIMaskChain._maskRect;
      for (let chain: UIMaskChain = this; chain.parent; chain = chain.parent) {
        const mask = chain._mask!;
        if (mask.mode === UIMaskMode.VisibleOutside) continue;
        if (!(getMaskLocalRect(mask, rect) && toCanvasRect(mask.entity, canvas, rect))) {
          this._coplanar = false;
          break;
        }
        clip.set(
          Math.max(clip.x, rect.x),
          Math.max(clip.y, rect.y),
          Math.min(clip.z, rect.z),
          Math.min(clip.w, rect.w)
        );
      }
    }
    if (!this._coplanar) return false;
    bounds.set(
      Math.max(bounds.x, clip.x),
      Math.max(bounds.y, clip.y),
      Math.min(bounds.z, clip.z),
      Math.min(bounds.w, clip.w)
    );
    return true;
  }

  resolveForPicking(vp: Matrix | undefined, aspect: number, overlayOrigin?: Vector2): void {
    // Input may run before the canvas has prepared this view for rendering.
    this.resolve(vp ?? null, aspect, --UIMaskChain._pickVersion, overlayOrigin);
  }

  contains(ray: Ray, overlay: boolean, maxDistance: number, vp?: Matrix, overlayOrigin?: Vector2): boolean {
    for (let chain: UIMaskChain = this; chain.parent; chain = chain.parent) {
      const mask = chain._mask!;
      if (
        containsMaskPoint(mask, ray, overlay, maxDistance, vp, overlayOrigin) ===
        (mask.mode === UIMaskMode.VisibleOutside)
      )
        return false;
    }
    return true;
  }
}

const traversal: UIMaskChain[] = [];
const planeAncestors: UIMaskChain[] = [];
