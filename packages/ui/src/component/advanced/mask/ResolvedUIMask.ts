import { BoundingBox, Matrix, Texture2D, type Vector2, Vector3, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import { projectBox } from "../../UIBounds";
import type { UIMask } from "../UIMask";
import type { UITransform } from "../../UITransform";

const unitQuad = new BoundingBox(null, new Vector3(1, 1, 0));
const projected = new Matrix();
const local = new Vector3();

interface ResolvedUISprite {
  texture: Texture2D;
  readonly uv: Vector4;
  readonly sampling: Vector4;
}

/** NDC roundoff band shared with the camera clip shader. */
export function cameraMaskEdgeTolerance(coordinate: number): number {
  return (1 + Math.abs(coordinate)) * 4.7683716e-7;
}

// Matches the screen-space edge ownership and precision band in MaskClip.glsl.
function insideEdge(edge: number, gx: number, gy: number, tolX: number, tolY: number, flipY: boolean): boolean {
  if (Math.abs(edge) > Math.abs(gx) * tolX + Math.abs(gy) * tolY) return edge > 0;
  return Math.abs(gx) > 1e-7 * Math.abs(gy) ? gx > 0 : flipY ? gy < 0 : gy > 0;
}

/** Bounds and conditioning of a well-scaled affine overlay. Borderline inputs use the full projection test. */
function projectOverlay(m: Float32Array, out: Vector4): boolean {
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

/** Resolved once for each ancestor and view. Unit XY spans the effective quad. */
export class ResolvedUIMask {
  readonly world = new Matrix();
  readonly bounds = new Vector4();
  outside = false;
  axisAligned = false;
  sprite: ResolvedUISprite | null = null;
  private readonly _basis = new Matrix();
  private _needsInverse = false;

  /** Shader clipping and picking share the inverse of this view's projected basis. */
  get inverse(): Matrix {
    if (this._needsInverse) {
      this._basis.invert();
      this._needsInverse = false;
    }
    return this._basis;
  }

  resolve(mask: UIMask, vp: Matrix | null, overlayOrigin?: Vector2): boolean {
    this.outside = mask.mode === UIMaskMode.VisibleOutside;
    const { size, pivot, worldMatrix } = mask.entity.transform as UITransform;
    const sprite = mask.shape === UIMaskShape.Sprite ? mask.sprite : null;
    const previous = this.sprite;
    this.sprite = null;
    if (mask.shape === UIMaskShape.Sprite && !sprite?.texture) return false;

    const positions = sprite?._getPositions();
    const left = positions?.[0].x ?? 0,
      bottom = positions?.[0].y ?? 0;
    const width = ((positions?.[3].x ?? 1) - left) * size.x;
    const height = ((positions?.[3].y ?? 1) - bottom) * size.y;
    if (!(width > 0 && height > 0)) return false;
    const world = this.world.copyFrom(worldMatrix);
    if (overlayOrigin) {
      world.elements[12] -= overlayOrigin.x;
      world.elements[13] -= overlayOrigin.y;
    }
    world.translate(local.set((left - pivot.x) * size.x, (bottom - pivot.y) * size.y, 0));
    world.scale(local.set(width, height, 1));
    // A rotated atlas maps unit V to texture U. Share that basis with clipping and stencil geometry.
    if (sprite?.atlasRotated) {
      const m = world.elements;
      for (let row = 0; row < 4; row++) {
        const x = m[row];
        m[row] = m[row + 4];
        m[row + 4] = x;
      }
    }
    if (vp) Matrix.multiply(vp, world, projected);
    const matrix = vp ? projected : world;
    const affine = !vp && projectOverlay(matrix.elements, this.bounds);
    const flat = affine || projectBox(unitQuad, matrix, !!vp, this.bounds);
    const { x, y, z, w } = this.bounds;
    if (!(x <= z && y <= w)) return false;

    const m = matrix.elements;
    // Map (u/W, v/W, 1/W, clipZ/W) to (screenX, screenY, 1, 0).
    // Inverting this single basis gives both the UV transform and the projected depth.
    const basis = this._basis;
    // prettier-ignore
    basis.set(
      m[0], m[1], m[3], vp ? -m[2] : 0,
      m[4], m[5], m[7], vp ? -m[6] : 0,
      m[12], m[13], m[15], vp ? -m[14] : 0,
      0, 0, 0, 1
    );
    this._needsInverse = true;
    if (!affine) {
      const det = Math.abs(basis.determinant());
      const c0 = Math.hypot(m[0], m[1], m[3]);
      const c1 = Math.hypot(m[4], m[5], m[7]);
      const c2 = Math.hypot(m[12], m[13], m[15]);
      const maxCofactor = Math.max(c0 * c1, c1 * c2, c0 * c2);
      const floatLimit = 3e38 * det;
      if (!(det > 1e-12 * c0 * c1 * c2) || maxCofactor > floatLimit) return false;
      // The projected depth row also includes clip Z. Check the exact inverse only if its bound could overflow.
      if (vp && maxCofactor * (Math.abs(m[2]) + Math.abs(m[6]) + Math.abs(m[14])) > floatLimit) {
        if (!this.inverse.elements.every(Number.isFinite)) return false;
      }
    }

    this.axisAligned = false;
    if (sprite) {
      const texture = sprite.texture!;
      const data = (this.sprite = previous ?? { texture, uv: new Vector4(), sampling: new Vector4() });
      data.texture = texture;
      sprite._getAtlasUVRect(data.uv);
      data.sampling.set(0.5 / texture.width, 0.5 / texture.height, mask.alphaThreshold, 0);
    } else if (flat && m[3] === 0 && m[7] === 0) {
      const tol = (vp ? 2e-7 : 4e-4) * Math.abs(m[15]);
      const horizontal = (dx: number, dy: number) => Math.abs(dy) <= Math.min(1e-7 * Math.abs(dx), tol);
      this.axisAligned =
        (horizontal(m[0], m[1]) && horizontal(m[5], m[4])) || (horizontal(m[1], m[0]) && horizontal(m[4], m[5]));
    }
    return true;
  }

  contains(x: number, y: number, vp: Matrix | null): boolean {
    const tx = vp ? cameraMaskEdgeTolerance(x) : 1 / 1024;
    const ty = vp ? cameraMaskEdgeTolerance(y) : 1 / 1024;
    if (this.axisAligned && !this.outside) {
      const b = this.bounds;
      return x >= b.x - tx && x < b.z - tx && (vp ? y > b.y + ty && y <= b.w + ty : y >= b.y - ty && y < b.w - ty);
    }
    const m = this.inverse.elements;
    const u = m[0] * x + m[4] * y + m[8];
    const v = m[1] * x + m[5] * y + m[9];
    const w = m[2] * x + m[6] * y + m[10];
    if (vp && (w <= 0 || Math.abs(m[3] * x + m[7] * y + m[11]) > 1)) return false;
    return (
      insideEdge(u, m[0], m[4], tx, ty, !!vp) &&
      insideEdge(w - u, m[2] - m[0], m[6] - m[4], tx, ty, !!vp) &&
      insideEdge(v, m[1], m[5], tx, ty, !!vp) &&
      insideEdge(w - v, m[2] - m[1], m[6] - m[5], tx, ty, !!vp)
    );
  }
}
