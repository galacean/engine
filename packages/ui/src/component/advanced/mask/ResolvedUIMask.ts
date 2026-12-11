import { BoundingBox, Matrix, Texture2D, type Vector2, Vector3, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../../../enums/UIMaskMode";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import { projectBox } from "../../UIBounds";
import type { UIMask } from "../UIMask";
import type { UITransform } from "../../UITransform";

const unitQuad = new BoundingBox(null, new Vector3(1, 1, 0));
const projected = new Matrix();
const local = new Vector3();
const sample = new Vector4();

interface ResolvedUISprite {
  texture: Texture2D;
  readonly uv: Vector4;
  readonly sampling: Vector4;
}

// Matches the screen-space edge ownership and precision band in MaskClip.glsl.
function insideEdge(edge: number, gx: number, gy: number, tolX: number, tolY: number, flipY: boolean): boolean {
  if (Math.abs(edge) > Math.abs(gx) * tolX + Math.abs(gy) * tolY) return edge > 0;
  return Math.abs(gx) > 1e-7 * Math.abs(gy) ? gx > 0 : flipY ? gy < 0 : gy > 0;
}

/** Resolved once for each ancestor and view. Unit XY spans the effective quad. */
export class ResolvedUIMask {
  readonly world = new Matrix();
  readonly inverse = new Matrix();
  readonly bounds = new Vector4();
  outside = false;
  axisAligned = false;
  sprite: ResolvedUISprite | null = null;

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
    if (vp) Matrix.multiply(vp, world, projected);
    const matrix = vp ? projected : world;
    const flat = projectBox(unitQuad, matrix, !!vp, this.bounds);
    const { x, y, z, w } = this.bounds;
    if (!(x <= z && y <= w)) return false;

    const m = matrix.elements;
    // Map (u/W, v/W, 1/W, clipZ/W) to (screenX, screenY, 1, 0).
    // Inverting this single basis gives both the UV transform and the projected depth.
    const inverse = this.inverse;
    // prettier-ignore
    inverse.set(
      m[0], m[1], m[3], vp ? -m[2] : 0,
      m[4], m[5], m[7], vp ? -m[6] : 0,
      m[12], m[13], m[15], vp ? -m[14] : 0,
      0, 0, 0, 1
    );
    const det = Math.abs(inverse.determinant());
    const c0 = Math.hypot(m[0], m[1], m[3]);
    const c1 = Math.hypot(m[4], m[5], m[7]);
    const c2 = Math.hypot(m[12], m[13], m[15]);
    if (!(det > 1e-12 * c0 * c1 * c2) || Math.max(c0 * c1, c1 * c2, c0 * c2) > 3e38 * det) return false;
    inverse.invert();
    if (!inverse.elements.every(Number.isFinite)) return false;

    this.axisAligned = false;
    if (sprite) {
      const texture = sprite.texture!;
      const uv = sprite._getUVs();
      const data = (this.sprite = previous ?? { texture, uv: new Vector4(), sampling: new Vector4() });
      data.texture = texture;
      data.uv.set(uv[0].x, uv[0].y, uv[3].x, uv[3].y);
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
    const tx = vp ? (1 + Math.abs(x)) * 4.7683716e-7 : 1 / 1024;
    const ty = vp ? (1 + Math.abs(y)) * 4.7683716e-7 : 1 / 1024;
    if (this.axisAligned && !this.outside) {
      const b = this.bounds;
      return x >= b.x - tx && x < b.z - tx && (vp ? y > b.y + ty && y <= b.w + ty : y >= b.y - ty && y < b.w - ty);
    }
    const m = this.inverse.elements;
    Vector4.transform(sample.set(x, y, 1, 0), this.inverse, sample);
    const { x: u, y: v, z: w } = sample;
    if (vp && (w <= 0 || Math.abs(sample.w) > 1)) return false;
    return (
      insideEdge(u, m[0], m[4], tx, ty, !!vp) &&
      insideEdge(w - u, m[2] - m[0], m[6] - m[4], tx, ty, !!vp) &&
      insideEdge(v, m[1], m[5], tx, ty, !!vp) &&
      insideEdge(w - v, m[2] - m[1], m[6] - m[5], tx, ty, !!vp)
    );
  }
}
