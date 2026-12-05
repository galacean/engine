import { Buffer, ColorWriteMask, Engine, EngineEventType, GLCapabilityType, IHardwareRenderer } from "@galacean/engine";

interface InternalRenderState {
  readonly depthState: { readonly enabled: boolean };
  readonly rasterState: { readonly _cullFaceEnable?: boolean };
  readonly blendState: {
    readonly targetBlendState: { readonly enabled: boolean; readonly colorWriteMask: ColorWriteMask };
  };
  readonly stencilState: { readonly enabled: boolean };
}

interface InternalWebGLRHI extends IHardwareRenderer {
  _mainFrameBuffer?: WebGLFramebuffer | null;
  _activeRenderTarget?: unknown;
  _activeTargetWidth?: number;
  _activeTargetHeight?: number;
  _activeIsFullViewport?: boolean;
  _scissorEnable?: boolean;
  _activeTextureID?: number;
  _activeTextures?: (unknown | null)[];
  _lastViewport?: { set(x: number, y: number, z: number, w: number): void };
}

interface InternalEngine {
  _hardwareRenderer: InternalWebGLRHI;
  _lastRenderState: InternalRenderState;
  _isDeviceLost: boolean;
}

const engineContexts = new WeakMap<Engine, ClothGpuContext>();

/**
 * Engine-scoped WebGL2 helper managing capability probing, program cache,
 * context-loss invalidation, and Galacean RHI state bracketing.
 */
export class ClothGpuContext {
  readonly gl: WebGL2RenderingContext;
  readonly canTransformFeedback: boolean;
  readonly canFloatFbo: boolean;
  readonly maxTextureSize: number;

  private readonly _engine: Engine & InternalEngine;
  private readonly _programs = new Map<string, WebGLProgram>();
  private readonly _uniformCache = new Map<WebGLProgram, Record<string, WebGLUniformLocation | null>>();
  private readonly _disposables: (() => void)[] = [];
  private _emptyVao: WebGLVertexArrayObject | null = null;
  private _transformFeedback: WebGLTransformFeedback | null = null;
  private _generation = 0;
  private _extGeneration = 0;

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
    const rhi = (engine as unknown as InternalEngine)._hardwareRenderer;
    if (!rhi?.supportsRendering) return null;
    const gl = rhi.gl;
    if (!gl || typeof gl.beginTransformFeedback !== "function") return null;
    ctx = new ClothGpuContext(engine as Engine & InternalEngine, gl, rhi);
    engineContexts.set(engine, ctx);
    return ctx;
  }

  private constructor(engine: Engine & InternalEngine, gl: WebGL2RenderingContext, rhi: InternalWebGLRHI) {
    this._engine = engine;
    this.gl = gl;
    this.canTransformFeedback = true;
    this.canFloatFbo = rhi.canIUse(GLCapabilityType.colorBufferFloat);
    this.maxTextureSize = rhi.capability.maxTextureSize;
    if (this.canFloatFbo) {
      gl.getExtension("EXT_color_buffer_float");
    }
    engine.on(EngineEventType.DeviceLost, this._onDeviceLost);
    engine.on(EngineEventType.Shutdown, this._onShutdown);
  }

  get generation(): number {
    return this._generation;
  }

  get isContextValid(): boolean {
    return !this._engine._isDeviceLost && !this.gl.isContextLost();
  }

  get emptyVao(): WebGLVertexArrayObject {
    if (!this._emptyVao) {
      const vao = this.gl.createVertexArray();
      if (!vao) throw new Error("Failed to create WebGL2 VertexArrayObject for cloth GPU pass.");
      this._emptyVao = vao;
    }
    return this._emptyVao;
  }

  get transformFeedback(): WebGLTransformFeedback {
    if (!this._transformFeedback) {
      const tf = this.gl.createTransformFeedback();
      if (!tf) throw new Error("Failed to create WebGL2 TransformFeedback for cloth GPU pass.");
      this._transformFeedback = tf;
    }
    return this._transformFeedback;
  }

  getGLBuffer(buffer: Buffer): WebGLBuffer | null {
    return (buffer._platformBuffer as { _glBuffer?: WebGLBuffer | null } | null)?._glBuffer ?? null;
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
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("Failed to allocate RGBA32F texture for cloth.");
    gl.activeTexture(gl.TEXTURE0);
    this._engine._hardwareRenderer._activeTextureID = gl.TEXTURE0;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this._clearTexUnitCache(0);
    return tex;
  }

  createUInt2DArrayTex(width: number, height: number, layers: number, data: Uint32Array): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("Failed to allocate RG32UI 2D array texture for cloth.");
    gl.activeTexture(gl.TEXTURE0);
    this._engine._hardwareRenderer._activeTextureID = gl.TEXTURE0;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RG32UI, width, height, layers, 0, gl.RG_INTEGER, gl.UNSIGNED_INT, data);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this._clearTexUnitCache(0);
    return tex;
  }

  createRGBAUIntTex(width: number, height: number, data: Uint32Array): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("Failed to allocate RGBA32UI texture for cloth.");
    gl.activeTexture(gl.TEXTURE0);
    this._engine._hardwareRenderer._activeTextureID = gl.TEXTURE0;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this._clearTexUnitCache(0);
    return tex;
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
    const rhi = this._engine._hardwareRenderer;
    if (rhi._scissorEnable) gl.disable(gl.SCISSOR_TEST);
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
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, rhi._mainFrameBuffer ?? null);
    if (rhi._scissorEnable) gl.enable(gl.SCISSOR_TEST);
  }

  createFbo(textures: readonly WebGLTexture[]): WebGLFramebuffer {
    const gl = this.gl;
    if (this.canFloatFbo && this._extGeneration !== this._generation) {
      gl.getExtension("EXT_color_buffer_float");
      this._extGeneration = this._generation;
    }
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
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._engine._hardwareRenderer._mainFrameBuffer ?? null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo);
      throw new Error(`Cloth WebGL2 FBO incomplete: 0x${status.toString(16)}`);
    }
    return fbo;
  }

  beginPass(fboMode: boolean, viewportW = 0, viewportH = 0): void {
    const gl = this.gl;
    const rhi = this._engine._hardwareRenderer;
    // Clear ARRAY_BUFFER binding left by Buffer.getData before binding TF buffers.
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    if (!fboMode) return;

    const rs = this._engine._lastRenderState;
    if (rs.depthState.enabled) gl.disable(gl.DEPTH_TEST);
    if (rs.rasterState._cullFaceEnable) gl.disable(gl.CULL_FACE);
    if (rs.blendState.targetBlendState.enabled) gl.disable(gl.BLEND);
    if (rs.stencilState.enabled) gl.disable(gl.STENCIL_TEST);
    if (rhi._scissorEnable) gl.disable(gl.SCISSOR_TEST);
    if (rs.blendState.targetBlendState.colorWriteMask !== ColorWriteMask.All) {
      gl.colorMask(true, true, true, true);
    }
    rhi.viewport(0, 0, viewportW, viewportH);
    gl.bindVertexArray(this.emptyVao);
  }

  endPass(maxTexUnits: number, fboMode: boolean): void {
    const gl = this.gl;
    const rhi = this._engine._hardwareRenderer;

    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);

    const activeTextures = rhi._activeTextures;
    for (let i = 0; i < maxTexUnits; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      if (activeTextures) activeTextures[i] = null;
    }
    gl.activeTexture(gl.TEXTURE0);
    rhi._activeTextureID = gl.TEXTURE0;

    gl.useProgram(null);
    rhi.invalidateShaderProgramState();

    if (!fboMode) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, rhi._mainFrameBuffer ?? null);
    rhi._activeRenderTarget = null;
    rhi._activeTargetWidth = 0;
    rhi._activeTargetHeight = 0;
    rhi._activeIsFullViewport = false;
    rhi._lastViewport?.set(null!, null!, null!, null!);

    const rs = this._engine._lastRenderState;
    if (rs.depthState.enabled) gl.enable(gl.DEPTH_TEST);
    if (rs.rasterState._cullFaceEnable) gl.enable(gl.CULL_FACE);
    if (rs.blendState.targetBlendState.enabled) gl.enable(gl.BLEND);
    if (rs.stencilState.enabled) gl.enable(gl.STENCIL_TEST);
    if (rhi._scissorEnable) gl.enable(gl.SCISSOR_TEST);
    const mask = rs.blendState.targetBlendState.colorWriteMask;
    if (mask !== ColorWriteMask.All) {
      gl.colorMask(
        (mask & ColorWriteMask.Red) !== 0,
        (mask & ColorWriteMask.Green) !== 0,
        (mask & ColorWriteMask.Blue) !== 0,
        (mask & ColorWriteMask.Alpha) !== 0
      );
    }
  }

  unbindTexture2D(unit = 0): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this._clearTexUnitCache(unit);
    if (unit !== 0) {
      gl.activeTexture(gl.TEXTURE0);
      this._engine._hardwareRenderer._activeTextureID = gl.TEXTURE0;
    }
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
      if (this._transformFeedback) gl.deleteTransformFeedback(this._transformFeedback);
    }
    this._programs.clear();
    this._uniformCache.clear();
    this._emptyVao = null;
    this._transformFeedback = null;
    engineContexts.delete(this._engine);
  }

  private _clearTexUnitCache(unitOffset: number): void {
    const rhi = this._engine._hardwareRenderer;
    const id = rhi._activeTextureID;
    const index = id ? id - this.gl.TEXTURE0 : unitOffset;
    if (rhi._activeTextures && index >= 0 && index < rhi._activeTextures.length) {
      rhi._activeTextures[index] = null;
    }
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
