import {
  Matrix,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderProperty,
  Vector4,
  type MaskDrawState
} from "@galacean/engine";
import type { ResolvedUIMask } from "./ResolvedUIMask";

export const maxUIMaskDepth = 8;
const rectSlots = new Uint8Array(3);
const rectAxes = ["x", "y", "z"] as const;
const rectMatrices = rectAxes.map((_, i) => ShaderProperty.getByName(`renderElement_UIMaskRect${i}`));
const folded = new Vector4();
const compactTexture = ShaderProperty.getByName("renderElement_UIMaskTexture");
const spriteMatrix = ShaderProperty.getByName("renderElement_UIMaskSprite");
const textures = Array.from({ length: maxUIMaskDepth }, (_, i) =>
  ShaderProperty.getByName(`renderElement_UIExtendedTexture${i}`)
);

/** Per-chain compact uniforms and the handler's reusable eight-plane fallback. */
export class UIMaskShaderData extends ShaderData {
  readonly draw: MaskDrawState;
  private readonly _compact?: { matrices: Matrix[]; directions: Vector4; rectCount: number };
  private readonly _extended?: { matrices: Float32Array; uvs: Float32Array };

  constructor(extended = false) {
    super(ShaderDataGroup.RenderElement);
    this.draw = {
      shaderData: this,
      shaderMacro: ShaderMacro.getByName(extended ? "RENDERER_UI_MASK_EXTENDED" : "RENDERER_UI_MASK")
    };
    if (extended) {
      const matrices = new Float32Array(maxUIMaskDepth * 16);
      const uvs = new Float32Array(maxUIMaskDepth * 4);
      this._extended = { matrices, uvs };
      this.setFloatArray("renderElement_UIExtendedPlanes", matrices);
      this.setFloatArray("renderElement_UIExtendedUVs", uvs);
    } else {
      const directions = new Vector4();
      this._compact = { matrices: [], directions, rectCount: 0 };
      this.setVector4("renderElement_UIMaskDirections", directions);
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
    const compact = cache._compact!;
    const { matrices, directions } = compact;
    directions.set(0, 0, 0, sprite ? (sprite.outside ? -1 : 1) : 0);
    let slot = 0;
    if (hasFolded) {
      const sx = 1 / (folded.z - folded.x),
        sy = 1 / (folded.w - folded.y);
      const m = (matrices[0] ??= new Matrix());
      // Screen XY maps directly into the intersection of all axis-aligned Inside rectangles.
      // prettier-ignore
      m.set(sx, 0, 0, 0, 0, sy, 0, 0, -folded.x * sx, -folded.y * sy, 1, 0, 0, 0, 0, 0);
      cache.setMatrix(rectMatrices[0], m);
      directions.x = 1;
      slot++;
    }
    for (let i = 0; i < rectCount; i++, slot++) {
      const plane = planes[rectSlots[i]];
      const m = (matrices[slot] ??= new Matrix());
      cache.setMatrix(rectMatrices[slot], m.copyFrom(plane.inverse));
      directions[rectAxes[slot]] = plane.outside ? -1 : 1;
    }
    for (let i = slot; i < compact.rectCount; i++) cache.setMatrix(rectMatrices[i], null!);
    compact.rectCount = slot;
    const sampling = sprite?.sprite;
    if (sampling) {
      const m = (matrices[3] ??= new Matrix());
      cache.setMatrix(spriteMatrix, m.copyFrom(sprite!.inverse));
      cache.setVector4("renderElement_UIMaskUV", sampling.uv);
      cache.setVector4("renderElement_UIMaskSampling", sampling.sampling);
    } else if (cache.getMatrix(spriteMatrix)) {
      cache.setMatrix(spriteMatrix, null!);
      cache.setVector4("renderElement_UIMaskUV", null!);
      cache.setVector4("renderElement_UIMaskSampling", null!);
    }
    cache.setTexture(compactTexture, sampling?.texture ?? null);
    return cache;
  }

  extended(planes: readonly ResolvedUIMask[]): this {
    const { matrices, uvs } = this._extended!;
    for (let slot = 0; slot < maxUIMaskDepth; slot++) {
      const plane = planes[slot];
      const sprite = plane?.sprite;
      const offset = 16 * slot;
      this.setTexture(textures[slot], sprite?.texture ?? null);
      if (plane) matrices.set(plane.inverse.elements, offset);
      if (sprite) {
        sprite.uv.copyToArray(uvs, 4 * slot);
        sprite.sampling.copyToArray(matrices, offset + 12);
      }
      const type = sprite ? 2 : 1;
      matrices[offset + 15] = plane ? (plane.outside ? -type : type) : 0;
    }
    return this;
  }

  clearTextures(): void {
    if (this._extended) {
      for (const property of textures) this.setTexture(property, null);
    } else this.setTexture(compactTexture, null);
  }
}
