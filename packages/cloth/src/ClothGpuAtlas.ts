import { Buffer, Entity, MeshRenderer, MeshTopology } from "@galacean/engine";
import { ClothGpuContext } from "./ClothGpuContext";
import {
  FULLSCREEN_VS,
  TF_EMPTY_FS,
  buildGridBakeVS,
  buildIntegrateFS,
  buildJacobiFS,
  buildMeshBakeVS
} from "./ClothGpuShaders";
import { ADJ_TEX_WIDTH, DirectAtlasKey, SharedMeshTopology } from "./ClothGpuTopology";

export const DYN_TEX_WIDTH = 8;
const MAX_ATLAS_TILES = 16;
const VBD_GAMMA = 0.72;
const VBD_BETA = 0.25;
const VBD_ITERS = 3;

const INT_UNIFORMS = [
  "uPos",
  "uPrev",
  "uPinLocal",
  "uPinMeta",
  "uDynTex",
  "uSkinTex",
  "uAeroTriTex",
  "uAeroSliceTex",
  "uClothDim",
  "uTilesX",
  "uSubIndex"
] as const;

const JAC_UNIFORMS = [
  "uPos",
  "uPrevIter",
  "uPred",
  "uPrevSub",
  "uTether",
  "uPinLocal",
  "uPinMeta",
  "uDynTex",
  "uSkinTex",
  "uNbr",
  "uClothDim",
  "uTilesX",
  "uSubIndex",
  "uApplyPost",
  "uGamma",
  "uBeta",
  "uDx",
  "uDy",
  "uDiag",
  "uKnightX",
  "uKnightY"
] as const;

const BAKE_UNIFORMS = [
  "uPos",
  "uTriAdj",
  "uTriGrad",
  "uClothDim",
  "uTileW",
  "uTileOffset",
  "uWinding",
  "uUvOrigin",
  "uUvStep"
] as const;

export interface GpuDirectTile {
  tileId: number;
  atlas: ClothGpuAtlas | null;
  readonly key: DirectAtlasKey;
  readonly shared: SharedMeshTopology;
  readonly particleCount: number;
  readonly initPos: Float32Array;
  readonly tetherAnchors: Uint32Array;
  readonly tetherLengths: Float32Array;
  readonly pinLocalData: Float32Array;
  readonly pinMetaData: Float32Array;
  readonly pinTargets: Entity[];
  readonly skinData: Float32Array | null;
  readonly hasSkinnedTargets: boolean;
  readonly skinBoneCount: number;
  readonly colliderCount: number;
  readonly zoneCount: number;
  steps: number;
  readonly consumed: number;
  readonly aeroActive: boolean;
  readonly followActive: boolean;
  winding: number;
  readonly hasInertia: boolean;
  writeDynTileData(
    dyn: Float32Array,
    tileRowBase: number,
    colliderStart: number,
    pinBaseRow: number,
    zoneStart: number,
    boneBaseRow: number
  ): void;
  advanceHistories(t: number, renderer: MeshRenderer): void;
  _bindBakeVao(ctx: ClothGpuContext): WebGLVertexArrayObject | null;
}

export interface GpuDirectStepSurface {
  readonly resource: Buffer;
  readonly renderer: MeshRenderer;
  readonly backend: GpuDirectTile;
}

/** Shared WebGL2 FBO atlas solving up to 16 same-topology cloths together in batched passes. */
export class ClothGpuAtlas {
  private readonly _slots: (GpuDirectTile | null)[] = [];
  private _capacity = 0;
  private _tilesX = 1;
  private _tilesY = 1;
  private _texW = 0;
  private _texH = 0;
  private _generation = -1;
  private _allocated = false;

  // Ping-pong 6 RGBA32F position buffers
  private readonly _tex: (WebGLTexture | null)[] = [null, null, null, null, null, null];
  private readonly _fbos: (WebGLFramebuffer | null)[] = [null, null, null, null, null, null];
  private readonly _mrtFboCache = new Map<number, WebGLFramebuffer>();
  private _sPrev = 0;
  private _sCur = 1;
  private _sPred = 1;
  private _sPrevIt = 1;

  // Per-tile textures (allocated at full atlas dimensions)
  private _tetherTex: WebGLTexture | null = null;
  private _pinLocalTex: WebGLTexture | null = null;
  private _pinMetaTex: WebGLTexture | null = null;
  private _skinTex: WebGLTexture | null = null;
  private _hasSkinStorage = false;
  private _dynTex: WebGLTexture | null = null;
  private _dynRows = 0;
  private _dynStaging = new Float32Array(0);
  private readonly _colStarts = new Int32Array(MAX_ATLAS_TILES);
  private readonly _pinStarts = new Int32Array(MAX_ATLAS_TILES);
  private readonly _zoneStarts = new Int32Array(MAX_ATLAS_TILES);
  private readonly _boneStarts = new Int32Array(MAX_ATLAS_TILES);

  // Shared topology textures (1x tile size, allocated once when atlas initializes)
  private _nbrTex: WebGLTexture | null = null;
  private _triAdjTex: WebGLTexture | null = null;
  private _triGradTex: WebGLTexture | null = null;
  private _aeroSliceTex: WebGLTexture | null = null;
  private _aeroTriTex: WebGLTexture | null = null;

  constructor(
    private readonly _ctx: ClothGpuContext,
    readonly key: DirectAtlasKey,
    readonly shared: SharedMeshTopology
  ) {}

  get activeCount(): number {
    let n = 0;
    for (let i = 0; i < this._slots.length; i++) if (this._slots[i]) n++;
    return n;
  }

  hasCapacity(): boolean {
    if (this._slots.length < MAX_ATLAS_TILES) return true;
    for (let i = 0; i < MAX_ATLAS_TILES; i++) {
      if (!this._slots[i]) return true;
    }
    return false;
  }

  addHandle(handle: GpuDirectTile): number {
    let slot = -1;
    for (let i = 0; i < this._slots.length; i++) {
      if (!this._slots[i]) {
        slot = i;
        break;
      }
    }
    if (slot === -1) {
      if (this._slots.length >= MAX_ATLAS_TILES) {
        throw new Error("ClothGpuAtlas capacity exceeded.");
      }
      slot = this._slots.length;
      this._slots.push(handle);
    } else {
      this._slots[slot] = handle;
    }
    handle.atlas = this;
    handle.tileId = slot;

    if (this._allocated) {
      const needed = this._slots.length;
      if (needed > this._capacity) {
        this._resizeAtlas(needed, slot);
      }
      this._uploadTileAll(handle);
    }
    return slot;
  }

  removeHandle(handle: GpuDirectTile): void {
    const slot = handle.tileId;
    if (slot >= 0 && slot < this._slots.length && this._slots[slot] === handle) {
      this._slots[slot] = null;
    }
    handle.tileId = -1;
  }

  markTileStaticDirty(handle: GpuDirectTile): void {
    if (!this._allocated || !this._ctx.isContextValid) return;
    if (this._generation !== this._ctx.generation) return;
    this._uploadTileStatic(handle);
  }

  markTileSkinDirty(handle: GpuDirectTile): void {
    if (!this._allocated || !this._ctx.isContextValid) return;
    if (this._generation !== this._ctx.generation) return;
    if (handle.hasSkinnedTargets && !this._hasSkinStorage) {
      this._allocateSkinTex();
    }
    if (this._skinTex) {
      this._uploadTileSkin(handle);
    }
  }

  uploadTileReset(handle: GpuDirectTile): void {
    if (!this._ctx.isContextValid) return;
    this._ensureReady();
    this._uploadTileRgba32f(handle, handle.initPos);
    this._uploadTileStatic(handle);
    if (handle.hasSkinnedTargets) this.markTileSkinDirty(handle);
  }

  /** Upload live deformed particle positions (XYZ) into prev & cur ring buffers, keeping `initPos` as rest. */
  uploadTileLivePositions(handle: GpuDirectTile, livePos: Float32Array): void {
    if (!this._ctx.isContextValid) return;
    this._ensureReady();
    const { tileW, tileH, particleCount } = this.shared;
    const rgba = new Float32Array(tileW * tileH * 4);
    for (let p = 0; p < particleCount; p++) {
      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      rgba[o] = livePos[p * 3];
      rgba[o + 1] = livePos[p * 3 + 1];
      rgba[o + 2] = livePos[p * 3 + 2];
      rgba[o + 3] = handle.initPos[o + 3];
    }
    this._uploadTileRgba32f(handle, rgba);
  }

  copyTileCurToPrev(handle: GpuDirectTile): void {
    if (!this._allocated || !this._ctx.isContextValid || this._generation !== this._ctx.generation) return;
    const { tileW, tileH } = this.shared;
    const tx = (handle.tileId % this._tilesX) * tileW;
    const ty = Math.floor(handle.tileId / this._tilesX) * tileH;
    this._ctx.blitFboRegion(this._fbos[this._sCur]!, this._fbos[this._sPrev]!, tx, ty, tx, ty, tileW, tileH);
  }

  /** Step a list of active tiles and TF-bake only those with `steps > 0` (or `forceBakeAll`). */
  stepAndBake(surfaces: readonly GpuDirectStepSurface[], forceBakeAll = false): void {
    if (!this._ctx.isContextValid || !surfaces.length) return;
    this._ensureReady();

    // Update dynamic skin storage if any new handle enabled skinned targets
    if (!this._hasSkinStorage) {
      for (let i = 0; i < this._slots.length; i++) {
        const h = this._slots[i];
        if (h?.hasSkinnedTargets) {
          this._allocateSkinTex();
          for (let j = 0; j < this._slots.length; j++) {
            const s = this._slots[j];
            if (s?.hasSkinnedTargets) this._uploadTileSkin(s);
          }
          break;
        }
      }
    }

    let maxSteps = 0;
    let firstPositiveSteps = -1;
    let hasAero = false;
    let hasFollow = false;
    let hasMixedSteps = false;

    for (let i = 0; i < this._slots.length; i++) {
      const h = this._slots[i];
      if (!h) continue;
      if (h.steps > maxSteps) maxSteps = h.steps;
      if (h.steps > 0) {
        if (firstPositiveSteps === -1) firstPositiveSteps = h.steps;
        else if (h.steps !== firstPositiveSteps) hasMixedSteps = true;
        if (h.aeroActive) hasAero = true;
        if (h.followActive) hasFollow = true;
      } else if (h.hasInertia) {
        // Non-sleeping active cloth taking 0 steps this frame preserves separate prev/cur history.
        hasMixedSteps = true;
      }
    }

    // Zero steps: still run TF bake if forceBakeAll (e.g. first-frame publish / reset)
    if (maxSteps === 0) {
      if (forceBakeAll) this.bakeSurfaces(surfaces);
      return;
    }

    const ctx = this._ctx;
    const gl = ctx.gl;
    const useMrtFusion = !hasAero && !hasFollow;
    const grid = this.shared.grid;
    const { tileW, tileH } = this.shared;
    const hasSkin = this._hasSkinStorage;

    // Pack dynamic per-frame data into uDynTex (4 tile rows + colliders + pins + zones + bones)
    const slotCount = this._slots.length;
    let dynRow = slotCount * 4;
    const colStarts = this._colStarts;
    const pinStarts = this._pinStarts;
    const zoneStarts = this._zoneStarts;
    const boneStarts = this._boneStarts;

    for (let i = 0; i < slotCount; i++) {
      const h = this._slots[i];
      if (!h) continue;
      colStarts[i] = dynRow;
      dynRow += h.colliderCount;
      pinStarts[i] = dynRow;
      dynRow += h.pinTargets.length;
      zoneStarts[i] = dynRow;
      dynRow += h.zoneCount;
      boneStarts[i] = dynRow;
      dynRow += h.skinBoneCount;
    }
    const totalDynRows = Math.max(1, dynRow);
    const neededDynFloats = totalDynRows * DYN_TEX_WIDTH * 4;
    if (this._dynStaging.length < neededDynFloats) {
      this._dynStaging = new Float32Array(neededDynFloats);
    }
    this._dynStaging.fill(0, 0, neededDynFloats);
    for (let i = 0; i < slotCount; i++) {
      const h = this._slots[i];
      if (!h) continue;
      h.writeDynTileData(this._dynStaging, i * 4, colStarts[i], pinStarts[i], zoneStarts[i], boneStarts[i]);
    }

    if (!this._dynTex || totalDynRows > this._dynRows) {
      if (this._dynTex) gl.deleteTexture(this._dynTex);
      this._dynRows = Math.max(totalDynRows, 32);
      this._dynTex = ctx.createFloatTex(DYN_TEX_WIDTH, this._dynRows, null);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._dynTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      DYN_TEX_WIDTH,
      totalDynRows,
      gl.RGBA,
      gl.FLOAT,
      this._dynStaging.subarray(0, neededDynFloats)
    );
    ctx.unbindTexture2D(0);

    // Compile/fetch programs once before render pass loop
    const intKey = `gpu-int:${grid ? "g" : "m"}:${hasAero ? 1 : 0}:${hasSkin ? 1 : 0}:${hasMixedSteps ? 1 : 0}`;
    const intProg = ctx.getProgram(
      intKey,
      FULLSCREEN_VS,
      buildIntegrateFS({ isGrid: !!grid, hasAero, hasSkinned: hasSkin, mixedSteps: hasMixedSteps })
    );
    const intLocs = ctx.getUniformLocations(intProg, INT_UNIFORMS);
    const strideKey = grid ? this.shared.skipStrides.join(",") : `m${this.shared.graphLayers}`;
    const jacKey = `gpu-jac:${strideKey}:${hasSkin ? 1 : 0}:0:${hasMixedSteps ? 1 : 0}`;
    const jacProg = ctx.getProgram(
      jacKey,
      FULLSCREEN_VS,
      buildJacobiFS({
        grid,
        skipStrides: this.shared.skipStrides,
        hasSkinned: hasSkin,
        fusedMrt: false,
        mixedSteps: hasMixedSteps
      })
    );
    const jacLocs = ctx.getUniformLocations(jacProg, JAC_UNIFORMS);
    const jacMrtProg =
      useMrtFusion && maxSteps > 1
        ? ctx.getProgram(
            `gpu-jac:${strideKey}:${hasSkin ? 1 : 0}:1:${hasMixedSteps ? 1 : 0}`,
            FULLSCREEN_VS,
            buildJacobiFS({
              grid,
              skipStrides: this.shared.skipStrides,
              hasSkinned: hasSkin,
              fusedMrt: true,
              mixedSteps: hasMixedSteps
            })
          )
        : null;
    const jacMrtLocs = jacMrtProg ? ctx.getUniformLocations(jacMrtProg, JAC_UNIFORMS) : null;

    ctx.beginFboPass(this._texW, this._texH);

    const iters = this.shared.particleCount >= 32768 ? 2 : VBD_ITERS;
    let activeProg: WebGLProgram | null = null;
    for (let s = 0; s < maxSteps; s++) {
      if (!useMrtFusion || s === 0) {
        const predWrite = this._freeSlot(this._sPrev, this._sCur, -1, -1);
        const prevWrite = hasMixedSteps ? this._freeSlot(this._sPrev, this._sCur, predWrite, -1) : this._sCur;
        const fbo = hasMixedSteps ? this._getMrtFbo(predWrite, prevWrite) : this._fbos[predWrite];
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.useProgram(intProg);
        activeProg = intProg;

        this._bindTex(0, this._tex[this._sCur]!, intLocs.uPos);
        this._bindTex(1, this._tex[this._sPrev]!, intLocs.uPrev);
        this._bindTex(2, this._pinLocalTex!, intLocs.uPinLocal);
        this._bindTex(3, this._pinMetaTex!, intLocs.uPinMeta);
        this._bindTex(4, this._dynTex!, intLocs.uDynTex);
        if (hasSkin) this._bindTex(5, this._skinTex!, intLocs.uSkinTex);
        if (!grid && hasAero) {
          this._bindTex(6, this._aeroTriTex!, intLocs.uAeroTriTex);
          this._bindTex(7, this._aeroSliceTex!, intLocs.uAeroSliceTex);
        }
        gl.uniform2i(intLocs.uClothDim, tileW, tileH);
        gl.uniform1i(intLocs.uTilesX, this._tilesX);
        gl.uniform1i(intLocs.uSubIndex, s);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        this._sPrev = prevWrite;
        this._sPred = predWrite;
        this._sCur = predWrite;
        this._sPrevIt = predWrite;
      }

      for (let k = 0; k < iters; k++) {
        const isLastIter = k === iters - 1;
        const fuseNow = useMrtFusion && isLastIter && s < maxSteps - 1;
        const prog = fuseNow && jacMrtProg ? jacMrtProg : jacProg;
        const locs = fuseNow && jacMrtLocs ? jacMrtLocs : jacLocs;
        if (activeProg !== prog) {
          gl.useProgram(prog);
          activeProg = prog;
          this._bindCommonJacUniforms(locs);
        }

        if (fuseNow && jacMrtProg) {
          const wSlot = this._freeSlot(this._sPrev, this._sPred, this._sCur, this._sPrevIt);
          const nextPredSlot = this._freeSlot(this._sPrev, this._sPred, this._sCur, this._sPrevIt, wSlot);
          gl.bindFramebuffer(gl.FRAMEBUFFER, this._getMrtFbo(wSlot, nextPredSlot));
          this._bindTex(0, this._tex[this._sCur]!, locs.uPos);
          this._bindTex(1, this._tex[this._sPrevIt]!, locs.uPrevIter);
          this._bindTex(2, this._tex[this._sPred]!, locs.uPred);
          this._bindTex(3, this._tex[this._sPrev]!, locs.uPrevSub);
          gl.uniform1i(locs.uSubIndex, s);
          gl.uniform1i(locs.uApplyPost, 1);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          this._sPrev = wSlot;
          this._sPred = nextPredSlot;
          this._sCur = nextPredSlot;
          this._sPrevIt = nextPredSlot;
        } else {
          const wSlot = this._freeSlot(this._sPrev, this._sPred, this._sCur, this._sPrevIt);
          gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbos[wSlot]);
          this._bindTex(0, this._tex[this._sCur]!, locs.uPos);
          this._bindTex(1, this._tex[this._sPrevIt]!, locs.uPrevIter);
          this._bindTex(2, this._tex[this._sPred]!, locs.uPred);
          this._bindTex(3, this._tex[this._sPrev]!, locs.uPrevSub);
          gl.uniform1i(locs.uSubIndex, s);
          gl.uniform1i(locs.uApplyPost, isLastIter ? 1 : 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          this._sPrevIt = this._sCur;
          this._sCur = wSlot;
        }
      }
    }

    // End FBO phase cleanly before running Transform Feedback VBO bake
    ctx.endFboPass(10);
    this.bakeSurfaces(surfaces, !forceBakeAll);
    for (let i = 0; i < surfaces.length; i++) {
      const s = surfaces[i];
      if (s.backend.steps > 0) {
        s.backend.advanceHistories(s.backend.consumed, s.renderer);
      }
    }
    for (let i = 0; i < slotCount; i++) {
      const h = this._slots[i];
      if (h) h.steps = 0;
    }
  }

  bakeSurfaces(surfaces: readonly GpuDirectStepSurface[], onlyStepped = false): void {
    if (!surfaces.length || !this._ctx.isContextValid) return;
    this._ensureReady();
    const ctx = this._ctx;
    const gl = ctx.gl;
    const { grid, hasTangents, tileW, tileH, renderCount } = this.shared;
    const varyings = hasTangents ? ["v_OutPos", "v_OutNorm", "v_OutTan"] : ["v_OutPos", "v_OutNorm"];
    const key = grid ? `gpu-bake-grid:${hasTangents ? 1 : 0}` : `gpu-bake-mesh:${hasTangents ? 1 : 0}`;
    const vs = grid ? buildGridBakeVS(hasTangents) : buildMeshBakeVS(hasTangents);
    const prog = ctx.getProgram(key, vs, TF_EMPTY_FS, varyings);
    const locs = ctx.getUniformLocations(prog, BAKE_UNIFORMS);

    const tf = ctx.beginTransformFeedbackPass();
    gl.useProgram(prog);
    this._bindTex(0, this._tex[this._sCur]!, locs.uPos);
    if (grid) {
      gl.uniform2i(locs.uClothDim, tileW, tileH);
      if (hasTangents) {
        gl.uniform2f(locs.uUvOrigin, grid.uvOriginX, grid.uvOriginY);
        gl.uniform2f(locs.uUvStep, grid.uvStepU, grid.uvStepV);
      }
    } else {
      this._bindTex(1, this._triAdjTex!, locs.uTriAdj);
      if (hasTangents) this._bindTex(2, this._triGradTex!, locs.uTriGrad);
      gl.uniform1i(locs.uTileW, tileW);
    }
    const emptyVao = ctx.emptyVao;

    for (let i = 0; i < surfaces.length; i++) {
      const s = surfaces[i];
      const h = s.backend;
      if (onlyStepped && h.steps === 0) continue;
      if (s.resource.byteLength === 0) continue;
      const vao = h._bindBakeVao(ctx) ?? emptyVao;
      gl.bindVertexArray(vao);
      const tx = (h.tileId % this._tilesX) * tileW;
      const ty = Math.floor(h.tileId / this._tilesX) * tileH;
      gl.uniform2i(locs.uTileOffset, tx, ty);
      gl.uniform1f(locs.uWinding, h.winding);
      tf.bindBufferRange(0, s.resource._platformBuffer, 0, s.resource.byteLength);
      tf.begin(MeshTopology.Points);
      gl.drawArrays(gl.POINTS, 0, renderCount);
      tf.end();
    }

    ctx.endTransformFeedbackPass(3);
  }

  destroy(): void {
    this._releaseGLResources();
    this._slots.length = 0;
    this._allocated = false;
  }

  private _bindCommonJacUniforms(locs: Record<(typeof JAC_UNIFORMS)[number], WebGLUniformLocation | null>): void {
    const gl = this._ctx.gl;
    const grid = this.shared.grid;
    this._bindTex(4, this._tetherTex!, locs.uTether);
    this._bindTex(5, this._pinLocalTex!, locs.uPinLocal);
    this._bindTex(6, this._pinMetaTex!, locs.uPinMeta);
    this._bindTex(7, this._dynTex!, locs.uDynTex);
    if (this._hasSkinStorage && this._skinTex) {
      this._bindTex(8, this._skinTex, locs.uSkinTex);
    }
    if (!grid && this._nbrTex) {
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._nbrTex);
      if (locs.uNbr) gl.uniform1i(locs.uNbr, 9);
    }
    gl.uniform2i(locs.uClothDim, this.shared.tileW, this.shared.tileH);
    gl.uniform1i(locs.uTilesX, this._tilesX);
    gl.uniform1f(locs.uGamma, VBD_GAMMA);
    gl.uniform1f(locs.uBeta, VBD_BETA);
    if (grid) {
      gl.uniform1f(locs.uDx, grid.dx);
      gl.uniform1f(locs.uDy, grid.dy);
      gl.uniform1f(locs.uDiag, Math.hypot(grid.dx, grid.dy));
      gl.uniform1f(locs.uKnightX, Math.hypot(2 * grid.dx, grid.dy));
      gl.uniform1f(locs.uKnightY, Math.hypot(grid.dx, 2 * grid.dy));
    }
  }

  private _bindTex(unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null): void {
    const gl = this._ctx.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (loc) gl.uniform1i(loc, unit);
  }

  private _ensureReady(): void {
    if (this._allocated && this._generation === this._ctx.generation) {
      const needed = Math.max(1, this._slots.length);
      if (needed > this._capacity) {
        this._resizeAtlas(needed, -1);
      }
      return;
    }

    if (this._allocated && this._generation !== this._ctx.generation) {
      // Context lost: forget stale GL names without deleting them.
      this._clearGLRefs();
    }

    const needed = Math.max(1, this._slots.length);
    const { tilesX, tilesY, capacity } = this._computeDims(needed);
    this._capacity = capacity;
    this._tilesX = tilesX;
    this._tilesY = tilesY;
    this._texW = tilesX * this.shared.tileW;
    this._texH = tilesY * this.shared.tileH;
    this._generation = this._ctx.generation;
    this._sPrev = 0;
    this._sCur = 1;
    this._sPred = 1;
    this._sPrevIt = 1;

    const ctx = this._ctx;
    for (let i = 0; i < 6; i++) {
      this._tex[i] = ctx.createFloatTex(this._texW, this._texH, null);
      this._fbos[i] = ctx.createFbo([this._tex[i]!]);
    }
    this._tetherTex = ctx.createFloatTex(this._texW, this._texH, null);
    this._pinLocalTex = ctx.createFloatTex(this._texW, this._texH, null);
    this._pinMetaTex = ctx.createFloatTex(this._texW, this._texH, null);

    let anySkin = false;
    for (let i = 0; i < this._slots.length; i++) {
      if (this._slots[i]?.hasSkinnedTargets) {
        anySkin = true;
        break;
      }
    }
    this._hasSkinStorage = anySkin;
    this._skinTex = anySkin ? ctx.createFloatTex(this._texW * 5, this._texH, null) : null;

    if (!this.shared.grid) {
      const s = this.shared;
      this._nbrTex = ctx.createUInt2DArrayTex(s.tileW, s.tileH, s.graphLayers, s.nbrData!);
      const adjH = s.triAdjData!.length / (ADJ_TEX_WIDTH * 4);
      this._triAdjTex = ctx.createRGBAUIntTex(ADJ_TEX_WIDTH, adjH, s.triAdjData!);
      if (s.triGradData) {
        const gradH = s.triGradData.length / (ADJ_TEX_WIDTH * 4);
        this._triGradTex = ctx.createFloatTex(ADJ_TEX_WIDTH, gradH, s.triGradData);
      }
      this._aeroSliceTex = ctx.createRGBAUIntTex(s.tileW, s.tileH, s.aeroSliceData!);
      const aeroH = s.aeroTriData!.length / (ADJ_TEX_WIDTH * 4);
      this._aeroTriTex = ctx.createRGBAUIntTex(ADJ_TEX_WIDTH, aeroH, s.aeroTriData!);
    }

    this._allocated = true;
    for (let i = 0; i < this._slots.length; i++) {
      const h = this._slots[i];
      if (h) this._uploadTileAll(h);
    }
  }

  private _computeDims(count: number): { tilesX: number; tilesY: number; capacity: number } {
    if (count <= 1) return { tilesX: 1, tilesY: 1, capacity: 1 };
    const tilesX = 4;
    const tilesY = Math.ceil(count / tilesX);
    return { tilesX, tilesY, capacity: tilesX * tilesY };
  }

  private _resizeAtlas(needed: number, skipSlot: number): void {
    const oldTilesX = this._tilesX;
    const oldCapacity = this._capacity;
    const oldTex = [...this._tex];
    const oldFbos = [...this._fbos];
    const oldTether = this._tetherTex;
    const oldPinLocal = this._pinLocalTex;
    const oldPinMeta = this._pinMetaTex;
    const oldSkin = this._skinTex;

    const { tilesX, tilesY, capacity } = this._computeDims(needed);
    this._capacity = capacity;
    this._tilesX = tilesX;
    this._tilesY = tilesY;
    this._texW = tilesX * this.shared.tileW;
    this._texH = tilesY * this.shared.tileH;

    const ctx = this._ctx;
    const gl = ctx.gl;
    for (const fbo of this._mrtFboCache.values()) gl.deleteFramebuffer(fbo);
    this._mrtFboCache.clear();

    for (let i = 0; i < 6; i++) {
      this._tex[i] = ctx.createFloatTex(this._texW, this._texH, null);
      this._fbos[i] = ctx.createFbo([this._tex[i]!]);
    }
    this._tetherTex = ctx.createFloatTex(this._texW, this._texH, null);
    this._pinLocalTex = ctx.createFloatTex(this._texW, this._texH, null);
    this._pinMetaTex = ctx.createFloatTex(this._texW, this._texH, null);
    this._skinTex = this._hasSkinStorage ? ctx.createFloatTex(this._texW * 5, this._texH, null) : null;

    // Preserve live simulation states (sPrev & sCur) from existing tiles into new layout.
    const { tileW, tileH } = this.shared;
    for (let slot = 0; slot < Math.min(oldCapacity, this._slots.length); slot++) {
      if (slot === skipSlot) continue;
      const h = this._slots[slot];
      if (!h) continue;
      const sx = (slot % oldTilesX) * tileW;
      const sy = Math.floor(slot / oldTilesX) * tileH;
      const dx = (slot % tilesX) * tileW;
      const dy = Math.floor(slot / tilesX) * tileH;

      for (const ring of [this._sPrev, this._sCur]) {
        ctx.blitFboRegion(oldFbos[ring]!, this._fbos[ring]!, sx, sy, dx, dy, tileW, tileH);
      }
      this._uploadTileStatic(h);
      if (this._skinTex && h.hasSkinnedTargets) this._uploadTileSkin(h);
    }

    for (let i = 0; i < 6; i++) {
      if (oldFbos[i]) gl.deleteFramebuffer(oldFbos[i]);
      if (oldTex[i]) gl.deleteTexture(oldTex[i]);
    }
    if (oldTether) gl.deleteTexture(oldTether);
    if (oldPinLocal) gl.deleteTexture(oldPinLocal);
    if (oldPinMeta) gl.deleteTexture(oldPinMeta);
    if (oldSkin) gl.deleteTexture(oldSkin);
  }

  private _allocateSkinTex(): void {
    this._hasSkinStorage = true;
    if (this._skinTex) this._ctx.gl.deleteTexture(this._skinTex);
    this._skinTex = this._ctx.createFloatTex(this._texW * 5, this._texH, null);
  }

  private _uploadTileAll(handle: GpuDirectTile): void {
    this._uploadTileRgba32f(handle, handle.initPos);
    this._uploadTileStatic(handle);
    if (this._skinTex && handle.hasSkinnedTargets) {
      this._uploadTileSkin(handle);
    }
  }

  private _uploadTileRgba32f(handle: GpuDirectTile, data: Float32Array): void {
    const gl = this._ctx.gl;
    const { tileW, tileH } = this.shared;
    const dx = (handle.tileId % this._tilesX) * tileW;
    const dy = Math.floor(handle.tileId / this._tilesX) * tileH;
    gl.activeTexture(gl.TEXTURE0);
    for (const slot of [this._sPrev, this._sCur]) {
      gl.bindTexture(gl.TEXTURE_2D, this._tex[slot]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, tileW, tileH, gl.RGBA, gl.FLOAT, data);
    }
    this._ctx.unbindTexture2D(0);
  }

  private _uploadTileStatic(handle: GpuDirectTile): void {
    const gl = this._ctx.gl;
    const { tileW, tileH, particleCount } = this.shared;
    const dx = (handle.tileId % this._tilesX) * tileW;
    const dy = Math.floor(handle.tileId / this._tilesX) * tileH;

    const tetherBuf = new Float32Array(tileW * tileH * 4).fill(-1);
    for (let p = 0; p < particleCount; p++) {
      const anc = handle.tetherAnchors[p];
      if (anc !== 0xffffffff) {
        const vx = p % tileW;
        const vy = Math.floor(p / tileW);
        const o = (vy * tileW + vx) * 4;
        tetherBuf[o] = anc % tileW;
        tetherBuf[o + 1] = Math.floor(anc / tileW);
        tetherBuf[o + 2] = handle.tetherLengths[p];
        tetherBuf[o + 3] = 1;
      }
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._tetherTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, tileW, tileH, gl.RGBA, gl.FLOAT, tetherBuf);
    gl.bindTexture(gl.TEXTURE_2D, this._pinLocalTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, tileW, tileH, gl.RGBA, gl.FLOAT, handle.pinLocalData);
    gl.bindTexture(gl.TEXTURE_2D, this._pinMetaTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, tileW, tileH, gl.RGBA, gl.FLOAT, handle.pinMetaData);
    this._ctx.unbindTexture2D(0);
  }

  private _uploadTileSkin(handle: GpuDirectTile): void {
    if (!this._skinTex || !handle.skinData) return;
    const gl = this._ctx.gl;
    const { tileW, tileH } = this.shared;
    const dx = (handle.tileId % this._tilesX) * tileW * 5;
    const dy = Math.floor(handle.tileId / this._tilesX) * tileH;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._skinTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, tileW * 5, tileH, gl.RGBA, gl.FLOAT, handle.skinData);
    this._ctx.unbindTexture2D(0);
  }

  private _freeSlot(a: number, b: number, c: number, d: number, e = -1): number {
    for (let i = 0; i < 6; i++) {
      if (i !== a && i !== b && i !== c && i !== d && i !== e) return i;
    }
    throw new Error("ClothGpuAtlas exhausted texture ring.");
  }

  private _getMrtFbo(a: number, b: number): WebGLFramebuffer {
    const key = a * 6 + b;
    let fbo = this._mrtFboCache.get(key);
    if (!fbo) {
      fbo = this._ctx.createFbo([this._tex[a]!, this._tex[b]!]);
      this._mrtFboCache.set(key, fbo);
    }
    return fbo;
  }

  private _clearGLRefs(): void {
    for (let i = 0; i < 6; i++) {
      this._tex[i] = null;
      this._fbos[i] = null;
    }
    this._mrtFboCache.clear();
    this._tetherTex = null;
    this._pinLocalTex = null;
    this._pinMetaTex = null;
    this._skinTex = null;
    this._dynTex = null;
    this._dynRows = 0;
    this._nbrTex = null;
    this._triAdjTex = null;
    this._triGradTex = null;
    this._aeroSliceTex = null;
    this._aeroTriTex = null;
    this._allocated = false;
  }

  private _releaseGLResources(): void {
    if (this._allocated && this._generation === this._ctx.generation) {
      this._ctx.deleteResource((gl) => {
        for (let i = 0; i < 6; i++) {
          if (this._fbos[i]) gl.deleteFramebuffer(this._fbos[i]);
          if (this._tex[i]) gl.deleteTexture(this._tex[i]);
        }
        for (const fbo of this._mrtFboCache.values()) gl.deleteFramebuffer(fbo);
        if (this._tetherTex) gl.deleteTexture(this._tetherTex);
        if (this._pinLocalTex) gl.deleteTexture(this._pinLocalTex);
        if (this._pinMetaTex) gl.deleteTexture(this._pinMetaTex);
        if (this._skinTex) gl.deleteTexture(this._skinTex);
        if (this._dynTex) gl.deleteTexture(this._dynTex);
        if (this._nbrTex) gl.deleteTexture(this._nbrTex);
        if (this._triAdjTex) gl.deleteTexture(this._triAdjTex);
        if (this._triGradTex) gl.deleteTexture(this._triGradTex);
        if (this._aeroSliceTex) gl.deleteTexture(this._aeroSliceTex);
        if (this._aeroTriTex) gl.deleteTexture(this._aeroTriTex);
      });
    }
    this._clearGLRefs();
  }
}
