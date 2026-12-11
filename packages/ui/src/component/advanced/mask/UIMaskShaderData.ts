import {
  ShaderData,
  ShaderDataGroup,
  ShaderProperty,
  ShaderMacro,
  Vector4,
  type MaskDrawState
} from "@galacean/engine";
import type { ResolvedUIMask } from "./ResolvedUIMask";

export const maxUIMaskDepth = 8;
const rectSlots = new Uint8Array(3);
const folded = new Vector4();
const compactTexture = ShaderProperty.getByName("renderElement_UIMaskTexture");
const textures = Array.from({ length: maxUIMaskDepth }, (_, i) =>
  ShaderProperty.getByName(`renderElement_UIExtendedTexture${i}`)
);

/** Both shader variants read the inverse homography and sampling parameters from the same packed plane. */
export class UIMaskShaderData extends ShaderData {
  readonly draw: MaskDrawState;
  private readonly _planes: Float32Array;
  private readonly _uvs?: Float32Array;

  constructor(extended = false) {
    super(ShaderDataGroup.RenderElement);
    this.draw = {
      shaderData: this,
      shaderMacro: ShaderMacro.getByName(extended ? "RENDERER_UI_MASK_EXTENDED" : "RENDERER_UI_MASK")
    };
    this._planes = new Float32Array((extended ? maxUIMaskDepth : 4) * 16);
    this.setFloatArray("renderElement_UIMaskPlanes", this._planes);
    if (extended) {
      this._uvs = new Float32Array(maxUIMaskDepth * 4);
      this.setFloatArray("renderElement_UIExtendedUVs", this._uvs);
    }
  }

  static compact(planes: readonly ResolvedUIMask[], cache?: UIMaskShaderData): UIMaskShaderData | null {
    let rectCount = 0;
    let sprite: ResolvedUIMask | undefined;
    folded.set(-Infinity, -Infinity, Infinity, Infinity);
    for (let i = 0; i < planes.length; i++) {
      const plane = planes[i];
      if (plane.sprite) {
        if (sprite) return null;
        sprite = plane;
      } else if (plane.axisAligned && !plane.outside) {
        const b = plane.bounds;
        folded.set(Math.max(folded.x, b.x), Math.max(folded.y, b.y), Math.min(folded.z, b.z), Math.min(folded.w, b.w));
      } else {
        if (rectCount === rectSlots.length) return null;
        rectSlots[rectCount++] = i;
      }
    }
    const hasFolded = folded.x !== -Infinity;
    if (!planes.length || (hasFolded && rectCount === rectSlots.length)) return null;
    cache ??= new UIMaskShaderData();
    for (let i = 0; i < rectSlots.length; i++) cache._setPlane(i, i < rectCount ? planes[rectSlots[i]] : undefined);
    if (hasFolded) {
      const sx = 1 / (folded.z - folded.x),
        sy = 1 / (folded.w - folded.y);
      // Screen XY maps directly into the intersection of all axis-aligned Inside rectangles.
      const offset = rectCount * 16;
      const packed = cache._planes;
      packed.fill(0, offset, offset + 16);
      packed[offset] = sx;
      packed[offset + 5] = sy;
      packed[offset + 8] = -folded.x * sx;
      packed[offset + 9] = -folded.y * sy;
      packed[offset + 10] = packed[offset + 15] = 1;
    }
    cache._setPlane(3, sprite);
    return cache;
  }

  extended(planes: readonly ResolvedUIMask[]): this {
    for (let i = 0; i < maxUIMaskDepth; i++) this._setPlane(i, planes[i]);
    return this;
  }

  clearTextures(): void {
    if (this._uvs) {
      for (const property of textures) this.setTexture(property, null);
    } else this.setTexture(compactTexture, null);
  }

  private _setPlane(slot: number, plane?: ResolvedUIMask): void {
    const offset = 16 * slot;
    const sprite = plane?.sprite;
    if (this._uvs || slot === 3) this.setTexture(this._uvs ? textures[slot] : compactTexture, sprite?.texture ?? null);
    if (plane) this._planes.set(plane.inverse.elements, offset);
    if (sprite) {
      if (this._uvs) sprite.uv.copyToArray(this._uvs, 4 * slot);
      else this.setVector4("renderElement_UIMaskUV", sprite.uv);
      sprite.sampling.copyToArray(this._planes, offset + 12);
    }
    const type = sprite ? 2 : 1;
    this._planes[offset + 15] = plane ? (plane.outside ? -type : type) : 0;
  }
}
