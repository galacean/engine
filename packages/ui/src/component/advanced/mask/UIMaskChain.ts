import { Matrix, Ray, Vector2, Vector3, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import type { UIMask } from "../UIMask";
import { intersectRayXYBasis } from "../../UIBounds";
import { getMaskLocalRect, ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskRenderData } from "./UIMaskClipMode";
import { UIMaskHandler } from "./UIMaskHandler";

const epsilon = 1e-12;
const pickLocalRect = new Vector4();
const pickOffset = new Vector3();
const pickClipPoint = new Vector4();
const traversal: UIMaskChain[] = [];

/** Raw shape coverage for picking. The receiver's hit point never sets the mask depth. */
function containsMaskPoint(mask: UIMask, ray: Ray, overlay: boolean, maxDistance: number, vp?: Matrix): boolean {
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
  return u >= pickLocalRect.x && u < pickLocalRect.z && v >= pickLocalRect.y && v < pickLocalRect.w;
}

export class UIMaskChain {
  private static _pickVersion = -1;
  private static _nextId = 0;
  static readonly empty = new UIMaskChain(null);
  readonly depth: number;
  readonly renderData = new UIMaskRenderData(UIMaskChain._nextId++);
  readonly insideBounds = new Vector4(-Infinity, -Infinity, Infinity, Infinity);
  culledEnd = 0;
  /** Exclusive renderer index after this branch in the canvas traversal. */
  subtreeEnd = 0;
  private readonly _plane = new ResolvedUIMask();
  private _planeVersion = -1;
  private _validPlane = false;
  private _version = -1;

  constructor(
    readonly parent: UIMaskChain | null,
    private readonly _mask?: UIMask
  ) {
    this.depth = parent ? parent.depth + 1 : 0;
  }

  // 【Mask】 step 04 · 遮罩链计算有效平面，同时准备剔除、排序和裁剪数据。
  // 【Mask】 Stencil 导读 03 · 把 A、B 转成当前视图的遮罩平面，保存在 renderData.planes。
  resolve(vp: Matrix | null, version: number, overlayOrigin?: Vector2): void {
    if (this === UIMaskChain.empty || this._version === version) return;
    this._version = version;
    const bounds = this.insideBounds;
    bounds.set(-Infinity, -Infinity, Infinity, Infinity);
    const clip = this.renderData;
    const planes = clip.planes;
    planes.length = 0;
    this.culledEnd = 0;
    for (let chain: UIMaskChain = this; chain.parent; chain = chain.parent) traversal.push(chain);
    for (let i = traversal.length - 1; i >= 0; i--) {
      const ancestor = traversal[i];
      const plane = ancestor._plane;
      if (ancestor._planeVersion !== version) {
        ancestor._validPlane = plane.resolve(ancestor._mask!, vp, overlayOrigin);
        ancestor._planeVersion = version;
      }
      if (!ancestor._validPlane) {
        if (plane.outside) continue;
        bounds.set(Infinity, Infinity, -Infinity, -Infinity);
        this.culledEnd = ancestor.subtreeEnd;
        break;
      }
      planes.push(plane);
      if (!plane.outside) {
        const b = plane.bounds;
        bounds.set(Math.max(bounds.x, b.x), Math.max(bounds.y, b.y), Math.min(bounds.z, b.z), Math.min(bounds.w, b.w));
      }
      if (bounds.x >= bounds.z || bounds.y >= bounds.w) {
        bounds.set(Infinity, Infinity, -Infinity, -Infinity);
        this.culledEnd = ancestor.subtreeEnd;
        break;
      }
    }
    UIMaskHandler.updateShaderData(clip, bounds, vp);
    traversal.length = 0;
  }

  resolveForPicking(vp: Matrix | undefined, overlayOrigin?: Vector2): void {
    this.resolve(vp ?? null, --UIMaskChain._pickVersion, overlayOrigin);
  }

  contains(ray: Ray, overlay: boolean, maxDistance: number, vp?: Matrix): boolean {
    for (let chain: UIMaskChain = this; chain.parent; chain = chain.parent) {
      const mask = chain._mask!;
      if (containsMaskPoint(mask, ray, overlay, maxDistance, vp) === (mask.mode === UIMaskMode.VisibleOutside))
        return false;
    }
    return true;
  }
}
