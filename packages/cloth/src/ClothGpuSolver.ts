import {
  BoundingBox,
  Buffer,
  ColliderShape,
  Entity,
  Matrix,
  MeshColliderShape,
  MeshRenderer,
  PhysicsMaterial,
  Quaternion,
  Scene,
  SkinnedMeshRenderer,
  Vector3
} from "@galacean/engine";
import {
  BoundPin,
  ClothParamsSource,
  ClothTargetSamples,
  SceneCollider,
  computeRestWorldPositions,
  updateSkinMatrices
} from "./ClothAbi";
import { ClothCollider, writePhysicsShape } from "./ClothCollider";
import { ClothGpuContext } from "./ClothGpuContext";
import {
  FULLSCREEN_VS,
  TF_EMPTY_FS,
  buildGridBakeVS,
  buildIntegrateFS,
  buildJacobiFS,
  buildMeshBakeVS
} from "./ClothGpuShaders";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, UniformGridInfo, bakeTethers, detectUniformGrid } from "./TopologyBaker";

export const GPU_DIRECT_MIN_PARTICLES = 2000;
export const GPU_DIRECT_MIN_BATCH_PARTICLES = 10000;

const DYN_TEX_WIDTH = 8;
const MAX_ATLAS_TILES = 16;
const MAX_GRAPH_LAYERS = 24;
const ADJ_TEX_WIDTH = 1024;
const DFLT_KS = 150000;
const DFLT_KSKIP = 50000;
const VBD_GAMMA = 0.72;
const VBD_BETA = 0.25;
const VBD_ITERS = 3;

const _vec = new Vector3();
const _mat = new Matrix();
const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _zoneScratch = new Float32Array(17);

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

export interface DirectAtlasKey {
  readonly meshId: number;
  readonly weld: boolean;
  readonly hasTangents: boolean;
  readonly scaleKey: string;
}

export function computeRestScaleKey(restWorld: Matrix): string {
  const e = restWorld.elements;
  const sx = Math.round(Math.hypot(e[0], e[1], e[2]) * 10000);
  const sy = Math.round(Math.hypot(e[4], e[5], e[6]) * 10000);
  const sz = Math.round(Math.hypot(e[8], e[9], e[10]) * 10000);
  return `${sx}:${sy}:${sz}`;
}

export interface GpuDirectStepSurface {
  readonly resource: Buffer;
  readonly renderer: MeshRenderer;
  readonly bounds: BoundingBox;
  readonly gpuDirect: ClothGpuDirectHandle;
}

interface SharedMeshTopology {
  readonly tileW: number;
  readonly tileH: number;
  readonly particleCount: number;
  readonly renderCount: number;
  readonly hasTangents: boolean;
  readonly grid: UniformGridInfo | null;
  readonly skipStrides: readonly number[];
  readonly graphLayers: number;
  readonly nbrData: Uint32Array | null;
  readonly triAdjData: Uint32Array | null;
  readonly triGradData: Float32Array | null;
  readonly meshMetaData: Uint32Array | null;
  readonly aeroSliceData: Uint32Array | null;
  readonly aeroTriData: Uint32Array | null;
}

function buildSharedTopology(
  topology: ClothTopology,
  render: ClothTopology,
  restWorld: Float32Array
): SharedMeshTopology {
  const particleCount = topology.localPositions.length / 3;
  const renderCount = render.renderMap.length;
  const hasTangents = !!render.tangents;
  const grid = detectUniformGrid(topology, restWorld, 5);

  if (grid) {
    const maxDim = Math.max(grid.width, grid.height) - 1;
    const candidates = maxDim >= 128 ? [4, 16, 64] : [4, 16, 32];
    const skipStrides = candidates.filter((s) => s < grid.width || s < grid.height);
    return {
      tileW: grid.width,
      tileH: grid.height,
      particleCount,
      renderCount,
      hasTangents,
      grid,
      skipStrides,
      graphLayers: 0,
      nbrData: null,
      triAdjData: null,
      triGradData: null,
      meshMetaData: null,
      aeroSliceData: null,
      aeroTriData: null
    };
  }

  const tileW = Math.max(1, Math.ceil(Math.sqrt(particleCount)));
  const tileH = Math.max(1, Math.ceil(particleCount / tileW));

  // Build general neighbor graph with stretch, bend, and tangent-walk unilateral skip edges.
  const nbrs: [number, number, number][][] = Array.from({ length: particleCount }, () => []);
  const stretchAdj: [number, number][][] = Array.from({ length: particleCount }, () => []);
  const stretch = topology.stretch;
  const bend = topology.bend;

  for (let e = 0; e < stretch.length; e += 2) {
    const a = stretch[e];
    const b = stretch[e + 1];
    const len = Math.hypot(
      restWorld[3 * a] - restWorld[3 * b],
      restWorld[3 * a + 1] - restWorld[3 * b + 1],
      restWorld[3 * a + 2] - restWorld[3 * b + 2]
    );
    nbrs[a].push([b, len, 0]);
    nbrs[b].push([a, len, 0]);
    stretchAdj[a].push([b, len]);
    stretchAdj[b].push([a, len]);
  }
  for (let e = 0; e < bend.length; e += 2) {
    const a = bend[e];
    const b = bend[e + 1];
    const len = Math.hypot(
      restWorld[3 * a] - restWorld[3 * b],
      restWorld[3 * a + 1] - restWorld[3 * b + 1],
      restWorld[3 * a + 2] - restWorld[3 * b + 2]
    );
    nbrs[a].push([b, len, 1]);
    nbrs[b].push([a, len, 1]);
  }

  const skipStrides = particleCount >= 12000 ? [4, 16, 64] : [4, 16, 32];
  const maxHop = skipStrides[skipStrides.length - 1];
  const skipTargets = new Set(skipStrides);
  const seenSkip = new Set<number>();

  for (let v = 0; v < particleCount; v++) {
    const adj = stretchAdj[v];
    if (!adj.length) continue;
    const vx0 = restWorld[3 * v],
      vy0 = restWorld[3 * v + 1],
      vz0 = restWorld[3 * v + 2];
    let nx = 0,
      ny = 1,
      nz = 0;
    if (adj.length >= 2) {
      const a = adj[0][0];
      const ax = restWorld[3 * a] - vx0,
        ay = restWorld[3 * a + 1] - vy0,
        az = restWorld[3 * a + 2] - vz0;
      for (let j = 1; j < adj.length; j++) {
        const b = adj[j][0];
        const bx = restWorld[3 * b] - vx0,
          by = restWorld[3 * b + 1] - vy0,
          bz = restWorld[3 * b + 2] - vz0;
        const cx = ay * bz - az * by,
          cy = az * bx - ax * bz,
          cz = ax * by - ay * bx;
        const cl = Math.hypot(cx, cy, cz);
        if (cl > 1e-8) {
          nx = cx / cl;
          ny = cy / cl;
          nz = cz / cl;
          break;
        }
      }
    }

    const refY = Math.abs(ny) < 0.9 ? 1 : 0;
    const refZ = Math.abs(ny) < 0.9 ? 0 : 1;
    let t1x = refY * nz - refZ * ny;
    let t1y = refZ * nx;
    let t1z = -refY * nx;
    const t1l = Math.hypot(t1x, t1y, t1z) || 1;
    t1x /= t1l;
    t1y /= t1l;
    t1z /= t1l;
    const t2x = ny * t1z - nz * t1y;
    const t2y = nz * t1x - nx * t1z;
    const t2z = nx * t1y - ny * t1x;

    const dirs: readonly [number, number, number][] = [
      [t1x, t1y, t1z],
      [t2x, t2y, t2z]
    ];
    for (let di = 0; di < 2; di++) {
      const [dxDir, dyDir, dzDir] = dirs[di];
      let cur = v;
      let prev = -1;
      let accLen = 0;
      for (let hop = 1; hop <= maxHop; hop++) {
        const cx = restWorld[3 * cur],
          cy = restWorld[3 * cur + 1],
          cz = restWorld[3 * cur + 2];
        let bestNb = -1;
        let bestDot = 0.5;
        let bestStepLen = 0;
        const cAdj = stretchAdj[cur];
        for (let k = 0; k < cAdj.length; k++) {
          const nb = cAdj[k][0];
          const stepLen = cAdj[k][1];
          if (nb === prev || stepLen <= 1e-9) continue;
          const d =
            ((restWorld[3 * nb] - cx) * dxDir +
              (restWorld[3 * nb + 1] - cy) * dyDir +
              (restWorld[3 * nb + 2] - cz) * dzDir) /
            stepLen;
          if (d > bestDot) {
            bestDot = d;
            bestNb = nb;
            bestStepLen = stepLen;
          }
        }
        if (bestNb < 0) break;
        accLen += bestStepLen;
        prev = cur;
        cur = bestNb;
        if (skipTargets.has(hop)) {
          const p0 = Math.min(v, cur);
          const p1 = Math.max(v, cur);
          const pairKey = p0 * particleCount + p1;
          if (!seenSkip.has(pairKey) && nbrs[v].length < MAX_GRAPH_LAYERS && nbrs[cur].length < MAX_GRAPH_LAYERS) {
            seenSkip.add(pairKey);
            const rLen = accLen * 1.01;
            nbrs[v].push([cur, rLen, 2]);
            nbrs[cur].push([v, rLen, 2]);
          }
        }
      }
    }
  }

  let maxDeg = 0;
  for (let v = 0; v < particleCount; v++) {
    if (nbrs[v].length > maxDeg) maxDeg = nbrs[v].length;
  }
  const graphLayers = Math.max(1, Math.min(MAX_GRAPH_LAYERS, maxDeg + 1));
  const nbrData = new Uint32Array(tileW * tileH * graphLayers * 2).fill(0xffffffff);
  const f32Tmp = new Float32Array(1);
  const u32Tmp = new Uint32Array(f32Tmp.buffer);
  const sliceStride = tileW * tileH;

  for (let vi = 0; vi < particleCount; vi++) {
    const vx = vi % tileW;
    const vy = Math.floor(vi / tileW);
    const pix = vy * tileW + vx;
    const list = nbrs[vi];
    for (let k = 0; k < list.length && k < graphLayers; k++) {
      const [nb, rlen, kind] = list[k];
      const nx = nb % tileW;
      const ny = Math.floor(nb / tileW);
      const out = (k * sliceStride + pix) * 2;
      nbrData[out] = (((kind & 0xf) << 28) | ((ny & 0x3fff) << 14) | (nx & 0x3fff)) >>> 0;
      f32Tmp[0] = rlen;
      nbrData[out + 1] = u32Tmp[0];
    }
  }

  // Build CSR triangle adjacency lists for general-mesh surface bake (normalGroups + UVs) & aero.
  const tris = render.triangles;
  const triCount = tris.length / 3;
  const rMap = render.renderMap;
  const groups = render.normalGroups;
  let maxGroup = 0;
  for (let i = 0; i < renderCount; i++) {
    if (groups[i] > maxGroup) maxGroup = groups[i];
  }
  const groupCount = maxGroup + 1;

  const groupTris: number[][] = Array.from({ length: groupCount }, () => []);
  const tanTris: number[][] | null = hasTangents ? Array.from({ length: renderCount }, () => []) : null;
  const aeroTris: [number, number, number][][] = Array.from({ length: particleCount }, () => []);

  for (let t = 0; t < triCount; t++) {
    const v0 = tris[t * 3],
      v1 = tris[t * 3 + 1],
      v2 = tris[t * 3 + 2];
    groupTris[groups[v0]].push(t);
    groupTris[groups[v1]].push(t);
    groupTris[groups[v2]].push(t);
    if (tanTris) {
      tanTris[v0].push(t);
      tanTris[v1].push(t);
      tanTris[v2].push(t);
    }
    const p0 = rMap[v0],
      p1 = rMap[v1],
      p2 = rMap[v2];
    aeroTris[p0].push([p0, p1, p2]);
    aeroTris[p1].push([p1, p2, p0]);
    aeroTris[p2].push([p2, p0, p1]);
  }

  const groupStart = new Uint32Array(groupCount);
  let totalAdj = 0;
  for (let g = 0; g < groupCount; g++) {
    groupStart[g] = totalAdj;
    totalAdj += groupTris[g].length;
  }
  const tanStart = hasTangents ? new Uint32Array(renderCount) : null;
  if (tanTris && tanStart) {
    for (let v = 0; v < renderCount; v++) {
      tanStart[v] = totalAdj;
      totalAdj += tanTris[v].length;
    }
  }

  const adjHeight = Math.max(1, Math.ceil(Math.max(1, totalAdj) / ADJ_TEX_WIDTH));
  const triAdjData = new Uint32Array(ADJ_TEX_WIDTH * adjHeight * 4);
  let cursor = 0;
  for (let g = 0; g < groupCount; g++) {
    const list = groupTris[g];
    for (let i = 0; i < list.length; i++, cursor++) {
      const t = list[i];
      const o = cursor * 4;
      triAdjData[o] = rMap[tris[t * 3]];
      triAdjData[o + 1] = rMap[tris[t * 3 + 1]];
      triAdjData[o + 2] = rMap[tris[t * 3 + 2]];
      triAdjData[o + 3] = t;
    }
  }
  if (tanTris) {
    for (let v = 0; v < renderCount; v++) {
      const list = tanTris[v];
      for (let i = 0; i < list.length; i++, cursor++) {
        const t = list[i];
        const o = cursor * 4;
        triAdjData[o] = rMap[tris[t * 3]];
        triAdjData[o + 1] = rMap[tris[t * 3 + 1]];
        triAdjData[o + 2] = rMap[tris[t * 3 + 2]];
        triAdjData[o + 3] = t;
      }
    }
  }

  let triGradData: Float32Array | null = null;
  if (hasTangents) {
    const gradHeight = Math.max(1, Math.ceil(Math.max(1, triCount) / ADJ_TEX_WIDTH));
    triGradData = new Float32Array(ADJ_TEX_WIDTH * gradHeight * 4);
    const uv = render.uv;
    if (uv) {
      for (let t = 0; t < triCount; t++) {
        const v0 = tris[t * 3],
          v1 = tris[t * 3 + 1],
          v2 = tris[t * 3 + 2];
        const u1 = uv[v1 * 2] - uv[v0 * 2],
          vv1 = uv[v1 * 2 + 1] - uv[v0 * 2 + 1];
        const u2 = uv[v2 * 2] - uv[v0 * 2],
          vv2 = uv[v2 * 2 + 1] - uv[v0 * 2 + 1];
        const det = u1 * vv2 - u2 * vv1;
        if (Math.abs(det) > 1e-12) {
          const inv = 1 / det;
          const o = t * 4;
          triGradData[o] = vv2 * inv;
          triGradData[o + 1] = -vv1 * inv;
          triGradData[o + 2] = -u2 * inv;
          triGradData[o + 3] = u1 * inv;
        }
      }
    }
  }

  const meshMetaData = new Uint32Array(renderCount * 4);
  for (let v = 0; v < renderCount; v++) {
    const g = groups[v];
    const gCount = groupTris[g].length;
    const tCount = tanTris ? tanTris[v].length : 0;
    const o = v * 4;
    meshMetaData[o] = rMap[v];
    meshMetaData[o + 1] = groupStart[g];
    meshMetaData[o + 2] = (gCount & 0xffff) | ((tCount & 0xffff) << 16);
    meshMetaData[o + 3] = tanStart ? tanStart[v] : 0;
  }

  const aeroSliceData = new Uint32Array(tileW * tileH * 4);
  let totalAeroTris = 0;
  for (let p = 0; p < particleCount; p++) {
    const vx = p % tileW;
    const vy = Math.floor(p / tileW);
    const so = (vy * tileW + vx) * 4;
    const list = aeroTris[p];
    aeroSliceData[so] = totalAeroTris;
    aeroSliceData[so + 1] = list.length;
    totalAeroTris += list.length;
  }
  const aeroTriHeight = Math.max(1, Math.ceil(Math.max(1, totalAeroTris) / ADJ_TEX_WIDTH));
  const aeroTriData = new Uint32Array(ADJ_TEX_WIDTH * aeroTriHeight * 4);
  let aeroCursor = 0;
  for (let p = 0; p < particleCount; p++) {
    const list = aeroTris[p];
    for (let i = 0; i < list.length; i++, aeroCursor++) {
      const o = aeroCursor * 4;
      aeroTriData[o] = list[i][0];
      aeroTriData[o + 1] = list[i][1];
      aeroTriData[o + 2] = list[i][2];
    }
  }

  return {
    tileW,
    tileH,
    particleCount,
    renderCount,
    hasTangents,
    grid: null,
    skipStrides,
    graphLayers,
    nbrData,
    triAdjData,
    triGradData,
    meshMetaData,
    aeroSliceData,
    aeroTriData
  };
}

function writeMat3x4(out: Float32Array, outOffset: number, matrix: Matrix): void {
  const e = matrix.elements;
  out[outOffset] = e[0];
  out[outOffset + 1] = e[4];
  out[outOffset + 2] = e[8];
  out[outOffset + 3] = e[12];
  out[outOffset + 4] = e[1];
  out[outOffset + 5] = e[5];
  out[outOffset + 6] = e[9];
  out[outOffset + 7] = e[13];
  out[outOffset + 8] = e[2];
  out[outOffset + 9] = e[6];
  out[outOffset + 10] = e[10];
  out[outOffset + 11] = e[14];
}

/** Per-cloth simulation state stored inside a shared WebGL2 `ClothGpuAtlas`. */
export class ClothGpuDirectHandle {
  readonly key: DirectAtlasKey;
  readonly shared: SharedMeshTopology;
  readonly topology: ClothTopology;
  readonly render: ClothTopology;
  readonly particleCount: number;
  readonly renderCount: number;

  atlas: ClothGpuAtlas | null = null;
  tileId = -1;
  winding = 1;
  hasInertia = false;
  remainder = 0;
  time = 0;

  readonly initPos: Float32Array;
  readonly restAreas: Float32Array;
  readonly meanArea: number;
  readonly tetherAnchors: Uint32Array;
  readonly tetherLengths: Float32Array;
  maxTetherLength = 0;
  hasFullTethers = false;

  readonly pinLocalData: Float32Array;
  readonly pinMetaData: Float32Array;
  readonly pinTargets: Entity[] = [];
  private _pinTargetIndex = new Map<Entity, number>();
  private _pinLocalBounds = new Float32Array(0);
  private _prevPinMats = new Float32Array(0);
  private _currPinMats = new Float32Array(0);

  readonly skinMatrices: Matrix[] = [];
  skinBoneCount = 0;
  skinData: Float32Array | null = null;
  hasBackstop = false;
  hasSkinnedTargets = false;
  private _skinTargetParticles: number[] = [];
  private _skinTargetMaxDists: Float32Array | null = null;
  private _prevBoneMats = new Float32Array(0);
  private _currBoneMats = new Float32Array(0);

  colliderOwners: SceneCollider[] = [];
  colliderShapes: (ColliderShape | null)[] = [];
  colliderCount = 0;
  private _prevColliders = new Float32Array(0);
  private _currColliders = new Float32Array(0);
  private _colliderKinds: number[] = [];
  private _colliderFrictions: number[] = [];

  zoneCount = 0;
  zoneData = new Float32Array(0);

  reference: Entity | null = null;
  readonly prevPivot = new Vector3();
  readonly currPivot = new Vector3();
  readonly prevRot = new Quaternion();
  readonly currRot = new Quaternion();
  followActive = false;
  followFactor = 0;

  // Per-frame cached solver params
  steps = 0;
  h = 1 / 240;
  accum = 0;
  consumed = 0;
  gravityH2 = [0, 0, 0];
  retention = 1;
  wind = [0, 0, 0];
  turbulence = 0;
  drag = 0;
  lift = 0;
  density = 0.2;
  tetherSlack = 0.05;
  ks = DFLT_KS;
  kb = 500;
  kSkip = DFLT_KSKIP;
  margin = 0.01;
  aeroActive = false;

  // Conservative CPU bounds tracking
  readonly bounds = new BoundingBox();
  private readonly _restMin = new Vector3();
  private readonly _restMax = new Vector3();
  private readonly _comPos = new Vector3();
  private readonly _comVel = new Vector3();
  private _restRadius = 0;
  private _pinnedParticles: boolean[] = [];

  // Per-handle static TF VBO attributes (used when hasTangents)
  readonly restTanData: Float32Array | null;
  private _restTanVbo: WebGLBuffer | null = null;
  private _metaVbo: WebGLBuffer | null = null;
  private _vao: WebGLVertexArrayObject | null = null;
  private _vaoGen = -1;
  private _restTanDirty = true;

  private readonly _ctx: ClothGpuContext;

  constructor(
    ctx: ClothGpuContext,
    key: DirectAtlasKey,
    topology: ClothTopology,
    render: ClothTopology,
    restWorld: Matrix,
    winding: number,
    skin: NonNullable<SkinnedMeshRenderer["skin"]> | null
  ) {
    this._ctx = ctx;
    this.key = key;
    this.topology = topology;
    this.render = render;
    this.winding = winding;
    this.particleCount = topology.localPositions.length / 3;
    this.renderCount = render.renderMap.length;

    const restPos = new Float32Array(this.particleCount * 3);
    computeRestWorldPositions(topology, skin, this.skinMatrices, restWorld, restPos, 0);
    this.shared = buildSharedTopology(topology, render, restPos);

    const { tileW, tileH } = this.shared;
    const tileTexels = tileW * tileH;
    this.initPos = new Float32Array(tileTexels * 4);
    this.restAreas = new Float32Array(this.particleCount);
    this.tetherAnchors = new Uint32Array(this.particleCount).fill(0xffffffff);
    this.tetherLengths = new Float32Array(this.particleCount);
    this.pinLocalData = new Float32Array(tileTexels * 4);
    this.pinMetaData = new Float32Array(tileTexels * 4);
    this.pinMetaData.fill(-1);
    for (let i = 0; i < tileTexels; i++) this.pinMetaData[i * 4 + 1] = 0;

    this.restTanData = render.tangents ? new Float32Array(this.renderCount * 4) : null;

    this.meanArea = this._computeAreasAndRest(restPos, restWorld);
  }

  resetRest(
    skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
    restWorld: Matrix,
    winding: number,
    params: ClothParamsSource,
    pins: BoundPin[]
  ): void {
    this.winding = winding;
    this.remainder = 0;
    this.time = 0;
    this.steps = 0;
    this.hasInertia = false;
    this.colliderOwners.length = 0;
    this.colliderShapes.length = 0;
    this.colliderCount = 0;
    this.reference = null;

    const restPos = new Float32Array(this.particleCount * 3);
    computeRestWorldPositions(this.topology, skin, this.skinMatrices, restWorld, restPos, 0);
    this._computeAreasAndRest(restPos, restWorld);
    this.configurePins(pins);
    this.samplePins(true);
    this.updateTethers(pins, restPos);
    this.bounds.min.copyFrom(this._restMin);
    this.bounds.max.copyFrom(this._restMax);
    Vector3.add(this._restMin, this._restMax, this._comPos);
    this._comPos.scale(0.5);
    this._comVel.set(0, 0, 0);
    this._prepareParams(params);
    this.atlas?.uploadTileReset(this);
  }

  configurePins(pins: BoundPin[]): void {
    const { tileW, tileH } = this.shared;
    const count = tileW * tileH;
    this.pinTargets.length = 0;
    this._pinTargetIndex.clear();
    this._pinnedParticles.length = this.particleCount;
    this._pinnedParticles.fill(false);

    for (let i = 0; i < count; i++) {
      const o = i * 4;
      this.pinLocalData[o] = 0;
      this.pinLocalData[o + 1] = 0;
      this.pinLocalData[o + 2] = 0;
      this.pinLocalData[o + 3] = i < this.particleCount ? this.restAreas[i] : 0;
      this.pinMetaData[o] = -1;
      this.pinMetaData[o + 1] = 0;
    }

    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i];
      const p = pin.particle;
      if (pin.weight > 0) this._pinnedParticles[p] = true;
      let targetIdx = this._pinTargetIndex.get(pin.target);
      if (targetIdx === undefined) {
        targetIdx = this.pinTargets.length;
        this._pinTargetIndex.set(pin.target, targetIdx);
        this.pinTargets.push(pin.target);
        if ((targetIdx + 1) * 6 > this._pinLocalBounds.length) {
          const next = new Float32Array((targetIdx + 4) * 6);
          next.set(this._pinLocalBounds);
          this._pinLocalBounds = next;
        }
        const b = targetIdx * 6;
        this._pinLocalBounds[b] = this._pinLocalBounds[b + 1] = this._pinLocalBounds[b + 2] = Infinity;
        this._pinLocalBounds[b + 3] = this._pinLocalBounds[b + 4] = this._pinLocalBounds[b + 5] = -Infinity;
      }
      const b = targetIdx * 6;
      const lx = pin.local.x;
      const ly = pin.local.y;
      const lz = pin.local.z;
      if (lx < this._pinLocalBounds[b]) this._pinLocalBounds[b] = lx;
      if (ly < this._pinLocalBounds[b + 1]) this._pinLocalBounds[b + 1] = ly;
      if (lz < this._pinLocalBounds[b + 2]) this._pinLocalBounds[b + 2] = lz;
      if (lx > this._pinLocalBounds[b + 3]) this._pinLocalBounds[b + 3] = lx;
      if (ly > this._pinLocalBounds[b + 4]) this._pinLocalBounds[b + 4] = ly;
      if (lz > this._pinLocalBounds[b + 5]) this._pinLocalBounds[b + 5] = lz;

      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      this.pinLocalData[o] = lx;
      this.pinLocalData[o + 1] = ly;
      this.pinLocalData[o + 2] = lz;
      this.pinMetaData[o] = targetIdx;
      this.pinMetaData[o + 1] = pin.weight;
    }

    const needed = this.pinTargets.length * 12;
    if (this._prevPinMats.length < needed) {
      this._prevPinMats = new Float32Array(needed);
      this._currPinMats = new Float32Array(needed);
    }
    this.samplePins(true);
    this.atlas?.markTileStaticDirty(this);
  }

  configureSkinnedTargets(renderer: MeshRenderer, config: ClothTargetSamples | null, pins: BoundPin[]): number[] {
    const { renderMap, joints, weights, normals, localPositions } = this.topology;
    const targets: number[] = [];
    if (!config) {
      this.hasSkinnedTargets = false;
      this.hasBackstop = false;
      this.skinBoneCount = 0;
      this._skinTargetParticles.length = 0;
      this.atlas?.markTileSkinDirty(this);
      return targets;
    }

    for (const values of [config.maxDistances, config.backstopDistances, config.backstopRadii]) {
      if (values && values.length !== renderMap.length) {
        throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
      }
    }

    const first = new Int32Array(this.particleCount).fill(-1);
    const pinned = new Set(pins.map((p) => p.particle));
    for (let i = 0; i < renderMap.length; i++) {
      const id = renderMap[i];
      const prev = first[id];
      const max = config.maxDistances?.[i] ?? Infinity;
      const dist = config.backstopDistances?.[i] ?? 0;
      const rad = config.backstopRadii?.[i] ?? 0;
      if (!(max >= 0) || !Number.isFinite(dist) || !Number.isFinite(rad)) {
        throw new Error(`Invalid cloth constraint at vertex ${i}.`);
      }
      if (prev !== -1) {
        if (
          (config.maxDistances?.[prev] ?? Infinity) !== max ||
          (config.backstopDistances?.[prev] ?? 0) !== dist ||
          (config.backstopRadii?.[prev] ?? 0) !== rad
        ) {
          throw new Error(`Conflicting cloth constraints on welded vertices ${prev} and ${i}.`);
        }
      } else {
        first[id] = i;
        if (!pinned.has(id) && (max !== Infinity || rad > 0)) targets.push(i);
      }
    }

    if (!targets.length) {
      this.hasSkinnedTargets = false;
      this.hasBackstop = false;
      this.skinBoneCount = 0;
      this._skinTargetParticles.length = 0;
      this.atlas?.markTileSkinDirty(this);
      return targets;
    }

    if (!(renderer instanceof SkinnedMeshRenderer) || !renderer.skin || !weights || !joints) {
      throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
    }
    const backstop = config.backstopRadii?.some((r) => r > 0) ?? false;
    if (backstop && !normals) throw new Error("Cloth backstops require NORMAL.");

    this.hasSkinnedTargets = true;
    this.hasBackstop = backstop;
    this.skinBoneCount = renderer.skin.bones.length;
    const { tileW, tileH } = this.shared;
    const rowStride = tileW * 5 * 4;
    if (!this.skinData || this.skinData.length !== rowStride * tileH) {
      this.skinData = new Float32Array(rowStride * tileH);
    }
    const sd = this.skinData;
    sd.fill(0);
    for (let p = 0; p < tileW * tileH; p++) {
      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      sd[vy * rowStride + vx * 20 + 16] = 1e20; // default unbounded maxDistance
    }

    this._skinTargetParticles = [];
    this._skinTargetMaxDists = new Float32Array(targets.length);
    for (let i = 0; i < targets.length; i++) {
      const v = targets[i];
      const p = renderMap[v];
      this._skinTargetParticles.push(p);
      const maxDist = config.maxDistances?.[v] ?? Infinity;
      this._skinTargetMaxDists[i] = maxDist;
      const bsDist = config.backstopDistances?.[v] ?? 0;
      const bsRad = config.backstopRadii?.[v] ?? 0;

      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = vy * rowStride + vx * 20;
      const jb = v * 4;
      sd[o] = joints[jb];
      sd[o + 1] = joints[jb + 1];
      sd[o + 2] = joints[jb + 2];
      sd[o + 3] = joints[jb + 3];
      sd[o + 4] = weights[jb];
      sd[o + 5] = weights[jb + 1];
      sd[o + 6] = weights[jb + 2];
      sd[o + 7] = weights[jb + 3];
      const li = p * 3;
      sd[o + 8] = localPositions[li];
      sd[o + 9] = localPositions[li + 1];
      sd[o + 10] = localPositions[li + 2];
      if (normals) {
        const ni = v * 3;
        sd[o + 12] = normals[ni];
        sd[o + 13] = normals[ni + 1];
        sd[o + 14] = normals[ni + 2];
      }
      sd[o + 16] = Number.isFinite(maxDist) ? maxDist : 1e20;
      sd[o + 17] = bsDist;
      sd[o + 18] = bsRad;
    }

    const neededBones = this.skinBoneCount * 12;
    if (this._prevBoneMats.length < neededBones) {
      this._prevBoneMats = new Float32Array(neededBones);
      this._currBoneMats = new Float32Array(neededBones);
    }
    this.sampleSkinnedBones(renderer, true);
    this.atlas?.markTileSkinDirty(this);
    return targets;
  }

  updateTethers(pins: BoundPin[], restWorld?: Float32Array): void {
    const rest = restWorld ?? this._extractRestWorld();
    const sources: number[] = [];
    for (let i = 0; i < pins.length; i++) {
      if (pins[i].weight === 1) sources.push(pins[i].particle);
    }
    if (this._skinTargetMaxDists) {
      for (let i = 0; i < this._skinTargetParticles.length; i++) {
        if (this._skinTargetMaxDists[i] === 0 && !this._pinnedParticles[this._skinTargetParticles[i]]) {
          sources.push(this._skinTargetParticles[i]);
        }
      }
    }
    const edges = new Uint32Array(this.topology.stretch);
    bakeTethers(rest, edges, sources, this.tetherAnchors, this.tetherLengths);

    let maxLen = 0;
    let allAnchored = sources.length > 0;
    for (let p = 0; p < this.particleCount; p++) {
      if (this._pinnedParticles[p]) continue;
      if (this.tetherAnchors[p] === 0xffffffff) {
        allAnchored = false;
      } else if (this.tetherLengths[p] > maxLen) {
        maxLen = this.tetherLengths[p];
      }
    }
    this.maxTetherLength = maxLen;
    this.hasFullTethers = allAnchored;
    this.atlas?.markTileStaticDirty(this);
  }

  samplePins(snap: boolean): boolean {
    const n = this.pinTargets.length;
    if (!n) return false;
    let moved = false;
    for (let i = 0; i < n; i++) {
      const entity = this.pinTargets[i];
      const o = i * 12;
      if (!entity.destroyed) {
        writeMat3x4(this._currPinMats, o, entity.transform.worldMatrix);
      } else if (snap) {
        _mat.identity();
        writeMat3x4(this._currPinMats, o, _mat);
      }
      if (snap) {
        for (let k = 0; k < 12; k++) this._prevPinMats[o + k] = this._currPinMats[o + k];
      } else if (!moved) {
        for (let k = 0; k < 12; k++) {
          if (this._prevPinMats[o + k] !== this._currPinMats[o + k]) {
            moved = true;
            break;
          }
        }
      }
    }
    return moved;
  }

  sampleSkinnedBones(renderer: MeshRenderer, snap: boolean): boolean {
    if (!this.hasSkinnedTargets || !this.skinBoneCount) return false;
    const skin = (renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    const matrices = updateSkinMatrices(this.skinMatrices, skin);
    let moved = false;
    for (let i = 0, n = this.skinBoneCount; i < n; i++) {
      const o = i * 12;
      writeMat3x4(this._currBoneMats, o, matrices[i]);
      if (snap) {
        for (let k = 0; k < 12; k++) this._prevBoneMats[o + k] = this._currBoneMats[o + k];
      } else if (!moved) {
        for (let k = 0; k < 12; k++) {
          if (this._prevBoneMats[o + k] !== this._currBoneMats[o + k]) {
            moved = true;
            break;
          }
        }
      }
    }
    return moved;
  }

  sampleReference(params: ClothParamsSource & { inertiaReference: Entity | null }, renderer: MeshRenderer): boolean {
    if (!(params.inertiaScale < 1)) {
      this.reference = null;
      this.followActive = false;
      this.followFactor = 0;
      return false;
    }
    const ref =
      params.inertiaReference ??
      ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
    if (ref.destroyed) {
      this.reference = null;
      this.followActive = false;
      this.followFactor = 0;
      return false;
    }
    this.followActive = true;
    this.followFactor = 1 - Math.max(0, Math.min(1, params.inertiaScale));
    const same = this.reference === ref;
    this.reference = ref;
    this.currPivot.copyFrom(ref.transform.worldPosition);
    this.currRot.copyFrom(ref.transform.worldRotationQuaternion);
    if (!same) {
      this.prevPivot.copyFrom(this.currPivot);
      this.prevRot.copyFrom(this.currRot);
      return false;
    }
    return !Vector3.equals(this.prevPivot, this.currPivot) || !Quaternion.equals(this.prevRot, this.currRot);
  }

  sampleColliders(owners: readonly SceneCollider[], scene: Scene): number {
    let cap = 0;
    for (let i = 0; i < owners.length; i++) {
      cap += "shapes" in owners[i] ? (owners[i] as { shapes: readonly ColliderShape[] }).shapes.length : 1;
    }
    if (cap * 10 > this._currColliders.length) {
      const nextCurr = new Float32Array(cap * 10);
      const nextPrev = new Float32Array(cap * 10);
      nextCurr.set(this._currColliders);
      nextPrev.set(this._prevColliders);
      this._currColliders = nextCurr;
      this._prevColliders = nextPrev;
    }

    let count = 0;
    for (let i = 0; i < owners.length; i++) {
      const owner = owners[i];
      if (!owner.destroyed && owner.enabled && owner.scene === scene && owner.entity.isActiveInHierarchy) {
        const shapes = "shapes" in owner ? (owner as { shapes: readonly ColliderShape[] }).shapes : null;
        for (let j = 0, m = shapes?.length ?? 1; j < m; j++) {
          const shape = shapes?.[j] ?? null;
          if (shape && (shape.isTrigger || shape instanceof MeshColliderShape)) continue;
          const base = count * 10;
          if (shape) {
            this._colliderKinds[count] = writePhysicsShape(shape, this._currColliders, base);
            this._colliderFrictions[count] =
              shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
          } else {
            const c = owner as ClothCollider;
            this._colliderKinds[count] = c._kind;
            this._colliderFrictions[count] = c.friction;
            c._writePose(this._currColliders, base);
          }
          if (this.colliderOwners[count] !== owner || this.colliderShapes[count] !== shape) {
            for (let k = 0; k < 10; k++) this._prevColliders[base + k] = this._currColliders[base + k];
            this.colliderOwners[count] = owner;
            this.colliderShapes[count] = shape;
          }
          count++;
        }
      }
    }
    this.colliderOwners.length = this.colliderShapes.length = this.colliderCount = count;
    return count;
  }

  sampleZones(zones: readonly ClothWindZone[], scene: Scene): number {
    const cap = zones.length;
    if (cap * 20 > this.zoneData.length) {
      this.zoneData = new Float32Array(cap * 20);
    }
    let count = 0;
    const tmp = _zoneScratch;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (!z.destroyed && z.enabled && z.scene === scene && z.entity.isActiveInHierarchy) {
        tmp[0] = z.mode;
        z._write(tmp, 0);
        const o = count * 20;
        // row col 0: center.xyz, mode
        this.zoneData[o] = tmp[1];
        this.zoneData[o + 1] = tmp[2];
        this.zoneData[o + 2] = tmp[3];
        this.zoneData[o + 3] = tmp[0];
        // row col 1: inverse quaternion (negate xyz for unit quat)
        this.zoneData[o + 4] = -tmp[4];
        this.zoneData[o + 5] = -tmp[5];
        this.zoneData[o + 6] = -tmp[6];
        this.zoneData[o + 7] = tmp[7];
        // row col 2: dims.xyz, strength
        this.zoneData[o + 8] = tmp[8];
        this.zoneData[o + 9] = tmp[9];
        this.zoneData[o + 10] = tmp[10];
        this.zoneData[o + 11] = tmp[14];
        // row col 3: forward.xyz, turbulence
        this.zoneData[o + 12] = tmp[11];
        this.zoneData[o + 13] = tmp[12];
        this.zoneData[o + 14] = tmp[13];
        this.zoneData[o + 15] = tmp[15];
        // row col 4: falloff
        this.zoneData[o + 16] = tmp[16];
        count++;
      }
    }
    this.zoneCount = count;
    return count;
  }

  prepareFrame(deltaTime: number, params: ClothParamsSource): number {
    this._prepareParams(params);
    if (!(deltaTime > 0) || !Number.isFinite(deltaTime)) {
      this.steps = 0;
      this.consumed = 0;
      return 0;
    }
    const h = 1 / params.solverFrequency;
    const duration = Math.min(deltaTime, 16 * h);
    const accum = this.remainder + duration;
    const steps = Math.min(16, Math.floor(accum / h));
    this.h = h;
    this.accum = accum;
    this.steps = steps;
    if (steps === 0) {
      this.remainder = accum;
      this.consumed = 0;
      return 0;
    }
    const damp = Math.max(0, params.damping);
    const h2 = h * h;
    this.retention = Math.exp(-damp * h);
    this.gravityH2[0] = params.gravity.x * h2;
    this.gravityH2[1] = params.gravity.y * h2;
    this.gravityH2[2] = params.gravity.z * h2;
    this.remainder = Math.max(0, accum - steps * h);
    this.consumed = Math.min(1, (steps * h) / accum);
    this.hasInertia = true;
    return this.consumed;
  }

  advanceHistories(t: number, renderer: MeshRenderer): void {
    const t0 = t;
    if (t === 1) {
      for (let i = 0, n = this.pinTargets.length * 12; i < n; i++) this._prevPinMats[i] = this._currPinMats[i];
      for (let i = 0, n = this.skinBoneCount * 12; i < n; i++) this._prevBoneMats[i] = this._currBoneMats[i];
      for (let i = 0, n = this.colliderCount * 10; i < n; i++) this._prevColliders[i] = this._currColliders[i];
      if (this.followActive) {
        this.prevPivot.copyFrom(this.currPivot);
        this.prevRot.copyFrom(this.currRot);
      }
    } else {
      for (let i = 0, n = this.pinTargets.length * 12; i < n; i++) {
        this._prevPinMats[i] += (this._currPinMats[i] - this._prevPinMats[i]) * t0;
      }
      for (let i = 0, n = this.skinBoneCount * 12; i < n; i++) {
        this._prevBoneMats[i] += (this._currBoneMats[i] - this._prevBoneMats[i]) * t0;
      }
      for (let c = 0; c < this.colliderCount; c++) {
        const b = c * 10;
        for (let j = 0; j < 3; j++) {
          this._prevColliders[b + j] += (this._currColliders[b + j] - this._prevColliders[b + j]) * t0;
          this._prevColliders[b + 7 + j] += (this._currColliders[b + 7 + j] - this._prevColliders[b + 7 + j]) * t0;
        }
        _q0.copyFromArray(this._prevColliders, b + 3);
        _q1.copyFromArray(this._currColliders, b + 3);
        Quaternion.slerp(_q0, _q1, t0, _q0);
        _q0.copyToArray(this._prevColliders, b + 3);
      }
      if (this.followActive) {
        Vector3.lerp(this.prevPivot, this.currPivot, t0, this.prevPivot);
        Quaternion.slerp(this.prevRot, this.currRot, t0, this.prevRot);
      }
    }
    this.time += this.steps * this.h;
    this._updateConservativeBounds(renderer);
  }

  clearInertia(): void {
    this.remainder = 0;
    this.steps = 0;
    this.hasInertia = false;
    this.colliderOwners.length = 0;
    this.colliderShapes.length = 0;
    this.colliderCount = 0;
    this.reference = null;
    this.atlas?.copyTileCurToPrev(this);
  }

  writeDynTileData(
    dyn: Float32Array,
    tileRowBase: number,
    colliderStart: number,
    pinBaseRow: number,
    zoneStart: number,
    boneBaseRow: number
  ): void {
    const f = tileRowBase * DYN_TEX_WIDTH * 4;
    // row + 0, col 0..7 (32 floats)
    dyn[f + 0] = this.gravityH2[0];
    dyn[f + 1] = this.gravityH2[1];
    dyn[f + 2] = this.gravityH2[2];
    dyn[f + 3] = this.retention;
    dyn[f + 4] = this.wind[0];
    dyn[f + 5] = this.wind[1];
    dyn[f + 6] = this.wind[2];
    dyn[f + 7] = this.turbulence;
    dyn[f + 8] = this.drag;
    dyn[f + 9] = this.lift;
    dyn[f + 10] = this.density;
    dyn[f + 11] = this.tetherSlack;
    dyn[f + 12] = this.ks;
    dyn[f + 13] = this.kb;
    dyn[f + 14] = this.kSkip;
    dyn[f + 15] = this.margin;
    dyn[f + 16] = this.h;
    dyn[f + 17] = 1 / (this.h * this.h);
    dyn[f + 18] = this.time;
    dyn[f + 19] = this.accum;
    dyn[f + 20] = this.steps;
    dyn[f + 21] = this.aeroActive ? 1 : 0;
    dyn[f + 22] = this.followActive ? 1 : 0;
    dyn[f + 23] = this.followFactor;
    dyn[f + 24] = colliderStart;
    dyn[f + 25] = this.colliderCount;
    dyn[f + 26] = pinBaseRow;
    dyn[f + 27] = zoneStart;
    dyn[f + 28] = this.zoneCount;
    dyn[f + 29] = boneBaseRow;
    dyn[f + 30] = this.hasSkinnedTargets ? 1 : 0;
    dyn[f + 31] = 0;

    // row + 1 (inertia transport)
    const r1 = f + DYN_TEX_WIDTH * 4;
    dyn[r1 + 0] = this.prevPivot.x;
    dyn[r1 + 1] = this.prevPivot.y;
    dyn[r1 + 2] = this.prevPivot.z;
    dyn[r1 + 4] = this.prevRot.x;
    dyn[r1 + 5] = this.prevRot.y;
    dyn[r1 + 6] = this.prevRot.z;
    dyn[r1 + 7] = this.prevRot.w;
    dyn[r1 + 8] = this.currPivot.x;
    dyn[r1 + 9] = this.currPivot.y;
    dyn[r1 + 10] = this.currPivot.z;
    dyn[r1 + 12] = this.currRot.x;
    dyn[r1 + 13] = this.currRot.y;
    dyn[r1 + 14] = this.currRot.z;
    dyn[r1 + 15] = this.currRot.w;

    // Colliders
    for (let i = 0; i < this.colliderCount; i++) {
      const dst = (colliderStart + i) * DYN_TEX_WIDTH * 4;
      const src = i * 10;
      dyn[dst + 0] = this._prevColliders[src + 0];
      dyn[dst + 1] = this._prevColliders[src + 1];
      dyn[dst + 2] = this._prevColliders[src + 2];
      dyn[dst + 3] = this._prevColliders[src + 7];
      dyn[dst + 4] = this._prevColliders[src + 3];
      dyn[dst + 5] = this._prevColliders[src + 4];
      dyn[dst + 6] = this._prevColliders[src + 5];
      dyn[dst + 7] = this._prevColliders[src + 6];
      dyn[dst + 8] = this._prevColliders[src + 8];
      dyn[dst + 9] = this._prevColliders[src + 9];
      dyn[dst + 10] = this._colliderKinds[i];
      dyn[dst + 11] = this._colliderFrictions[i];
      dyn[dst + 12] = this._currColliders[src + 0];
      dyn[dst + 13] = this._currColliders[src + 1];
      dyn[dst + 14] = this._currColliders[src + 2];
      dyn[dst + 15] = this._currColliders[src + 7];
      dyn[dst + 16] = this._currColliders[src + 3];
      dyn[dst + 17] = this._currColliders[src + 4];
      dyn[dst + 18] = this._currColliders[src + 5];
      dyn[dst + 19] = this._currColliders[src + 6];
      dyn[dst + 20] = this._currColliders[src + 8];
      dyn[dst + 21] = this._currColliders[src + 9];
    }

    // Pin matrices
    for (let i = 0; i < this.pinTargets.length; i++) {
      const dst = (pinBaseRow + i) * DYN_TEX_WIDTH * 4;
      const src = i * 12;
      for (let k = 0; k < 12; k++) {
        dyn[dst + k] = this._prevPinMats[src + k];
        dyn[dst + 12 + k] = this._currPinMats[src + k];
      }
    }

    // Zones
    for (let i = 0; i < this.zoneCount; i++) {
      const dst = (zoneStart + i) * DYN_TEX_WIDTH * 4;
      const src = i * 20;
      for (let k = 0; k < 20; k++) dyn[dst + k] = this.zoneData[src + k];
    }

    // Skin bones
    for (let i = 0; i < this.skinBoneCount; i++) {
      const dst = (boneBaseRow + i) * DYN_TEX_WIDTH * 4;
      const src = i * 12;
      for (let k = 0; k < 12; k++) {
        dyn[dst + k] = this._prevBoneMats[src + k];
        dyn[dst + 12 + k] = this._currBoneMats[src + k];
      }
    }
  }

  /** @internal */
  _bindBakeVao(ctx: ClothGpuContext): WebGLVertexArrayObject | null {
    const grid = this.shared.grid;
    const hasTangents = this.shared.hasTangents;
    if (grid && !hasTangents) return null;

    const gl = ctx.gl;
    if (this._vaoGen !== ctx.generation || !this._vao) {
      if (grid) {
        this._vao = gl.createVertexArray();
        if (!this._vao) throw new Error("Failed to create grid TF bake VAO.");
        gl.bindVertexArray(this._vao);
        if (this.restTanData) {
          this._restTanVbo = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this._restTanVbo);
          gl.bufferData(gl.ARRAY_BUFFER, this.restTanData, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
        }
      } else {
        this._vao = gl.createVertexArray();
        this._metaVbo = gl.createBuffer();
        if (!this._vao || !this._metaVbo) throw new Error("Failed to create mesh TF bake VAO.");
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._metaVbo);
        gl.bufferData(gl.ARRAY_BUFFER, this.shared.meshMetaData!, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, 16, 0);
        if (this.restTanData) {
          this._restTanVbo = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this._restTanVbo);
          gl.bufferData(gl.ARRAY_BUFFER, this.restTanData, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(1);
          gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
        }
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this._vaoGen = ctx.generation;
      this._restTanDirty = false;
    } else if (this._restTanDirty && this._restTanVbo && this.restTanData) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this._restTanVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.restTanData);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this._restTanDirty = false;
    }
    return this._vao;
  }

  destroy(): void {
    this.atlas?.removeHandle(this);
    this.atlas = null;
    if (this._vaoGen === this._ctx.generation) {
      const vao = this._vao;
      const tan = this._restTanVbo;
      const meta = this._metaVbo;
      this._ctx.deleteResource((gl) => {
        if (vao) gl.deleteVertexArray(vao);
        if (tan) gl.deleteBuffer(tan);
        if (meta) gl.deleteBuffer(meta);
      });
    }
    this._vao = null;
    this._restTanVbo = null;
    this._metaVbo = null;
  }

  private _computeAreasAndRest(restPos: Float32Array, restWorld: Matrix): number {
    this.restAreas.fill(0);
    const simTris = this.topology.triangles;
    const simMap = this.topology.renderMap;
    for (let i = 0; i < simTris.length; i += 3) {
      const a = simMap[simTris[i]] * 3;
      const b = simMap[simTris[i + 1]] * 3;
      const c = simMap[simTris[i + 2]] * 3;
      const e1x = restPos[b] - restPos[a],
        e1y = restPos[b + 1] - restPos[a + 1],
        e1z = restPos[b + 2] - restPos[a + 2];
      const e2x = restPos[c] - restPos[a],
        e2y = restPos[c + 1] - restPos[a + 1],
        e2z = restPos[c + 2] - restPos[a + 2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const share = Math.hypot(cx, cy, cz) / 6;
      this.restAreas[a / 3] += share;
      this.restAreas[b / 3] += share;
      this.restAreas[c / 3] += share;
    }

    const { tileW } = this.shared;
    this.initPos.fill(0);
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    let sumArea = 0;
    for (let p = 0; p < this.particleCount; p++) {
      const x = restPos[p * 3];
      const y = restPos[p * 3 + 1];
      const z = restPos[p * 3 + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      sumArea += this.restAreas[p];

      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      this.initPos[o] = x;
      this.initPos[o + 1] = y;
      this.initPos[o + 2] = z;
      this.initPos[o + 3] = 1 / Math.max(this.restAreas[p] * this.density, 1e-9);
    }
    this._restMin.set(minX, minY, minZ);
    this._restMax.set(maxX, maxY, maxZ);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    let r2Max = 0;
    for (let p = 0; p < this.particleCount; p++) {
      const dx = restPos[p * 3] - cx;
      const dy = restPos[p * 3 + 1] - cy;
      const dz = restPos[p * 3 + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2Max) r2Max = d2;
    }
    this._restRadius = Math.sqrt(r2Max);

    if (this.restTanData && this.render.tangents) {
      const src = this.render.tangents;
      const pt = _vec;
      for (let i = 0; i < this.renderCount; i++) {
        pt.copyFromArray(src, i * 4);
        Vector3.transformNormal(pt, restWorld, pt);
        const len = pt.length();
        if (len > 0) pt.scale(1 / len);
        pt.copyToArray(this.restTanData, i * 4);
        this.restTanData[i * 4 + 3] = src[i * 4 + 3];
      }
      this._restTanDirty = true;
    }

    return sumArea / Math.max(1, this.particleCount);
  }

  private _extractRestWorld(): Float32Array {
    const out = new Float32Array(this.particleCount * 3);
    const { tileW } = this.shared;
    for (let p = 0; p < this.particleCount; p++) {
      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      out[p * 3] = this.initPos[o];
      out[p * 3 + 1] = this.initPos[o + 1];
      out[p * 3 + 2] = this.initPos[o + 2];
    }
    return out;
  }

  private _prepareParams(params: ClothParamsSource): void {
    if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency))) {
      throw new Error("Cloth solverFrequency must be finite and positive.");
    }
    this.wind[0] = params.windVelocity.x;
    this.wind[1] = params.windVelocity.y;
    this.wind[2] = params.windVelocity.z;
    this.turbulence = params.turbulence;
    this.drag = params.drag;
    this.lift = params.lift;
    this.density = params.surfaceDensity;
    this.tetherSlack = Math.max(0, params.tetherSlack);
    this.margin = Math.max(0, params.collisionMargin);
    this.aeroActive = params.drag !== 0 || params.lift !== 0;

    const sc = Math.max(0, params.stretchCompliance);
    const bc = Math.max(0, params.bendCompliance);
    const meanMass = Math.max(this.meanArea * this.density, 1e-9);
    const refInvH2 = params.solverFrequency * params.solverFrequency;
    const autoKs = Math.max(DFLT_KS, 50000 * meanMass * refInvH2);
    this.ks = sc === 0 ? autoKs : Math.min(autoKs, 1 / sc);
    this.kSkip =
      sc === 0 ? autoKs / 3 : this.ks > 1000 ? (this.ks / 3) * ((this.ks - 1000) / Math.max(1, autoKs - 1000)) : 0;
    this.kb = bc === 0 ? autoKs : Math.min(autoKs, 1 / bc);
  }

  private _updateConservativeBounds(renderer: MeshRenderer): void {
    const { min, max } = this.bounds;
    min.set(Infinity, Infinity, Infinity);
    max.set(-Infinity, -Infinity, -Infinity);

    if (this.hasFullTethers && this.pinTargets.length + this._skinTargetParticles.length > 0) {
      const expand = this.maxTetherLength * (1 + this.tetherSlack) + this.margin + 0.25;
      for (let i = 0; i < this.pinTargets.length; i++) {
        const e = this.pinTargets[i];
        if (e.destroyed) continue;
        const lb = i * 6;
        const lx0 = this._pinLocalBounds[lb];
        if (!Number.isFinite(lx0)) continue;
        const cx = (lx0 + this._pinLocalBounds[lb + 3]) * 0.5;
        const cy = (this._pinLocalBounds[lb + 1] + this._pinLocalBounds[lb + 4]) * 0.5;
        const cz = (this._pinLocalBounds[lb + 2] + this._pinLocalBounds[lb + 5]) * 0.5;
        const hx = (this._pinLocalBounds[lb + 3] - lx0) * 0.5;
        const hy = (this._pinLocalBounds[lb + 4] - this._pinLocalBounds[lb + 1]) * 0.5;
        const hz = (this._pinLocalBounds[lb + 5] - this._pinLocalBounds[lb + 2]) * 0.5;
        const me = e.transform.worldMatrix.elements;
        const wx = cx * me[0] + cy * me[4] + cz * me[8] + me[12];
        const wy = cx * me[1] + cy * me[5] + cz * me[9] + me[13];
        const wz = cx * me[2] + cy * me[6] + cz * me[10] + me[14];
        const ex = Math.abs(me[0]) * hx + Math.abs(me[4]) * hy + Math.abs(me[8]) * hz + expand;
        const ey = Math.abs(me[1]) * hx + Math.abs(me[5]) * hy + Math.abs(me[9]) * hz + expand;
        const ez = Math.abs(me[2]) * hx + Math.abs(me[6]) * hy + Math.abs(me[10]) * hz + expand;
        if (wx - ex < min.x) min.x = wx - ex;
        if (wy - ey < min.y) min.y = wy - ey;
        if (wz - ez < min.z) min.z = wz - ez;
        if (wx + ex > max.x) max.x = wx + ex;
        if (wy + ey > max.y) max.y = wy + ey;
        if (wz + ez > max.z) max.z = wz + ez;
      }
      if (this.hasSkinnedTargets && this.skinBoneCount > 0) {
        const skin = (renderer as SkinnedMeshRenderer).skin;
        if (skin) {
          for (let i = 0; i < skin.bones.length; i++) {
            const bone = skin.bones[i];
            if (bone) this._expandByPoint(bone.transform.worldPosition, expand + 1.0);
          }
        }
      }
      // Also include collider surfaces to bound pushes.
      this._includeColliders(this.margin + 0.05);
      if (Number.isFinite(min.x)) return;
    }

    if (this.hasSkinnedTargets && this.skinBoneCount > 0) {
      const skin = (renderer as SkinnedMeshRenderer).skin;
      if (skin) {
        let maxD = 0;
        if (this._skinTargetMaxDists) {
          for (let i = 0; i < this._skinTargetMaxDists.length; i++) {
            const d = this._skinTargetMaxDists[i];
            if (Number.isFinite(d) && d > maxD) maxD = d;
          }
        }
        const pad = Math.max(this._restRadius, maxD) + this.margin + 0.2;
        for (let i = 0; i < skin.bones.length; i++) {
          const bone = skin.bones[i];
          if (bone) this._expandByPoint(bone.transform.worldPosition, pad);
        }
        if (Number.isFinite(min.x)) return;
      }
    }

    // Free-falling or unanchored cloth: integrate COM velocity envelope cleanly.
    const stepCount = this.steps;
    const h = this.h;
    const gx = this.gravityH2[0] / (h * h);
    const gy = this.gravityH2[1] / (h * h);
    const gz = this.gravityH2[2] / (h * h);
    for (let s = 0; s < stepCount; s++) {
      this._comVel.x = this._comVel.x * this.retention + gx * h;
      this._comVel.y = this._comVel.y * this.retention + gy * h;
      this._comVel.z = this._comVel.z * this.retention + gz * h;
      this._comPos.x += this._comVel.x * h;
      this._comPos.y += this._comVel.y * h;
      this._comPos.z += this._comVel.z * h;
    }
    const r =
      this._restRadius + (this.aeroActive ? Math.hypot(this.wind[0], this.wind[1], this.wind[2]) * 0.5 : 0) + 0.25;
    min.set(this._comPos.x - r, this._comPos.y - r, this._comPos.z - r);
    max.set(this._comPos.x + r, this._comPos.y + r, this._comPos.z + r);
    this._expandByPoint(this._restMin, 0);
    this._expandByPoint(this._restMax, 0);
    this._includeColliders(this.margin + 0.05);
  }

  private _expandByPoint(p: Readonly<Vector3>, pad: number): void {
    const { min, max } = this.bounds;
    if (p.x - pad < min.x) min.x = p.x - pad;
    if (p.y - pad < min.y) min.y = p.y - pad;
    if (p.z - pad < min.z) min.z = p.z - pad;
    if (p.x + pad > max.x) max.x = p.x + pad;
    if (p.y + pad > max.y) max.y = p.y + pad;
    if (p.z + pad > max.z) max.z = p.z + pad;
  }

  private _includeColliders(pad: number): void {
    for (let i = 0; i < this.colliderCount; i++) {
      const kind = this._colliderKinds[i];
      if (kind === 3) continue; // plane is infinite
      const b = i * 10;
      const cx = this._currColliders[b];
      const cy = this._currColliders[b + 1];
      const cz = this._currColliders[b + 2];
      const dx = this._currColliders[b + 7];
      const dy = this._currColliders[b + 8];
      const dz = this._currColliders[b + 9];
      const r = kind === 0 ? dx : kind === 1 ? dz + Math.max(dx, dy) : Math.hypot(dx, dy, dz);
      _vec.set(cx, cy, cz);
      this._expandByPoint(_vec, r + pad);
    }
  }
}

/** Shared WebGL2 FBO atlas solving up to 16 same-topology cloths together in batched passes. */
export class ClothGpuAtlas {
  private readonly _slots: (ClothGpuDirectHandle | null)[] = [];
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
    private readonly _shared: SharedMeshTopology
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

  addHandle(handle: ClothGpuDirectHandle): number {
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

  removeHandle(handle: ClothGpuDirectHandle): void {
    const slot = handle.tileId;
    if (slot >= 0 && slot < this._slots.length && this._slots[slot] === handle) {
      this._slots[slot] = null;
    }
    handle.tileId = -1;
  }

  markTileStaticDirty(handle: ClothGpuDirectHandle): void {
    if (!this._allocated || !this._ctx.isContextValid) return;
    if (this._generation !== this._ctx.generation) return;
    this._uploadTileStatic(handle);
  }

  markTileSkinDirty(handle: ClothGpuDirectHandle): void {
    if (!this._allocated || !this._ctx.isContextValid) return;
    if (this._generation !== this._ctx.generation) return;
    if (handle.hasSkinnedTargets && !this._hasSkinStorage) {
      this._allocateSkinTex();
    }
    if (this._skinTex) {
      this._uploadTileSkin(handle);
    }
  }

  uploadTileReset(handle: ClothGpuDirectHandle): void {
    if (!this._ctx.isContextValid) return;
    this._ensureReady();
    this._uploadTilePositions(handle);
    this._uploadTileStatic(handle);
    if (handle.hasSkinnedTargets) this.markTileSkinDirty(handle);
  }

  copyTileCurToPrev(handle: ClothGpuDirectHandle): void {
    if (!this._allocated || !this._ctx.isContextValid || this._generation !== this._ctx.generation) return;
    const { tileW, tileH } = this._shared;
    const tx = (handle.tileId % this._tilesX) * tileW;
    const ty = Math.floor(handle.tileId / this._tilesX) * tileH;
    this._ctx.blitFboRegion(this._fbos[this._sCur]!, this._fbos[this._sPrev]!, tx, ty, tx, ty, tileW, tileH);
  }

  /** Step a list of active tiles and TF-bake only those with `steps > 0` (or `bakeHandles`). */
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
    const grid = this._shared.grid;
    const { tileW, tileH } = this._shared;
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
    const strideKey = grid ? this._shared.skipStrides.join(",") : `m${this._shared.graphLayers}`;
    const jacKey = `gpu-jac:${strideKey}:${hasSkin ? 1 : 0}:0:${hasMixedSteps ? 1 : 0}`;
    const jacProg = ctx.getProgram(
      jacKey,
      FULLSCREEN_VS,
      buildJacobiFS({
        grid,
        skipStrides: this._shared.skipStrides,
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
              skipStrides: this._shared.skipStrides,
              hasSkinned: hasSkin,
              fusedMrt: true,
              mixedSteps: hasMixedSteps
            })
          )
        : null;
    const jacMrtLocs = jacMrtProg ? ctx.getUniformLocations(jacMrtProg, JAC_UNIFORMS) : null;

    ctx.beginPass(true, this._texW, this._texH);

    const iters = this._shared.particleCount >= 32768 ? 2 : VBD_ITERS;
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
    ctx.endPass(10, true);
    this.bakeSurfaces(surfaces, !forceBakeAll);
    for (let i = 0; i < surfaces.length; i++) {
      const s = surfaces[i];
      if (s.gpuDirect.steps > 0) {
        s.gpuDirect.advanceHistories(s.gpuDirect.consumed, s.renderer);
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
    const { grid, hasTangents, tileW, tileH, renderCount } = this._shared;
    const varyings = hasTangents ? ["v_OutPos", "v_OutNorm", "v_OutTan"] : ["v_OutPos", "v_OutNorm"];
    const key = grid ? `gpu-bake-grid:${hasTangents ? 1 : 0}` : `gpu-bake-mesh:${hasTangents ? 1 : 0}`;
    const vs = grid ? buildGridBakeVS(hasTangents) : buildMeshBakeVS(hasTangents);
    const prog = ctx.getProgram(key, vs, TF_EMPTY_FS, varyings);
    const locs = ctx.getUniformLocations(prog, BAKE_UNIFORMS);

    ctx.beginPass(false);
    gl.enable(gl.RASTERIZER_DISCARD);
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
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, ctx.transformFeedback);
    const emptyVao = ctx.emptyVao;

    for (let i = 0; i < surfaces.length; i++) {
      const s = surfaces[i];
      const h = s.gpuDirect;
      if (onlyStepped && h.steps === 0) continue;
      const glBuf = ctx.getGLBuffer(s.resource);
      if (!glBuf) continue;
      const vao = h._bindBakeVao(ctx) ?? emptyVao;
      gl.bindVertexArray(vao);
      const tx = (h.tileId % this._tilesX) * tileW;
      const ty = Math.floor(h.tileId / this._tilesX) * tileH;
      gl.uniform2i(locs.uTileOffset, tx, ty);
      gl.uniform1f(locs.uWinding, h.winding);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, glBuf);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, renderCount);
      gl.endTransformFeedback();
    }

    ctx.endPass(3, false);
  }

  destroy(): void {
    this._releaseGLResources();
    this._slots.length = 0;
    this._allocated = false;
  }

  private _bindCommonJacUniforms(locs: Record<(typeof JAC_UNIFORMS)[number], WebGLUniformLocation | null>): void {
    const gl = this._ctx.gl;
    const grid = this._shared.grid;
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
    gl.uniform2i(locs.uClothDim, this._shared.tileW, this._shared.tileH);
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
    this._texW = tilesX * this._shared.tileW;
    this._texH = tilesY * this._shared.tileH;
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

    if (!this._shared.grid) {
      const s = this._shared;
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
    this._texW = tilesX * this._shared.tileW;
    this._texH = tilesY * this._shared.tileH;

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
    const { tileW, tileH } = this._shared;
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

  private _uploadTileAll(handle: ClothGpuDirectHandle): void {
    this._uploadTilePositions(handle);
    this._uploadTileStatic(handle);
    if (this._skinTex && handle.hasSkinnedTargets) {
      this._uploadTileSkin(handle);
    }
  }

  private _uploadTilePositions(handle: ClothGpuDirectHandle): void {
    const gl = this._ctx.gl;
    const { tileW, tileH } = this._shared;
    const dx = (handle.tileId % this._tilesX) * tileW;
    const dy = Math.floor(handle.tileId / this._tilesX) * tileH;
    gl.activeTexture(gl.TEXTURE0);
    for (const slot of [this._sPrev, this._sCur]) {
      gl.bindTexture(gl.TEXTURE_2D, this._tex[slot]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, tileW, tileH, gl.RGBA, gl.FLOAT, handle.initPos);
    }
    this._ctx.unbindTexture2D(0);
  }

  private _uploadTileStatic(handle: ClothGpuDirectHandle): void {
    const gl = this._ctx.gl;
    const { tileW, tileH, particleCount } = this._shared;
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

  private _uploadTileSkin(handle: ClothGpuDirectHandle): void {
    if (!this._skinTex || !handle.skinData) return;
    const gl = this._ctx.gl;
    const { tileW, tileH } = this._shared;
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
