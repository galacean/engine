import { Matrix, Matrix3x3, Texture2D, type Vector2, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import type { UIMask } from "../UIMask";
import type { UITransform } from "../../UITransform";

const epsilon = 1e-12;
const localRect = new Vector4();
const homography = new Matrix3x3();
const scratchProjected = new Matrix();
const scratchPoint = new Vector4();

export interface ResolvedUISprite {
  texture: Texture2D | null;
  readonly uv: Vector4;
  readonly sampling: Vector4;
}

function getMaskLocalRect(mask: UIMask, out: Vector4): boolean {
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

// Keep the screen-space edge ownership and precision band in sync with MaskClip.glsl.
function insideEdge(edge: number, gx: number, gy: number, tolX: number, tolY: number, flipY: boolean): boolean {
  if (Math.abs(edge) > Math.abs(gx) * tolX + Math.abs(gy) * tolY) return edge > 0;
  return Math.abs(gx) > 1e-7 * Math.abs(gy) ? gx > 0 : flipY ? gy < 0 : gy > 0;
}

/** Resolved once for each ancestor and view. Unit XY spans the unshrunk effective quad. */
export class ResolvedUIMask {
  shape = UIMaskShape.Rect;
  readonly world = new Matrix();
  readonly bounds = new Vector4();
  outside = false;
  axisAligned = false;
  sprite: ResolvedUISprite | null = null;
  private _inverse?: Matrix;
  private _inverseState: 0 | 1 | -1 = 0;

  resolve(mask: UIMask, vp: Matrix | null, overlayOrigin?: Vector2): boolean {
    this._inverseState = 0;
    this.shape = mask.shape;
    this.outside = mask.mode === UIMaskMode.VisibleOutside;
    this.axisAligned = false;
    if (this.sprite) this.sprite.texture = null;
    if (!getMaskLocalRect(mask, localRect)) return false;

    const w = mask.entity.transform.worldMatrix;
    // prettier-ignore
    this.world.set(
      localRect.z - localRect.x, 0, 0, 0,
      0, localRect.w - localRect.y, 0, 0,
      0, 0, 1, 0,
      localRect.x, localRect.y, 0, 1
    );
    Matrix.multiply(w, this.world, this.world);
    if (!vp && overlayOrigin) {
      const e = w.elements;
      this.world.elements[12] = e[12] - overlayOrigin.x + e[0] * localRect.x + e[4] * localRect.y;
      this.world.elements[13] = e[13] - overlayOrigin.y + e[1] * localRect.x + e[5] * localRect.y;
    }

    let projected = this.world;
    if (vp) {
      Matrix.multiply(vp, this.world, scratchProjected);
      projected = scratchProjected;
    }
    const m = projected.elements;
    homography.set(m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]);
    const absDet = Math.abs(homography.determinant());
    const c0 = Math.hypot(m[0], m[1], m[3]);
    const c1 = Math.hypot(m[4], m[5], m[7]);
    const c2 = Math.hypot(m[12], m[13], m[15]);
    if (!(absDet > epsilon * c0 * c1 * c2) || Math.max(c0 * c1, c1 * c2, c0 * c2) > 3e38 * absDet) return false;

    const b = this.bounds;
    b.set(Infinity, Infinity, -Infinity, -Infinity);
    let allOut = 7,
      anyOut = false;
    for (let i = 0; i < 4; i++) {
      scratchPoint.set(i & 1, i >> 1, 0, 1);
      Vector4.transform(scratchPoint, projected, scratchPoint);
      const { x, y, z, w: pw } = scratchPoint;
      if (vp) {
        const outCode = (pw <= 0 ? 1 : 0) | (pw + z < 0 ? 2 : 0) | (pw - z < 0 ? 4 : 0);
        allOut &= outCode;
        if (outCode) {
          anyOut = true;
          continue;
        }
      }
      if (!anyOut) {
        const nx = x / pw,
          ny = y / pw;
        b.set(Math.min(b.x, nx), Math.min(b.y, ny), Math.max(b.z, nx), Math.max(b.w, ny));
      }
    }
    if (vp && allOut) return false;
    if (anyOut) b.set(-1, -1, 1, 1);
    if (!(b.x <= b.z && b.y <= b.w)) return false;

    if (mask.shape === UIMaskShape.Sprite) {
      const texture = mask.sprite?.texture ?? null;
      if (!texture) return false;
      const uv = mask.sprite!._getUVs();
      const sprite = (this.sprite ??= { texture: null, uv: new Vector4(), sampling: new Vector4() });
      sprite.texture = texture;
      sprite.uv.set(uv[0].x, uv[0].y, uv[3].x, uv[3].y);
      sprite.sampling.set(0.5 / texture.width, 0.5 / texture.height, mask.alphaThreshold, 0);
    } else if (!anyOut && m[3] === 0 && m[7] === 0) {
      const tol = (vp ? 2e-7 : 4e-4) * Math.abs(m[15]);
      const a0 = Math.abs(m[0]),
        a1 = Math.abs(m[1]),
        a4 = Math.abs(m[4]),
        a5 = Math.abs(m[5]);
      this.axisAligned =
        (a1 <= Math.min(1e-7 * a0, tol) && a4 <= Math.min(1e-7 * a5, tol)) ||
        (a0 <= Math.min(1e-7 * a1, tol) && a5 <= Math.min(1e-7 * a4, tol));
    }
    return true;
  }

  /** Classify a screen sample against the same projected quad used for rendering. */
  contains(x: number, y: number, vp: Matrix | null): boolean {
    const toleranceX = vp ? (1 + Math.abs(x)) * 4.7683716e-7 : 1 / 1024;
    const toleranceY = vp ? (1 + Math.abs(y)) * 4.7683716e-7 : 1 / 1024;
    // Camera UI picked on the screen renders into a Y-flipped intermediate target.
    const flipY = vp !== null;
    if (this.axisAligned && !this.outside) {
      const b = this.bounds;
      return (
        x >= b.x - toleranceX &&
        x < b.z - toleranceX &&
        (flipY ? y > b.y + toleranceY && y <= b.w + toleranceY : y >= b.y - toleranceY && y < b.w - toleranceY)
      );
    }
    const inverse = this.getInverse(vp);
    if (!inverse) return false;
    const m = inverse.elements;
    const u = m[0] * x + m[4] * y + m[8];
    const v = m[1] * x + m[5] * y + m[9];
    const w = m[2] * x + m[6] * y + m[10];
    if (vp && (w <= 0 || Math.abs(m[3] * x + m[7] * y + m[11]) > 1)) return false;
    return (
      insideEdge(u, m[0], m[4], toleranceX, toleranceY, flipY) &&
      insideEdge(w - u, m[2] - m[0], m[6] - m[4], toleranceX, toleranceY, flipY) &&
      insideEdge(v, m[1], m[5], toleranceX, toleranceY, flipY) &&
      insideEdge(w - v, m[2] - m[1], m[6] - m[5], toleranceX, toleranceY, flipY)
    );
  }

  /** Lazily compute and cache the packed screen-to-unit-quad inverse homography for this view. */
  getInverse(vp: Matrix | null): Matrix | null {
    if (this._inverseState !== 0) return this._inverseState > 0 ? this._inverse! : null;
    let projected = this.world;
    if (vp) {
      Matrix.multiply(vp, this.world, scratchProjected);
      projected = scratchProjected;
    }
    const m = projected.elements;
    homography.set(m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]);
    Matrix3x3.invert(homography, homography);
    const inverse = homography.elements;
    const packed = (this._inverse ??= new Matrix()).elements;
    for (let col = 0; col < 3; col++) {
      const x = inverse[3 * col],
        y = inverse[3 * col + 1],
        w = inverse[3 * col + 2];
      packed[4 * col] = x;
      packed[4 * col + 1] = y;
      packed[4 * col + 2] = w;
      packed[4 * col + 3] = vp ? m[2] * x + m[6] * y + m[14] * w : 0;
    }
    const valid = packed.every(Number.isFinite);
    this._inverseState = valid ? 1 : -1;
    return valid ? this._inverse! : null;
  }
}
