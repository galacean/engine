import { ClothTopology, UniformGridInfo, detectUniformGrid } from "./TopologyBaker";

export const ADJ_TEX_WIDTH = 1024;
const MAX_GRAPH_LAYERS = 24;

export interface DirectAtlasKey {
  readonly meshId: number;
  readonly weld: boolean;
  readonly hasTangents: boolean;
  readonly scaleKey: string;
}

export interface SharedMeshTopology {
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

export function buildSharedTopology(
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
