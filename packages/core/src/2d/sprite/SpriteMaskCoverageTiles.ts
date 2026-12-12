import { getSpriteMaskPackPass, maskBitsPerPixel } from "./SpriteMaskCoverageShader";
import { Vector4 } from "@galacean/engine-math";
import { ShaderData } from "../../shader";
import { ShaderMacroCollection } from "../../shader/ShaderMacroCollection";
import { ShaderDataGroup } from "../../shader/enums/ShaderDataGroup";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import type { RenderElement } from "../../RenderPipeline/RenderElement";
import type { IHardwareRenderer } from "../../renderingHardwareInterface/IHardwareRenderer";
import { ConstantBufferBindingPoint } from "../../shader/enums/ConstantBufferBindingPoint";
import { ShaderBlockProperty } from "../../shader/ShaderBlockProperty";
import { ShaderFactory } from "../../shader/ShaderFactory";
import type { ShaderProgram } from "../../shader/ShaderProgram";
import type { RenderTarget } from "../../texture/RenderTarget";

const binding = ConstantBufferBindingPoint.SpriteMaskCoverage;
ShaderFactory.uniformBlockBindingMap[ShaderBlockProperty.getByName("SpriteMaskCoverageTile")._uniqueId] = binding;

/** Keep every fragment sampler available to the material. Pixel transfers and tile reads both stay on the GPU. */
export class SpriteMaskCoverageTiles {
  private readonly _data = new ShaderData(ShaderDataGroup.RenderElement);
  private static readonly _macros = new ShaderMacroCollection();
  private readonly _layout = new Vector4();
  private readonly _alignment: number;
  side = 0;
  private _blockBytes = 0;
  private _stride = 0;
  private _buffer?: WebGLBuffer;
  private _feedback?: WebGLTransformFeedback;
  private _size = 0;
  private _columns = 0;
  private _rows = 0;
  private _x = 0;
  private _y = 0;

  constructor(private readonly _rhi: IHardwareRenderer) {
    const gl = _rhi.gl;
    this._alignment = gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT);
  }

  update(target: RenderTarget, context: RenderContext, samples: number): void {
    const rhi = this._rhi,
      gl = rhi.gl;
    const { x, y, z: width, w: height } = context.pixelViewport;
    const bits = maskBitsPerPixel(samples);
    const side = (this.side = Math.max(
      32,
      Math.min(
        2 ** Math.ceil(Math.log2(Math.max(1, width, height))),
        2 ** Math.floor(Math.log2(Math.sqrt((rhi.maxUniformBlockSize * 8) / bits)))
      )
    ));
    this._blockBytes = (side * side * bits) / 8;
    this._stride = Math.ceil(this._blockBytes / this._alignment) * this._alignment;
    this._x = Math.floor(Math.max(0, x) / side) * side;
    this._y = Math.floor(Math.max(0, y) / side) * side;
    this._columns = Math.max(0, Math.ceil((Math.min(target.width, x + width) - this._x) / side));
    this._rows = Math.max(0, Math.ceil((Math.min(target.height, y + height) - this._y) / side));
    const size = this._rows * this._columns * this._stride;
    if (!size) return;
    this._layout.set(this._x, this._y, this._columns, 0);
    this._data.setVector4("renderElement_SpriteMaskTileLayout", this._layout);
    this._data.setTexture("renderElement_SpriteMaskCoverage", target.getColorTexture(0));
    const pass = getSpriteMaskPackPass(side, samples, this._stride / 4);
    const program = pass._getShaderProgram(context.camera.engine, SpriteMaskCoverageTiles._macros, ["packedMaskWord"]);
    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.renderElementUniformBlock, this._data);
    const previous = gl.getParameter(gl.TRANSFORM_FEEDBACK_BINDING),
      buffer = gl.getParameter(gl.TRANSFORM_FEEDBACK_BUFFER_BINDING);
    const wasDiscarding = gl.isEnabled(gl.RASTERIZER_DISCARD);
    try {
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, (this._feedback ??= gl.createTransformFeedback()!));
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, (this._buffer ??= gl.createBuffer()!));
      if (this._size < size) {
        gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, size, gl.STREAM_COPY);
        this._size = size;
      }
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, this._buffer);
      if (!wasDiscarding) rhi.enableRasterizerDiscard();
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, size / 4);
      gl.endTransformFeedback();
    } finally {
      if (!wasDiscarding) rhi.disableRasterizerDiscard();
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, previous);
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, buffer);
      this._data.setTexture("renderElement_SpriteMaskCoverage", null);
    }
  }

  readonly draw = (context: RenderContext, element: RenderElement, program: ShaderProgram): void => {
    const { _rhi: rhi, side } = this;
    const gl = rhi.gl;
    const { x, y, z: width, w: height } = context.pixelViewport;
    // The engine exclusively allocates this binding point. Restore any native interop bindings on exit.
    const previous = gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, binding);
    const start = previous ? gl.getIndexedParameter(gl.UNIFORM_BUFFER_START, binding) : 0;
    const size = previous ? gl.getIndexedParameter(gl.UNIFORM_BUFFER_SIZE, binding) : 0;
    const generic = gl.getParameter(gl.UNIFORM_BUFFER_BINDING);
    try {
      let offset = 0;
      for (let j = 0; j < this._rows; j++) {
        const top = this._y + j * side;
        const bottom = Math.max(top, y);
        for (let i = 0; i < this._columns; i++, offset += this._stride) {
          const left = this._x + i * side;
          const begin = Math.max(left, x);
          rhi.scissor(
            begin,
            bottom,
            Math.min(left + side, x + width) - begin,
            Math.min(top + side, y + height) - bottom
          );
          gl.bindBufferRange(gl.UNIFORM_BUFFER, binding, this._buffer!, offset, this._blockBytes);
          rhi.drawPrimitive(element.primitive, element.subPrimitive, program);
        }
      }
    } finally {
      rhi.scissor(x, y, width, height);
      if (size) gl.bindBufferRange(gl.UNIFORM_BUFFER, binding, previous, start, size);
      else gl.bindBufferBase(gl.UNIFORM_BUFFER, binding, previous);
      gl.bindBuffer(gl.UNIFORM_BUFFER, generic);
    }
  };

  readonly release = (): void => {
    if (this._buffer) this._rhi.gl.deleteBuffer(this._buffer);
    if (this._feedback) this._rhi.gl.deleteTransformFeedback(this._feedback);
    this._feedback = undefined;
    this._buffer = undefined;
    this._size = 0;
  };
}
