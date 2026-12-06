import {
  Engine,
  EngineEventType,
  GLCapabilityType,
  IHardwareRenderer,
  IPlatformTransformFeedback
} from "@galacean/engine";

const engineContexts = new WeakMap<Engine, ClothGpuContext>();

/**
 * Engine-scoped WebGL2 helper managing capability probing, program cache,
 * context-loss invalidation, and RHI state synchronization.
 */
export class ClothGpuContext {
  readonly gl: WebGL2RenderingContext;
  readonly rhi: IHardwareRenderer;
  readonly canFloatFbo: boolean;
  readonly maxTextureSize: number;

  private readonly _engine: Engine;
  private readonly _programs = new Map<string, WebGLProgram>();
  private readonly _uniformCache = new Map<WebGLProgram, Record<string, WebGLUniformLocation | null>>();
  private readonly _disposables: (() => void)[] = [];
  private _emptyVao: WebGLVertexArrayObject | null = null;
  private _transformFeedback: IPlatformTransformFeedback | null = null;
  private _generation = 0;

  private readonly _onDeviceLost = (): void => {
    this._programs.clear();
    this._uniformCache.clear();
    this._emptyVao = null;
    this._transformFeedback = null;
    this._generation++;
  };

  private readonly _onShutdown = (): void => {
    this.destroy();
  };

  static get(engine: Engine): ClothGpuContext | null {
    let ctx = engineContexts.get(engine);
    if (ctx) return ctx;
    const rhi = engine._hardwareRenderer;
    if (!rhi?.supportsRendering) return null;
    const gl = rhi.gl;
    if (!gl || typeof gl.beginTransformFeedback !== "function") return null;
    ctx = new ClothGpuContext(engine, gl, rhi);
    engineContexts.set(engine, ctx);
    return ctx;
  }

  private constructor(engine: Engine, gl: WebGL2RenderingContext, rhi: IHardwareRenderer) {
    this._engine = engine;
    this.rhi = rhi;
    this.gl = gl;
    this.canFloatFbo = rhi.canIUse(GLCapabilityType.colorBufferFloat);
    this.maxTextureSize = rhi.capability.maxTextureSize;
    engine.on(EngineEventType.DeviceLost, this._onDeviceLost);
    engine.on(EngineEventType.Shutdown, this._onShutdown);
  }

  get generation(): number {
    return this._generation;
  }

  get isContextValid(): boolean {
    return !this._engine._isDeviceLost && !this.rhi.isContextLost();
  }

  get emptyVao(): WebGLVertexArrayObject {
    if (!this._emptyVao) {
      const vao = this.gl.createVertexArray();
      if (!vao) throw new Error("Failed to create WebGL2 VertexArrayObject for cloth GPU pass.");
      this._emptyVao = vao;
    }
    return this._emptyVao;
  }

  get transformFeedback(): IPlatformTransformFeedback {
    return (this._transformFeedback ??= this.rhi.createPlatformTransformFeedback());
  }

  getProgram(key: string, vsSource: string, fsSource: string, varyings?: readonly string[]): WebGLProgram {
    const program = this._programs.get(key);
    if (program) return program;

    const gl = this.gl;
    const prog = gl.createProgram();
    if (!prog) throw new Error(`Failed to create WebGLProgram (${key}).`);
    const vs = this._compileShader(gl.VERTEX_SHADER, vsSource, key);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSource, key);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (varyings) {
      gl.transformFeedbackVaryings(prog, varyings as string[], gl.INTERLEAVED_ATTRIBS);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Cloth GLSL link error (${key}): ${log}`);
    }
    this._programs.set(key, prog);
    return prog;
  }

  getUniformLocations<T extends string>(
    program: WebGLProgram,
    names: readonly T[]
  ): Record<T, WebGLUniformLocation | null> {
    let map = this._uniformCache.get(program);
    if (!map) {
      map = {};
      this._uniformCache.set(program, map);
    }
    const gl = this.gl;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (!(name in map)) {
        map[name] = gl.getUniformLocation(program, name);
      }
    }
    return map as Record<T, WebGLUniformLocation | null>;
  }

  createFloatTex(width: number, height: number, data: Float32Array | null = null): WebGLTexture {
    return this._createNearestClampedTexture(this.gl.TEXTURE_2D, (gl) => {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    });
  }

  createUInt2DArrayTex(width: number, height: number, layers: number, data: Uint32Array): WebGLTexture {
    return this._createNearestClampedTexture(this.gl.TEXTURE_2D_ARRAY, (gl) => {
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RG32UI, width, height, layers, 0, gl.RG_INTEGER, gl.UNSIGNED_INT, data);
    });
  }

  createRGBAUIntTex(width: number, height: number, data: Uint32Array): WebGLTexture {
    return this._createNearestClampedTexture(this.gl.TEXTURE_2D, (gl) => {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
    });
  }

  blitFboRegion(
    srcFbo: WebGLFramebuffer,
    dstFbo: WebGLFramebuffer,
    sx: number,
    sy: number,
    dx: number,
    dy: number,
    width: number,
    height: number
  ): void {
    const gl = this.gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, srcFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dstFbo);
    gl.blitFramebuffer(
      sx,
      sy,
      sx + width,
      sy + height,
      dx,
      dy,
      dx + width,
      dy + height,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST
    );
    this.rhi.invalidateRenderTargetState();
  }

  createFbo(textures: readonly WebGLTexture[]): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error("Failed to create WebGLFramebuffer for cloth.");
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const drawBuffers: number[] = [];
    for (let i = 0; i < textures.length; i++) {
      const attachment = gl.COLOR_ATTACHMENT0 + i;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, textures[i], 0);
      drawBuffers.push(attachment);
    }
    gl.drawBuffers(drawBuffers);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    this.rhi.invalidateRenderTargetState();
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo);
      throw new Error(`Cloth WebGL2 FBO incomplete: 0x${status.toString(16)}`);
    }
    return fbo;
  }

  beginFboPass(viewportW: number, viewportH: number): void {
    this._engine._lastRenderState._applyOffscreenDefaults(this.rhi);
    const gl = this.gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, viewportW, viewportH);
    gl.bindVertexArray(this.emptyVao);
  }

  endFboPass(maxTexUnits: number): void {
    this._unbindTextureUnitsAndProgram(maxTexUnits);
    this.rhi.invalidateRenderTargetState();
  }

  beginTransformFeedbackPass(): IPlatformTransformFeedback {
    this.rhi.enableRasterizerDiscard();
    const tf = this.transformFeedback;
    tf.bind();
    return tf;
  }

  endTransformFeedbackPass(maxTexUnits: number): void {
    this.rhi.disableRasterizerDiscard();
    if (this._transformFeedback) {
      this._transformFeedback.unbindBuffer(0);
      this._transformFeedback.unbind();
    }
    this._unbindTextureUnitsAndProgram(maxTexUnits);
  }

  unbindTexture2D(unit = 0): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.rhi.invalidateTextureState(unit + 1);
  }

  registerDisposable(cleanup: () => void): void {
    this._disposables.push(cleanup);
  }

  deleteResource(deleter: (gl: WebGL2RenderingContext) => void): void {
    if (this.isContextValid) {
      deleter(this.gl);
    }
  }

  destroy(): void {
    this._engine.off(EngineEventType.DeviceLost, this._onDeviceLost);
    this._engine.off(EngineEventType.Shutdown, this._onShutdown);
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i]();
    }
    this._disposables.length = 0;
    if (this.isContextValid) {
      const gl = this.gl;
      this._programs.forEach((program) => gl.deleteProgram(program));
      if (this._emptyVao) gl.deleteVertexArray(this._emptyVao);
      this._transformFeedback?.destroy();
    }
    this._programs.clear();
    this._uniformCache.clear();
    this._emptyVao = null;
    this._transformFeedback = null;
    engineContexts.delete(this._engine);
  }

  private _createNearestClampedTexture(target: number, upload: (gl: WebGL2RenderingContext) => void): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("Failed to allocate WebGL2 texture for cloth.");
    this.rhi.activeTexture(gl.TEXTURE0);
    gl.bindTexture(target, tex);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    upload(gl);
    gl.bindTexture(target, null);
    this.rhi.invalidateTextureState(1);
    return tex;
  }

  private _unbindTextureUnitsAndProgram(maxTexUnits: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
    for (let i = 0; i < maxTexUnits; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    }
    this.rhi.invalidateTextureState(maxTexUnits);
    gl.useProgram(null);
    this.rhi.invalidateShaderProgramState();
  }

  private _compileShader(type: number, source: string, key: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error(`Failed to allocate shader (${key}).`);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Cloth GLSL compile error (${key}): ${log}\n${source}`);
    }
    return shader;
  }
}
