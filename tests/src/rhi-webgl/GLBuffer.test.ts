import { Buffer, BufferBindFlag, BufferUsage } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("GLBuffer", () => {
  let engine: WebGLEngine;
  let gl: WebGL2RenderingContext;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });
    gl = engine._hardwareRenderer.gl;
  });

  afterAll(() => {
    engine.destroy();
  });

  it("unbinds buffer target in Buffer.getData so Transform Feedback can bind immediately", () => {
    const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, 16, BufferUsage.Dynamic);
    buffer.setData(new Float32Array([1, 2, 3, 4]));

    const out = new Float32Array(4);
    buffer.getData(out);
    expect([...out]).toEqual([1, 2, 3, 4]);
    expect(gl.getParameter(gl.ARRAY_BUFFER_BINDING)).toBeNull();

    const tf = engine._hardwareRenderer.createPlatformTransformFeedback();
    tf.bind();
    tf.bindBufferRange(0, buffer._platformBuffer, 0, buffer.byteLength);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    tf.unbindBuffer(0);
    tf.unbind();
    tf.destroy();
    buffer.destroy();
  });
});
