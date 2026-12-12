import { Matrix, Vector2, Vector4 } from "@galacean/engine";
import type { UIMask } from "../UIMask";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import { UIMaskShape } from "../../../enums/UIMaskShape";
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
  /** Renderers sharing this exact chain, counted when the canvas hierarchy is rebuilt. */
  receiverCount = 0;
  /** Visible union in canvas pixels, used to size a multisample coverage texture. */
  receiverBounds?: Vector4;
  sampleRect?: Vector4;
  sampleOffset?: Vector2;
  alphaPair = false;
  culledEnd = 0;
  /** Exclusive renderer index after this branch in the canvas traversal. */
  subtreeEnd = 0;
  private readonly _plane = new ResolvedUIMask();
  private _version = -1;
  private _shaderVersion = -1;
  private _rectTransformVersion = -1;
  private _rectOriginX = 0;
  private _rectOriginY = 0;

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
      this.receiverBounds?.set(Infinity, Infinity, -Infinity, -Infinity);
      parent.resolve(vp, version, overlayOrigin, false);
      const bounds = this.insideBounds.copyFrom(parent.insideBounds);
      const planes = this.planes;
      planes.length = 0;
      this.culledEnd = parent.culledEnd;
      if (!this.culledEnd) {
        const plane = this._plane;
        const mask = this._mask!;
        const reuse = overlayOrigin && this._hasOverlayRect(overlayOrigin);
        const valid = reuse || plane.resolve(mask, vp, overlayOrigin);
        if (!reuse) {
          this._rectTransformVersion =
            valid && overlayOrigin && mask.shape === UIMaskShape.Rect ? mask.entity._updateFlagManager.version : -1;
          if (overlayOrigin) {
            this._rectOriginX = overlayOrigin.x;
            this._rectOriginY = overlayOrigin.y;
          }
        }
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

  /** A convex quad contains the whole receiver union if it contains all four corners of the union's box. */
  canSampleSpritePair(padX: number, padY: number): boolean {
    if (this.planes.length !== 2) return false;
    const b = this.receiverBounds!;
    const left = b.x - padX,
      right = b.z + padX,
      bottom = b.y - padY,
      top = b.w + padY;
    for (const plane of this.planes) {
      if (!plane.sprite) return false;
      if (
        !plane.contains(left, bottom, null) ||
        !plane.contains(right, bottom, null) ||
        !plane.contains(left, top, null) ||
        !plane.contains(right, top, null)
      )
        return false;
    }
    return true;
  }

  /** Vertical overlay rays have the same projected XY at every depth. Reject on the nearest fresh rectangle. */
  rejectsOverlayPoint(x: number, y: number, origin: Vector2): boolean {
    return this._hasOverlayRect(origin) && this._plane.contains(x, y, null) === this._plane.outside;
  }

  private _hasOverlayRect(origin: Vector2): boolean {
    const mask = this._mask!;
    return (
      this._rectTransformVersion >= 0 &&
      this._rectOriginX === origin.x &&
      this._rectOriginY === origin.y &&
      mask.shape === UIMaskShape.Rect &&
      this._plane.outside === (mask.mode === UIMaskMode.VisibleOutside) &&
      this._rectTransformVersion === mask.entity._updateFlagManager.version
    );
  }

  /** Picking uses the trimmed Sprite geometry. */
  contains(x: number, y: number, vp: Matrix | null): boolean {
    return !this.culledEnd && this.planes.every((plane) => plane.contains(x, y, vp) !== plane.outside);
  }
}
