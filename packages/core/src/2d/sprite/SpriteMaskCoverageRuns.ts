import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import type { ShaderProgram } from "../../shader/ShaderProgram";
import type { ShaderData } from "../../shader/ShaderData";
import type { Texture2D } from "../../texture/Texture2D";
import type { RenderTarget } from "../../texture/RenderTarget";

/** Only used by custom receivers that exhaust both fragment samplers and fragment uniform blocks. */
export class SpriteMaskCoverageRuns {
  private _pixels = new Uint8Array(0);
  private readonly _rectangles: number[] = [];
  private _allSamples = 1;
  inside = true;

  constructor(private readonly _data: ShaderData) {
    _data.setFloat("renderElement_SpriteMaskPattern", 0);
  }

  update(target: RenderTarget, context: RenderContext, samples: number): void {
    const { x, y, z: width, w: height } = context.pixelViewport;
    const left = Math.max(0, x),
      bottom = Math.max(0, y);
    const w = Math.max(0, Math.min(x + width, target.width) - left);
    const h = Math.max(0, Math.min(y + height, target.height) - bottom);
    const rects = this._rectangles;
    rects.length = 0;
    if (!w || !h) return;
    if (this._pixels.length < w * h * 4) this._pixels = new Uint8Array(w * h * 4);
    const gl = context.camera.engine._hardwareRenderer.gl;
    const readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    const row = gl.getParameter(gl.PACK_ROW_LENGTH),
      skipPixels = gl.getParameter(gl.PACK_SKIP_PIXELS);
    const skipRows = gl.getParameter(gl.PACK_SKIP_ROWS),
      alignment = gl.getParameter(gl.PACK_ALIGNMENT);
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);
      (target.getColorTexture(0) as Texture2D).getPixelBuffer(left, bottom, w, h, this._pixels);
    } finally {
      gl.pixelStorei(gl.PACK_ROW_LENGTH, row);
      gl.pixelStorei(gl.PACK_SKIP_PIXELS, skipPixels);
      gl.pixelStorei(gl.PACK_SKIP_ROWS, skipRows);
      gl.pixelStorei(gl.PACK_ALIGNMENT, alignment);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
      context.restoreTargetAfterMask();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
    }
    this._allSamples = (1 << samples) - 1;
    const pixels = this._pixels;
    // Each scanline run either extends the exact run below or starts a new rectangle.
    let previous = new Int32Array(w).fill(-1);
    let current = new Int32Array(w);
    for (let j = 0; j < h; j++) {
      current.fill(-1);
      let start = 0,
        last = -1;
      for (let i = 0; i <= w; i++) {
        let pattern = -1;
        if (i < w) {
          const p = (j * w + i) * 4;
          if (samples === 1) pattern = pixels[p] >= 128 ? 1 : 0;
          else {
            pattern = 0;
            for (let k = 0; k < Math.ceil(samples / 4); k++)
              pattern |= Math.round(pixels[p + k] * ((8 * samples) / 255)) << (4 * k);
          }
        }
        if (i && pattern !== last) {
          const index = previous[start];
          if (index >= 0 && rects[index + 2] === i - start && rects[index + 4] === last) {
            rects[index + 3]++;
            current[start] = index;
          } else {
            current[start] = rects.length;
            rects.push(left + start, bottom + j, i - start, 1, last);
          }
          start = i;
        }
        last = pattern;
      }
      [previous, current] = [current, previous];
    }
  }

  readonly draw = (context: RenderContext, element: RenderElement, program: ShaderProgram): void => {
    const rhi = context.camera.engine._hardwareRenderer;
    const rects = this._rectangles;
    const { x, y, z: width, w: height } = context.pixelViewport;
    try {
      for (let i = 0; i < rects.length; i += 5) {
        const bits = rects[i + 4] ^ (this.inside ? 0 : this._allSamples);
        if (!bits) continue;
        if (this._allSamples > 1) {
          this._data.setFloat("renderElement_SpriteMaskPattern", bits);
          program.uploadUniforms(program.renderElementUniformBlock, this._data);
        }
        rhi.scissor(rects[i], rects[i + 1], rects[i + 2], rects[i + 3]);
        rhi.drawPrimitive(element.primitive, element.subPrimitive, program);
      }
    } finally {
      rhi.scissor(x, y, width, height);
    }
  };
}
