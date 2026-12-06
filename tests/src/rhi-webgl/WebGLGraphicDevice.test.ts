import {
  Buffer,
  BufferBindFlag,
  BufferUsage,
  ColorWriteMask,
  CullMode,
  RenderTarget,
  ShaderData,
  ShaderDataGroup,
  Texture2D
} from "@galacean/engine-core";
import { Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("WebGLGraphicDevice external pass state invalidation", () => {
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

  it("unbinds ARRAY_BUFFER in Buffer.getData so Transform Feedback can bind immediately", () => {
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

  it("invalidates cached texture bindings and resets active unit to TEXTURE0", () => {
    const rhi = engine._hardwareRenderer;
    const tex = new Texture2D(engine, 2, 2);
    rhi.activeTexture(gl.TEXTURE0);
    rhi.bindTexture(tex._platformTexture);
    const glTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    expect(glTex).not.toBeNull();

    rhi.activeTexture(gl.TEXTURE1);
    rhi.bindTexture(tex._platformTexture);

    // Mutate raw GL texture bindings outside RHI cache.
    const rawTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, rawTex);

    rhi.invalidateTextureState(2);
    expect(gl.getParameter(gl.ACTIVE_TEXTURE)).toBe(gl.TEXTURE0);

    // Both cached slots must force re-binding in GL.
    rhi.bindTexture(tex._platformTexture);
    expect(gl.getParameter(gl.TEXTURE_BINDING_2D)).toBe(glTex);

    rhi.activeTexture(gl.TEXTURE1);
    rhi.bindTexture(tex._platformTexture);
    expect(gl.getParameter(gl.TEXTURE_BINDING_2D)).toBe(glTex);

    rhi.invalidateTextureState();
    gl.deleteTexture(rawTex);
    tex.destroy();
  });

  it("rebinds main framebuffer and invalidates viewport and scissor cache", () => {
    const rhi = engine._hardwareRenderer;
    const color = new Texture2D(engine, 16, 16);
    const rt = new RenderTarget(engine, 16, 16, color);

    rhi.activeRenderTarget(rt, new Vector4(0.25, 0.25, 0.5, 0.5), false);
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).not.toBeNull();
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);

    // Mutate raw FBO, viewport, and scissor outside RHI cache.
    const rawFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, rawFbo);
    gl.viewport(0, 0, 2, 2);
    gl.scissor(0, 0, 2, 2);

    rhi.invalidateRenderTargetState();
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBeNull();
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);

    // Setting the same viewport/scissor values cached prior to invalidation must update GL.
    rhi.viewport(4, 4, 8, 8);
    expect(Array.from(gl.getParameter(gl.VIEWPORT) as Int32Array)).toEqual([4, 4, 8, 8]);
    rhi.scissor(4, 4, 8, 8);
    expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
    expect(Array.from(gl.getParameter(gl.SCISSOR_BOX) as Int32Array)).toEqual([4, 4, 8, 8]);

    rhi.invalidateRenderTargetState();
    gl.deleteFramebuffer(rawFbo);
    rt.destroy();
    color.destroy();
  });

  it("disables raster/blend/depth/stencil states cleanly for offscreen passes", () => {
    const rhi = engine._hardwareRenderer;
    const RenderStateCtor = engine._lastRenderState.constructor as { new (): typeof engine._lastRenderState };
    const rs = new RenderStateCtor();
    rs.depthState.enabled = true;
    rs.rasterState.cullMode = CullMode.Back;
    rs.blendState.targetBlendState.enabled = true;
    rs.blendState.targetBlendState.colorWriteMask = ColorWriteMask.Red;
    rs.blendState.alphaToCoverage = true;
    rs.stencilState.enabled = true;
    rs._applyStates(engine, false, {}, new ShaderData(ShaderDataGroup.Material));

    expect(gl.isEnabled(gl.DEPTH_TEST)).toBe(true);
    expect(gl.isEnabled(gl.CULL_FACE)).toBe(true);
    expect(gl.isEnabled(gl.BLEND)).toBe(true);
    expect(gl.isEnabled(gl.SAMPLE_ALPHA_TO_COVERAGE)).toBe(true);
    expect(gl.isEnabled(gl.STENCIL_TEST)).toBe(true);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([true, false, false, false]);

    engine._lastRenderState._applyOffscreenDefaults(rhi);

    expect(gl.isEnabled(gl.DEPTH_TEST)).toBe(false);
    expect(gl.isEnabled(gl.CULL_FACE)).toBe(false);
    expect(gl.isEnabled(gl.BLEND)).toBe(false);
    expect(gl.isEnabled(gl.SAMPLE_ALPHA_TO_COVERAGE)).toBe(false);
    expect(gl.isEnabled(gl.STENCIL_TEST)).toBe(false);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([true, true, true, true]);
    expect(engine._lastRenderState.depthState.enabled).toBe(false);
    expect(engine._lastRenderState.rasterState._cullFaceEnable).toBe(false);
    expect(engine._lastRenderState.blendState.targetBlendState.enabled).toBe(false);
    expect(engine._lastRenderState.blendState.alphaToCoverage).toBe(false);
    expect(engine._lastRenderState.blendState.targetBlendState.colorWriteMask).toBe(ColorWriteMask.All);
    expect(engine._lastRenderState.stencilState.enabled).toBe(false);
  });
});
