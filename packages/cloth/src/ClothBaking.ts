import { Matrix } from "@galacean/engine";
import type { ClothTopologyBuffers } from "./ClothBackend";
import type { ClothSurface, ClothTopology } from "./TopologyBaker";

/** Multi-source Dijkstra over world rest edge lengths. Disconnected islands stay unanchored. */
export function bakeTethers(topo: ClothTopologyBuffers, sources: number[]): void {
  const { rest, stretchEdges: edges, anchors, tetherLengths: lengths } = topo;
  anchors.fill(0xffffffff);
  if (!sources.length) return;
  const nbrs: number[][] = Array.from({ length: anchors.length }, () => []);
  for (let i = 0, n = edges.length; i < n; i += 2) {
    const a = edges[i];
    const b = edges[i + 1];
    const d = Math.hypot(
      rest[3 * a] - rest[3 * b],
      rest[3 * a + 1] - rest[3 * b + 1],
      rest[3 * a + 2] - rest[3 * b + 2]
    );
    nbrs[a].push(b, d);
    nbrs[b].push(a, d);
  }
  const heapN: number[] = [];
  const heapD: number[] = [];
  lengths.fill(Infinity);
  for (let i = 0; i < sources.length; i++) {
    const p = sources[i];
    anchors[p] = p;
    lengths[p] = 0;
    heapN.push(p);
    heapD.push(0);
  }
  while (heapN.length) {
    const p = heapN[0];
    const d = heapD[0];
    const lastN = heapN.pop()!;
    const lastD = heapD.pop()!;
    if (heapN.length) {
      let i = 0;
      for (let c = 1; c < heapN.length; c = 2 * i + 1) {
        if (c + 1 < heapN.length && heapD[c + 1] < heapD[c]) c++;
        if (lastD <= heapD[c]) break;
        heapN[i] = heapN[c];
        heapD[i] = heapD[c];
        i = c;
      }
      heapN[i] = lastN;
      heapD[i] = lastD;
    }
    if (d > lengths[p]) continue;
    for (let i = 0, adj = nbrs[p]; i < adj.length; i += 2) {
      const other = adj[i];
      const next = Math.fround(d + adj[i + 1]);
      if (next >= lengths[other]) continue;
      anchors[other] = anchors[p];
      lengths[other] = next;
      let j = heapN.length;
      while (j > 0 && heapD[(j - 1) >> 1] > next) {
        const par = (j - 1) >> 1;
        heapN[j] = heapN[par];
        heapD[j] = heapD[par];
        j = par;
      }
      heapN[j] = other;
      heapD[j] = next;
    }
  }
}

function segDistSq(px: number, py: number, pz: number, f: Float64Array, oa: number, ob: number): number {
  const ax = f[oa],
    ay = f[oa + 1],
    az = f[oa + 2];
  const dx = f[ob] - ax,
    dy = f[ob + 1] - ay,
    dz = f[ob + 2] - az;
  const t = Math.max(
    0,
    Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / (dx * dx + dy * dy + dz * dz))
  );
  const ex = px - ax - t * dx,
    ey = py - ay - t * dy,
    ez = pz - az - t * dz;
  return ex * ex + ey * ey + ez * ez;
}

function boxDistSq(x: number, y: number, z: number, arr: Float64Array, o: number): number {
  const dx = Math.max(arr[o] - x, x - arr[o + 3], 0),
    dy = Math.max(arr[o + 1] - y, y - arr[o + 4], 0),
    dz = Math.max(arr[o + 2] - z, z - arr[o + 5], 0);
  return dx * dx + dy * dy + dz * dz;
}

function transformPts(src: number[], e: Float32Array): Float64Array {
  const out = new Float64Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i],
      y = src[i + 1],
      z = src[i + 2];
    out[i] = x * e[0] + y * e[4] + z * e[8] + e[12];
    out[i + 1] = x * e[1] + y * e[5] + z * e[9] + e[13];
    out[i + 2] = x * e[2] + y * e[6] + z * e[10] + e[14];
  }
  return out;
}

/** Choose the closest closed triangle, then encode the projection on its unbounded plane. */
export function bindProxy(
  render: ClothSurface,
  sim: ClothTopology,
  world: Matrix,
  winding: number,
  words: Uint32Array,
  floats: Float32Array
): void {
  const vertices = transformPts(sim.localPositions, world.elements),
    renderPoints = transformPts(render.localPositions, world.elements),
    rawFaces = sim.triangles.length / 3;
  // Per face (24 f64): a(3), b(3), c(3), normal(3), uAxis(3), vAxis(3), min(3), max(3)
  const fData = new Float64Array(rawFaces * 24),
    fIds = new Uint32Array(rawFaces);
  let faceCount = 0;
  for (let i = 0; i < sim.triangles.length; i += 3) {
    const ia = sim.renderMap[sim.triangles[i]] * 3,
      ib = sim.renderMap[sim.triangles[i + 1]] * 3,
      ic = sim.renderMap[sim.triangles[i + 2]] * 3;
    const abx = vertices[ib] - vertices[ia],
      aby = vertices[ib + 1] - vertices[ia + 1],
      abz = vertices[ib + 2] - vertices[ia + 2],
      acx = vertices[ic] - vertices[ia],
      acy = vertices[ic + 1] - vertices[ia + 1],
      acz = vertices[ic + 2] - vertices[ia + 2];
    const nx = aby * acz - abz * acy,
      ny = abz * acx - abx * acz,
      nz = abx * acy - aby * acx,
      area = Math.hypot(nx, ny, nz);
    if (!area) continue;
    const inv = 1 / area,
      inv2 = inv * inv,
      o = faceCount * 24;
    fIds[faceCount++] = i / 3;
    for (let k = 0; k < 3; k++) {
      const va = (fData[o + k] = vertices[ia + k]);
      const vb = (fData[o + 3 + k] = vertices[ib + k]);
      const vc = (fData[o + 6 + k] = vertices[ic + k]);
      fData[o + 18 + k] = Math.min(va, vb, vc);
      fData[o + 21 + k] = Math.max(va, vb, vc);
    }
    fData[o + 9] = nx * inv;
    fData[o + 10] = ny * inv;
    fData[o + 11] = nz * inv;
    fData[o + 12] = (acy * nz - acz * ny) * inv2;
    fData[o + 13] = (acz * nx - acx * nz) * inv2;
    fData[o + 14] = (acx * ny - acy * nx) * inv2;
    fData[o + 15] = (ny * abz - nz * aby) * inv2;
    fData[o + 16] = (nz * abx - nx * abz) * inv2;
    fData[o + 17] = (nx * aby - ny * abx) * inv2;
  }
  if (!faceCount) throw new Error("Cloth proxy needs a non-degenerate triangle.");

  const chunkSize = 16,
    renderMap = render.renderMap,
    chunkCount = Math.ceil(faceCount / chunkSize),
    bounds = new Float64Array(chunkCount * 6);
  for (let c = 0; c < chunkCount; c++) {
    const start = c * chunkSize,
      end = Math.min(start + chunkSize, faceCount),
      j = c * 6;
    for (let a = 0; a < 3; a++) {
      bounds[j + a] = Infinity;
      bounds[j + a + 3] = -Infinity;
    }
    for (let k = start; k < end; k++) {
      const o = k * 24;
      for (let a = 0; a < 3; a++) {
        bounds[j + a] = Math.min(bounds[j + a], fData[o + 18 + a]);
        bounds[j + a + 3] = Math.max(bounds[j + a + 3], fData[o + 21 + a]);
      }
    }
  }
  for (let i = 0; i < renderMap.length; i++) {
    const rp = renderMap[i] * 3,
      px = renderPoints[rp],
      py = renderPoints[rp + 1],
      pz = renderPoints[rp + 2],
      offset = 4 * i;
    let best = Infinity;
    for (let c = 0; c < chunkCount; c++) {
      if (boxDistSq(px, py, pz, bounds, c * 6) >= best) continue;
      for (let k = c * chunkSize, end = Math.min(k + chunkSize, faceCount); k < end; k++) {
        const o = k * 24;
        if (boxDistSq(px, py, pz, fData, o + 18) >= best) continue;
        const rx = px - fData[o],
          ry = py - fData[o + 1],
          rz = pz - fData[o + 2];
        const u = rx * fData[o + 12] + ry * fData[o + 13] + rz * fData[o + 14],
          v = rx * fData[o + 15] + ry * fData[o + 16] + rz * fData[o + 17],
          h = rx * fData[o + 9] + ry * fData[o + 10] + rz * fData[o + 11];
        const d =
          u >= 0 && v >= 0 && u + v <= 1
            ? h * h
            : Math.min(
                segDistSq(px, py, pz, fData, o, o + 3),
                segDistSq(px, py, pz, fData, o + 3, o + 6),
                segDistSq(px, py, pz, fData, o + 6, o)
              );
        if (d < best) {
          best = d;
          words[offset] = fIds[k];
          floats[offset + 1] = u;
          floats[offset + 2] = v;
          floats[offset + 3] = h * winding;
        }
      }
    }
  }
}
