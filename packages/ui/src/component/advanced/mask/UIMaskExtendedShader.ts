import { ShaderData, ShaderDataGroup, ShaderProperty, type Matrix } from "@galacean/engine";
import { UIMaskShape } from "../../../enums/UIMaskShape";
import { maxUIMaskDepth, type UIMaskRenderData } from "./UIMaskPassPlan";

const textureProperties = Array.from({ length: maxUIMaskDepth }, (_, i) =>
  ShaderProperty.getByName(`renderElement_UIExtendedTexture${i}`)
);

/** Lazily allocated for built-in receivers when their target has too few free stencil bits. */
export class UIMaskExtendedShaderData extends ShaderData {
  private readonly _planes = new Float32Array(maxUIMaskDepth * 16);
  private readonly _uvs = new Float32Array(maxUIMaskDepth * 4);
  private _needsTextureClear = false;

  constructor() {
    super(ShaderDataGroup.RenderElement);
    this.setFloatArray("renderElement_UIExtendedPlanes", this._planes);
    this.setFloatArray("renderElement_UIExtendedUVs", this._uvs);
  }

  prepare(clip: UIMaskRenderData, vp: Matrix | null): this {
    const planes = this._planes;
    for (let i = 0; i < maxUIMaskDepth; i++) {
      const plane = clip.planes[i];
      const offset = 16 * i;
      const sprite = plane?.shape === UIMaskShape.Sprite ? plane.sprite : null;
      this.setTexture(textureProperties[i], sprite?.texture ?? null);
      if (!plane) {
        planes[offset + 15] = 0;
        continue;
      }

      const inverse = plane.getInverse(vp);
      if (inverse) planes.set(inverse.elements, offset);
      else planes.fill(0, offset, offset + 16);
      // clipUI multiplies the inverse by (x, y, 1, 0). The last column carries the
      // half-texel inset, alpha threshold, and signed type (+/-1 Rect, +/-2 Sprite).
      if (sprite) {
        this._needsTextureClear = true;
        sprite.uv.copyToArray(this._uvs, i * 4);
        sprite.sampling.copyToArray(planes, offset + 12);
      }
      const type = sprite ? 2 : 1;
      planes[offset + 15] = plane.outside ? -type : type;
    }
    return this;
  }

  clearTextures(): void {
    if (!this._needsTextureClear) return;
    for (const property of textureProperties) this.setTexture(property, null);
    this._needsTextureClear = false;
  }
}
