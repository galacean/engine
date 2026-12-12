import { Vector4 } from "@galacean/engine-math";

/** @internal Material stencil bits that may be nonzero in this physical attachment. */
export class StencilAttachment {
  // Views outside the most recent partial clear use the attachment-wide mask.
  private _clearedRect?: Vector4;
  private _rectWriteMask = 0xff;

  constructor(private _writeMask = 0) {}

  /** A partial clear proves bits are free only inside its scissor. */
  clear(scissor?: Vector4): void {
    if (scissor) {
      (this._clearedRect ??= new Vector4()).copyFrom(scissor);
      this._rectWriteMask = 0;
    } else {
      this._writeMask = 0;
      this._rectWriteMask = 0xff;
    }
  }

  markWritten(bits: number, viewport?: Vector4): void {
    this._writeMask |= bits;
    if (this._rectWriteMask === 0xff || !bits) return;
    const r = this._clearedRect!;
    if (
      !viewport ||
      (viewport.x < r.x + r.z &&
        viewport.y < r.y + r.w &&
        viewport.x + viewport.z > r.x &&
        viewport.y + viewport.w > r.y)
    ) {
      this._rectWriteMask |= bits;
    }
  }

  getWriteMask(viewport?: Vector4): number {
    if (viewport && this._rectWriteMask !== 0xff) {
      const r = this._clearedRect!;
      if (
        viewport.x >= r.x &&
        viewport.y >= r.y &&
        viewport.x + viewport.z <= r.x + r.z &&
        viewport.y + viewport.w <= r.y + r.w
      ) {
        return this._rectWriteMask;
      }
    }
    return this._writeMask;
  }
}
