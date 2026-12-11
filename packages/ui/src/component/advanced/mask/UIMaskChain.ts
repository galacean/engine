import { Matrix, Vector2, Vector4 } from "@galacean/engine";
import type { UIMask } from "../UIMask";
import { ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskRenderData } from "./UIMaskPassPlan";

const traversal: UIMaskChain[] = [];

export class UIMaskChain {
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
  private _shaderVersion = -1;

  constructor(
    readonly parent: UIMaskChain | null,
    private readonly _mask?: UIMask
  ) {
    this.depth = parent ? parent.depth + 1 : 0;
  }

  // 【Mask】 step 04 · 遮罩链计算有效平面，同时准备剔除、排序和裁剪数据。
  // 【Mask】 Stencil 导读 03 · 把 A、B 转成当前视图的遮罩平面，保存在 renderData.planes。
  resolve(vp: Matrix | null, version: number, overlayOrigin?: Vector2, needsShaderData = true): void {
    if (this === UIMaskChain.empty) return;
    if (this._version !== version) this._resolvePlanes(vp, version, overlayOrigin);
    if (needsShaderData && this._shaderVersion !== version) {
      this.renderData.prepareShaderData(this.insideBounds, vp);
      this._shaderVersion = version;
    }
  }

  private _resolvePlanes(vp: Matrix | null, version: number, overlayOrigin?: Vector2): void {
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
    traversal.length = 0;
  }

  /** Pointer picking tests Sprite geometry without sampling its texture alpha. */
  contains(x: number, y: number, vp: Matrix | null): boolean {
    const bounds = this.insideBounds;
    if (bounds.x > bounds.z || bounds.y > bounds.w) return false;
    for (const plane of this.renderData.planes) {
      if (plane.contains(x, y, vp) === plane.outside) return false;
    }
    return true;
  }
}
