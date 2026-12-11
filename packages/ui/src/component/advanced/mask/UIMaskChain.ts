import { Matrix, Vector2, Vector4 } from "@galacean/engine";
import type { UIMask } from "../UIMask";
import { ResolvedUIMask } from "./ResolvedUIMask";
import type { UIMaskDraw, UIMaskPassPlan } from "./UIMaskPassPlan";
import { UIMaskShaderData } from "./UIMaskShaderData";

export class UIMaskChain {
  private static _nextId = 0;
  static readonly empty = new UIMaskChain(null);
  readonly depth: number;
  readonly id = UIMaskChain._nextId++;
  readonly planes: ResolvedUIMask[] = [];
  shaderData: UIMaskShaderData | null = null;
  private _shaderCache?: UIMaskShaderData;
  private readonly _forwardDraws: UIMaskDraw[] = [];

  readonly insideBounds = new Vector4(-Infinity, -Infinity, Infinity, Infinity);
  culledEnd = 0;
  /** Exclusive renderer index after this branch in the canvas traversal. */
  subtreeEnd = 0;
  private readonly _plane = new ResolvedUIMask();
  private _version = -1;
  private _shaderVersion = -1;

  constructor(
    readonly parent: UIMaskChain | null,
    private readonly _mask?: UIMask
  ) {
    this.depth = parent ? parent.depth + 1 : 0;
  }

  forForward(mode: UIMaskPassPlan): UIMaskDraw {
    return (this._forwardDraws[mode] ??= { clip: this, forwardPlan: mode });
  }

  resolve(vp: Matrix | null, version: number, overlayOrigin?: Vector2, needsShaderData = true): void {
    const parent = this.parent;
    if (!parent) return;
    if (this._version !== version) {
      this._version = version;
      parent.resolve(vp, version, overlayOrigin, false);
      const bounds = this.insideBounds.copyFrom(parent.insideBounds);
      const planes = this.planes;
      planes.length = 0;
      this.culledEnd = parent.culledEnd;
      if (!this.culledEnd) {
        const plane = this._plane;
        const valid = plane.resolve(this._mask!, vp, overlayOrigin);
        if (!plane.outside) {
          const b = plane.bounds;
          bounds.set(
            Math.max(bounds.x, b.x),
            Math.max(bounds.y, b.y),
            Math.min(bounds.z, b.z),
            Math.min(bounds.w, b.w)
          );
          if (!valid || bounds.x >= bounds.z || bounds.y >= bounds.w) {
            bounds.set(Infinity, Infinity, -Infinity, -Infinity);
            this.culledEnd = this.subtreeEnd;
          }
        }
        if (!this.culledEnd) {
          planes.push(...parent.planes);
          if (valid) planes.push(plane);
        }
      }
    }
    if (needsShaderData && this._shaderVersion !== version) {
      this.shaderData = UIMaskShaderData.compact(this.planes, this._shaderCache);
      if (this.shaderData) this._shaderCache = this.shaderData;
      else this._shaderCache?.clearTextures();
      this._shaderVersion = version;
    }
  }

  /** Picking uses the trimmed Sprite geometry. */
  contains(x: number, y: number, vp: Matrix | null): boolean {
    return !this.culledEnd && this.planes.every((plane) => plane.contains(x, y, vp) !== plane.outside);
  }
}
