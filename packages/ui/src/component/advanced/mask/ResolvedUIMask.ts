import { Matrix, Matrix3x3, Texture2D, type Vector2, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { UIMask } from "../UIMask";
import type { UITransform } from "../../UITransform";
import { includeEdge, includePoint } from "../../UIBounds";

const epsilon = 1e-12;
const localRect = new Vector4();
const homography = new Matrix3x3();

export function getMaskLocalRect(mask: UIMask, out: Vector4): boolean {
  const { size, pivot } = mask.entity.transform as UITransform;
  let left = 0,
    bottom = 0,
    right = 1,
    top = 1;
  if (mask.shape === UIMaskShape.Sprite) {
    if (!mask.sprite?.texture) return false;
    const positions = mask.sprite._getPositions();
    left = positions[0].x;
    bottom = positions[0].y;
    right = positions[3].x;
    top = positions[3].y;
  }
  out.set((left - pivot.x) * size.x, (bottom - pivot.y) * size.y, (right - pivot.x) * size.x, (top - pivot.y) * size.y);
  return out.x < out.z && out.y < out.w;
}

/** Resolved once for each ancestor and view. Unit XY spans the unshrunk effective quad. */
export class ResolvedUIMask {
  readonly world = new Matrix();
  readonly bounds = new Vector4();
  readonly uv = new Vector4();
  readonly sampling = new Vector4();
  readonly corners = Array.from({ length: 4 }, () => new Vector4());
  outside = false;
  texture: Texture2D | null = null;
  rectangular = false;
  private readonly _projected = new Matrix();
  private readonly _inverse = new Matrix();
  private _hasVP = false;
  private _inverseState: 0 | 1 | -1 = 0;

  resolve(mask: UIMask, vp: Matrix | null, aspect: number, overlayOrigin?: Vector2): boolean {
    this._inverseState = 0;
    this.outside = mask.mode === UIMaskMode.VisibleOutside;
    const isSprite = mask.shape === UIMaskShape.Sprite;
    this.texture = isSprite ? (mask.sprite?.texture ?? null) : null;
    if (!getMaskLocalRect(mask, localRect)) return false;
    if (isSprite) {
      if (!this.texture) return false;
      const uv = mask.sprite!._getUVs();
      this.uv.set(uv[0].x, uv[0].y, uv[3].x, uv[3].y);
      this.sampling.set(0.5 / this.texture.width, 0.5 / this.texture.height, mask.alphaThreshold, 0);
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
    this._hasVP = !!vp;
    if (vp) Matrix.multiply(vp, this.world, this._projected);
    else this._projected.copyFrom(this.world);
    const m = this._projected.elements;
    // Reject degenerate/edge-on masks against the Hadamard bound and float32 inverse range.
    homography.set(m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]);
    const absDet = Math.abs(homography.determinant());
    const c0 = Math.hypot(m[0], m[1], m[3]);
    const c1 = Math.hypot(m[4], m[5], m[7]);
    const c2 = Math.hypot(m[12], m[13], m[15]);
    const maxCofactor = Math.max(c0 * c1, c1 * c2, c0 * c2);
    if (!(absDet > epsilon * c0 * c1 * c2) || maxCofactor > 3e38 * absDet) return false;

    const points = this.corners;
    this.bounds.set(Infinity, Infinity, -Infinity, -Infinity);
    let unclipped = true;
    for (let i = 0; i < 4; i++) {
      const p = points[i];
      p.set(i & 1, i >> 1, 0, 1);
      Vector4.transform(p, this._projected, p);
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

  /** Lazily compute and cache the packed screen-to-unit-quad inverse homography for this view. */
  getInverse(): Matrix | null {
    if (this._inverseState !== 0) return this._inverseState > 0 ? this._inverse : null;
    const m = this._projected.elements;
    homography.set(m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]);
    Matrix3x3.invert(homography, homography);
    const inverse = homography.elements;
    const packed = this._inverse.elements;
    const hasVP = this._hasVP;
    for (let col = 0; col < 3; col++) {
      const x = inverse[3 * col],
        y = inverse[3 * col + 1],
        w = inverse[3 * col + 2];
      packed[4 * col] = x;
      packed[4 * col + 1] = y;
      packed[4 * col + 2] = w;
      packed[4 * col + 3] = hasVP ? m[2] * x + m[6] * y + m[14] * w : 0;
    }
    const valid = packed.every(Number.isFinite);
    this._inverseState = valid ? 1 : -1;
    return valid ? this._inverse : null;
  }
}
