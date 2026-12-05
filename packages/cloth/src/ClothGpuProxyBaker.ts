import { Buffer, Matrix } from "@galacean/engine";
import { ClothGpuContext } from "./ClothGpuContext";
import { ClothTopology, bakeProxyGpuAttributes } from "./TopologyBaker";

export const GPU_PROXY_MIN_VERTICES = 256;

const PROXY_FS = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`;

function buildProxyVS(hasTangents: boolean): string {
  return `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 a_ProxyIds;
layout(location = 1) in vec2 a_ProxyBind;
${hasTangents ? "layout(location = 2) in vec4 a_ProxyTan;" : ""}
uniform highp sampler2D uProxyTex;
uniform int uActorBaseRow;
uniform float uWinding;
out vec3 v_OutPos;
out vec3 v_OutNorm;
${hasTangents ? "out vec4 v_OutTan;" : ""}

vec3 safeUnit(vec3 v, vec3 fallback) {
  float l2 = dot(v, v);
  return l2 > 1e-24 ? v * inversesqrt(l2) : fallback;
}

void main() {
  ivec3 rows = ivec3(a_ProxyIds.xyz) + ivec3(uActorBaseRow);
  vec3 a = texelFetch(uProxyTex, ivec2(0, rows.x), 0).xyz;
  vec3 b = texelFetch(uProxyTex, ivec2(0, rows.y), 0).xyz;
  vec3 c = texelFetch(uProxyTex, ivec2(0, rows.z), 0).xyz;
  vec3 na = texelFetch(uProxyTex, ivec2(1, rows.x), 0).xyz;
  vec3 nb = texelFetch(uProxyTex, ivec2(1, rows.y), 0).xyz;
  vec3 nc = texelFetch(uProxyTex, ivec2(1, rows.z), 0).xyz;

  vec3 ab = b - a;
  vec3 ac = c - a;
  float bu = a_ProxyBind.x;
  float bv = a_ProxyBind.y;
  vec3 p = a + ab * bu + ac * bv;
  ${
    hasTangents
      ? `
  vec3 fnUnit = safeUnit(cross(ab, ac) * uWinding, vec3(0.0, 1.0, 0.0));
  if (a_ProxyIds.w != 0.0) p += fnUnit * a_ProxyIds.w;`
      : `
  if (a_ProxyIds.w != 0.0) {
    vec3 fnUnit = safeUnit(cross(ab, ac) * uWinding, vec3(0.0, 1.0, 0.0));
    p += fnUnit * a_ProxyIds.w;
  }`
  }
  vec3 n = safeUnit(na * (1.0 - bu - bv) + nb * bu + nc * bv, vec3(0.0, 1.0, 0.0));
  v_OutPos = p;
  v_OutNorm = n;
  ${
    hasTangents
      ? `
  vec3 tRaw = ab * a_ProxyTan.x + ac * a_ProxyTan.y + fnUnit * a_ProxyTan.z;
  vec3 tOrtho = tRaw - n * dot(n, tRaw);
  vec3 fallbackAxis = abs(n.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  v_OutTan = vec4(safeUnit(tOrtho, safeUnit(cross(n, fallbackAxis), vec3(1.0, 0.0, 0.0))), a_ProxyTan.w);`
      : ""
  }
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`;
}

/** Per-cloth static Transform Feedback proxy binding attributes. */
export class ClothGpuProxyHandle {
  readonly simCount: number;
  readonly renderCount: number;
  readonly hasTangents: boolean;
  padding = 0;

  private readonly _ctx: ClothGpuContext;
  private _packed: Float32Array;
  private _vbo: WebGLBuffer | null = null;
  private _vao: WebGLVertexArrayObject | null = null;
  private _generation = -1;
  private _dirty = true;

  constructor(ctx: ClothGpuContext, render: ClothTopology, sim: ClothTopology, restWorld: Matrix, winding: number) {
    this._ctx = ctx;
    this.simCount = sim.localPositions.length / 3;
    this.renderCount = render.renderMap.length;
    this.hasTangents = !!render.tangents;
    const strideFloats = this.hasTangents ? 10 : 6;
    this._packed = new Float32Array(this.renderCount * strideFloats);
    this.rebuildRest(render, sim, restWorld, winding);
  }

  rebuildRest(render: ClothTopology, sim: ClothTopology, restWorld: Matrix, winding: number): void {
    const attrs = bakeProxyGpuAttributes(render, sim, restWorld, winding);
    this.padding = attrs.padding;
    const packed = this._packed;
    const stride = this.hasTangents ? 10 : 6;
    const ids = attrs.ids;
    const bind = attrs.bind;
    const tangents = attrs.tangents;
    for (let i = 0, n = this.renderCount; i < n; i++) {
      const dst = i * stride;
      const src4 = i * 4;
      packed[dst] = ids[src4];
      packed[dst + 1] = ids[src4 + 1];
      packed[dst + 2] = ids[src4 + 2];
      packed[dst + 3] = ids[src4 + 3];
      packed[dst + 4] = bind[i * 2];
      packed[dst + 5] = bind[i * 2 + 1];
      if (tangents) {
        packed[dst + 6] = tangents[src4];
        packed[dst + 7] = tangents[src4 + 1];
        packed[dst + 8] = tangents[src4 + 2];
        packed[dst + 9] = tangents[src4 + 3];
      }
    }
    this._dirty = true;
  }

  /** @internal */
  _bindVao(ctx: ClothGpuContext): WebGLVertexArrayObject {
    const gl = ctx.gl;
    if (this._generation !== ctx.generation || !this._vao || !this._vbo) {
      this._vbo = gl.createBuffer();
      this._vao = gl.createVertexArray();
      if (!this._vbo || !this._vao) throw new Error("Failed to create GPU proxy attribute buffers.");
      const strideBytes = (this.hasTangents ? 10 : 6) * 4;
      gl.bindVertexArray(this._vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this._packed, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, strideBytes, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 16);
      if (this.hasTangents) {
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, strideBytes, 24);
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this._generation = ctx.generation;
      this._dirty = false;
    } else if (this._dirty) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._packed);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this._dirty = false;
    }
    return this._vao;
  }

  destroy(): void {
    const vao = this._vao;
    const vbo = this._vbo;
    const generation = this._generation;
    this._vao = null;
    this._vbo = null;
    if (generation === this._ctx.generation) {
      this._ctx.deleteResource((gl) => {
        if (vao) gl.deleteVertexArray(vao);
        if (vbo) gl.deleteBuffer(vbo);
      });
    }
  }
}

export interface GpuProxyBakeTarget {
  readonly resource: Buffer;
  readonly winding: number;
  readonly simVertices: Float32Array;
  readonly proxy: ClothGpuProxyHandle;
}

const contextBatchers = new WeakMap<ClothGpuContext, ClothGpuProxyBatcher>();

export function getProxyBatcher(ctx: ClothGpuContext): ClothGpuProxyBatcher {
  let batcher = contextBatchers.get(ctx);
  if (!batcher) {
    batcher = new ClothGpuProxyBatcher(ctx);
    contextBatchers.set(ctx, batcher);
    ctx.registerDisposable(() => {
      batcher!.destroy();
      contextBatchers.delete(ctx);
    });
  }
  return batcher;
}

/**
 * Scene-shared Transform Feedback proxy surface baker.
 * Packs simulated coarse vertices (5.4 KB/cloth for 12x12) into a single RGBA32F
 * atlas and evaluates render-mesh vertices/normals/tangents straight into VBOs.
 */
export class ClothGpuProxyBatcher {
  private _tex: WebGLTexture | null = null;
  private _texRows = 0;
  private _staging = new Float32Array(0);
  private _generation = -1;

  constructor(private readonly _ctx: ClothGpuContext) {}

  flush(targets: readonly GpuProxyBakeTarget[]): void {
    const count = targets.length;
    if (!count || !this._ctx.isContextValid) return;
    const maxRows = Math.max(1, this._ctx.maxTextureSize);
    let cursor = 0;
    while (cursor < count) {
      let chunkRows = 0;
      let end = cursor;
      while (end < count) {
        const rows = targets[end].proxy.simCount;
        if (end > cursor && chunkRows + rows > maxRows) break;
        chunkRows += rows;
        end++;
      }
      this._flushChunk(targets, cursor, end, chunkRows);
      cursor = end;
    }
  }

  destroy(): void {
    const tex = this._tex;
    const generation = this._generation;
    this._tex = null;
    this._texRows = 0;
    if (generation === this._ctx.generation && tex) {
      this._ctx.deleteResource((gl) => gl.deleteTexture(tex));
    }
  }

  private _flushChunk(targets: readonly GpuProxyBakeTarget[], start: number, end: number, totalRows: number): void {
    const ctx = this._ctx;
    const gl = ctx.gl;
    if (this._generation !== ctx.generation || !this._tex || totalRows > this._texRows) {
      if (this._generation === ctx.generation && this._tex) {
        gl.deleteTexture(this._tex);
      }
      let nextRows = Math.max(totalRows, this._texRows * 2, 256);
      nextRows = Math.min(nextRows, Math.max(totalRows, ctx.maxTextureSize));
      this._tex = ctx.createFloatTex(2, nextRows, null);
      this._texRows = nextRows;
      this._generation = ctx.generation;
    }

    const neededFloats = totalRows * 8;
    if (this._staging.length < neededFloats) {
      this._staging = new Float32Array(neededFloats);
    }
    const staging = this._staging;

    let rowCursor = 0;
    for (let i = start; i < end; i++) {
      const target = targets[i];
      const sv = target.simVertices;
      const simCount = target.proxy.simCount;
      let dst = rowCursor * 8;
      for (let p = 0, src = 0; p < simCount; p++, src += 6, dst += 8) {
        staging[dst] = sv[src];
        staging[dst + 1] = sv[src + 1];
        staging[dst + 2] = sv[src + 2];
        staging[dst + 4] = sv[src + 3];
        staging[dst + 5] = sv[src + 4];
        staging[dst + 6] = sv[src + 5];
      }
      rowCursor += simCount;
    }

    ctx.beginPass(false);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, totalRows, gl.RGBA, gl.FLOAT, staging.subarray(0, neededFloats));

    const tf = ctx.transformFeedback;
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);

    let lastTanMode = -1;
    let locs: Record<"uProxyTex" | "uActorBaseRow" | "uWinding", WebGLUniformLocation | null> | null = null;
    let baseRow = 0;

    for (let i = start; i < end; i++) {
      const target = targets[i];
      const proxy = target.proxy;
      const glBuffer = ctx.getGLBuffer(target.resource);
      if (glBuffer) {
        const tanMode = proxy.hasTangents ? 1 : 0;
        if (tanMode !== lastTanMode) {
          lastTanMode = tanMode;
          const key = tanMode ? "proxy-bake-tan" : "proxy-bake";
          const varyings = tanMode ? ["v_OutPos", "v_OutNorm", "v_OutTan"] : ["v_OutPos", "v_OutNorm"];
          const prog = ctx.getProgram(key, buildProxyVS(!!tanMode), PROXY_FS, varyings);
          gl.useProgram(prog);
          locs = ctx.getUniformLocations(prog, ["uProxyTex", "uActorBaseRow", "uWinding"]);
          gl.uniform1i(locs.uProxyTex, 0);
        }
        const vao = proxy._bindVao(ctx);
        gl.bindVertexArray(vao);
        gl.uniform1i(locs!.uActorBaseRow, baseRow);
        gl.uniform1f(locs!.uWinding, target.winding);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, glBuffer);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, proxy.renderCount);
        gl.endTransformFeedback();
      }
      baseRow += proxy.simCount;
    }

    ctx.endPass(1, false);
  }
}
