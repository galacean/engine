import { MathUtil, Sprite } from "@galacean/engine";
import { UIMaskShape } from "./UIMaskShape";

/** Alpha-tested sprite. Picking uses the trimmed sprite rectangle. */
export class SpriteMaskShape extends UIMaskShape {
  private _sprite: Sprite | null = null;
  private _alphaThreshold = 0.5;

  get sprite(): Sprite | null {
    return this._sprite;
  }

  set sprite(value: Sprite | null) {
    if (value === this._sprite) return;
    this._mask?._changeSprite(this._sprite, value);
    this._sprite = value;
  }

  get alphaThreshold(): number {
    return this._alphaThreshold;
  }

  set alphaThreshold(value: number) {
    this._alphaThreshold = Number.isNaN(value) ? 0.5 : MathUtil.clamp(value, 0, 1);
  }
}
