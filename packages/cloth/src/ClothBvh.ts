import { Matrix, ModelMesh, Vector3, VertexAttribute } from "@galacean/engine";
import { ClothTopology, eachSubMeshTri, readMeshAttribute, readMeshIndices } from "./TopologyBaker";

export interface PackedMeshBvh {
  readonly data: Float32Array;
  readonly boundingRadius: number;
}
export interface HeightfieldSpec {
  readonly nx: number;
  readonly nz: number;
  readonly cellSizeX: number;
  readonly cellSizeZ: number;
  readonly originX: number;
  readonly originZ: number;
  readonly heights: Float32Array;
  readonly minY: number;
  readonly maxY: number;
}

/** Build a flat 8-float-per-node BVH matching `mesh_contact` in Rust (`kind == 6`). */
export function buildMeshColliderBvh(
  pos: Float32Array | readonly Vector3[],
  idx: Uint8Array | Uint16Array | Uint32Array | readonly number[],
  sx = 1,
  sy = 1,
  sz = 1
): PackedMeshBvh {
  const isVec3 = Array.isArray(pos) && (pos.length === 0 || typeof pos[0] !== "number");
  const vertCount = isVec3 ? pos.length : (pos as ArrayLike<number>).length / 3;
  const rawTris = Math.floor(idx.length / 3);
  if (!vertCount || !rawTris) return { data: new Float32Array(0), boundingRadius: 0 };
  const verts = new Float32Array(vertCount * 3);
  const flat = pos as ArrayLike<number>;
  for (let i = 0; i < vertCount; i++) {
    const p = isVec3 ? (pos as readonly Vector3[])[i] : null;
    verts[3 * i] = (p ? p.x : flat[3 * i]) * sx;
    verts[3 * i + 1] = (p ? p.y : flat[3 * i + 1]) * sy;
    verts[3 * i + 2] = (p ? p.z : flat[3 * i + 2]) * sz;
  }
  const triIdx = new Uint32Array(rawTris * 3);
  const triBounds = new Float32Array(rawTris * 6);
  let triCount = 0;
  for (let t = 0; t < rawTris; t++) {
    const a = idx[3 * t];
    const b = idx[3 * t + 1];
    const c = idx[3 * t + 2];
    if (a >= vertCount || b >= vertCount || c >= vertCount || a === b || b === c || c === a) continue;
    const t3 = triCount * 3;
    const b6 = triCount * 6;
    triIdx[t3] = a;
    triIdx[t3 + 1] = b;
    triIdx[t3 + 2] = c;
    for (let k = 0; k < 3; k++) {
      const va = verts[3 * a + k];
      const vb = verts[3 * b + k];
      const vc = verts[3 * c + k];
      triBounds[b6 + k] = Math.min(va, vb, vc);
      triBounds[b6 + k + 3] = Math.max(va, vb, vc);
    }
    triCount++;
  }
  if (!triCount) return { data: new Float32Array(0), boundingRadius: 0 };
  const order = new Uint32Array(triCount);
  for (let i = 0; i < triCount; i++) order[i] = i;
  const nodes: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  const stack: number[] = [0, 0, triCount];
  const cm = new Float64Array(6);
  let nextNode = 1;
  while (stack.length > 0) {
    const count = stack.pop()!;
    const start = stack.pop()!;
    const base = stack.pop()! * 8;
    for (let k = 0; k < 3; k++) {
      nodes[base + k] = cm[k] = Infinity;
      nodes[base + k + 3] = cm[k + 3] = -Infinity;
    }
    for (let i = start, end = start + count; i < end; i++) {
      const b6 = order[i] * 6;
      for (let k = 0; k < 3; k++) {
        const lo = triBounds[b6 + k];
        const hi = triBounds[b6 + k + 3];
        const mid = 0.5 * (lo + hi);
        nodes[base + k] = Math.min(nodes[base + k], lo);
        nodes[base + k + 3] = Math.max(nodes[base + k + 3], hi);
        cm[k] = Math.min(cm[k], mid);
        cm[k + 3] = Math.max(cm[k + 3], mid);
      }
    }
    const dx = cm[3] - cm[0];
    const dy = cm[4] - cm[1];
    const dz = cm[5] - cm[2];
    let leftCount = 0;
    if (count > 4 && Math.max(dx, dy, dz) > 1e-8) {
      const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
      const midVal = cm[axis] + cm[axis + 3];
      let lo = start;
      let hi = start + count - 1;
      while (lo <= hi) {
        const b6 = order[lo] * 6;
        if (triBounds[b6 + axis] + triBounds[b6 + axis + 3] < midVal) lo++;
        else {
          const tmp = order[lo];
          order[lo] = order[hi];
          order[hi--] = tmp;
        }
      }
      leftCount = lo - start;
    }
    if (leftCount === 0 || leftCount === count) {
      nodes[base + 6] = start;
      nodes[base + 7] = count;
      continue;
    }
    const left = nextNode++;
    const right = nextNode++;
    for (let z = 0; z < 16; z++) nodes.push(0);
    nodes[base + 6] = left;
    nodes[base + 7] = -right;
    stack.push(right, start + leftCount, count - leftCount, left, start, leftCount);
  }
  const nodesOff = 12;
  const trisOff = nodesOff + nextNode * 8;
  const vertsOff = trisOff + triCount * 3;
  const data = new Float32Array(vertsOff + vertCount * 3);
  data.set([nextNode, triCount, vertCount, nodesOff, trisOff, vertsOff]);
  for (let i = 0; i < 6; i++) data[6 + i] = nodes[i];
  data.set(nodes, nodesOff);
  for (let i = 0; i < triCount; i++) {
    const t3 = order[i] * 3;
    const dst = trisOff + 3 * i;
    data[dst] = triIdx[t3];
    data[dst + 1] = triIdx[t3 + 1];
    data[dst + 2] = triIdx[t3 + 2];
  }
  data.set(verts, vertsOff);
  const r = (i: number) => Math.max(Math.abs(nodes[i]), Math.abs(nodes[i + 3]));
  return { data, boundingRadius: Math.hypot(r(0), r(1), r(2)) };
}

/** Read geometry from a ModelMesh and build a scaled BVH for collider collision. */
export function buildModelMeshColliderBvh(mesh: ModelMesh, sx: number, sy: number, sz: number): PackedMeshBvh {
  const pos = (mesh.accessible ? mesh.getPositions() : null) ?? readMeshAttribute(mesh, VertexAttribute.Position, 3);
  if (!pos) return { data: new Float32Array(0), boundingRadius: 0 };
  let idx: Uint8Array | Uint16Array | Uint32Array | number[] | undefined =
    (mesh.accessible ? mesh.getIndices() : null) ?? readMeshIndices(mesh);
  if (!idx) {
    const seq: number[] = [];
    if (mesh.subMeshes.length) eachSubMeshTri(mesh, false, (_i, a, b, c) => seq.push(a, b, c));
    else {
      const vertCount = Array.isArray(pos) ? pos.length : pos.length / 3;
      for (let i = 0, n = Math.floor(vertCount / 3) * 3; i < n; i++) seq.push(i);
    }
    idx = seq;
  }
  return buildMeshColliderBvh(pos, idx, sx, sy, sz);
}

/** Multi-source Dijkstra over world rest edge lengths. Disconnected islands stay unanchored. */
export function bakeTethers(
  rest: Float32Array,
  edges: Uint32Array,
  sources: number[],
  anchors: Uint32Array,
  lengths: Float32Array
): void {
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
  const heap: [number, number][] = [];
  lengths.fill(Infinity);
  for (const p of sources) {
    anchors[p] = p;
    lengths[p] = 0;
    heap.push([p, 0]);
  }
  while (heap.length) {
    const [p, d] = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (let c = 1; c < heap.length; c = 2 * i + 1) {
        if (c + 1 < heap.length && heap[c + 1][1] < heap[c][1]) c++;
        if (last[1] <= heap[c][1]) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
    }
    if (d > lengths[p]) continue;
    for (let i = 0, adj = nbrs[p]; i < adj.length; i += 2) {
      const other = adj[i];
      const next = Math.fround(d + adj[i + 1]);
      if (next >= lengths[other]) continue;
      anchors[other] = anchors[p];
      lengths[other] = next;
      let j = heap.length;
      while (j > 0 && heap[(j - 1) >> 1][1] > next) {
        heap[j] = heap[(j - 1) >> 1];
        j = (j - 1) >> 1;
      }
      heap[j] = [other, next];
    }
  }
}

function segDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const dx = bx - ax,
    dy = by - ay,
    dz = bz - az;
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
  render: ClothTopology,
  sim: ClothTopology,
  world: Matrix,
  winding: number,
  words: Uint32Array,
  floats: Float32Array,
  base: number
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
    const ax = vertices[ia],
      ay = vertices[ia + 1],
      az = vertices[ia + 2],
      bx = vertices[ib],
      by = vertices[ib + 1],
      bz = vertices[ib + 2],
      cx = vertices[ic],
      cy = vertices[ic + 1],
      cz = vertices[ic + 2];
    const abx = bx - ax,
      aby = by - ay,
      abz = bz - az,
      acx = cx - ax,
      acy = cy - ay,
      acz = cz - az;
    const nx = aby * acz - abz * acy,
      ny = abz * acx - abx * acz,
      nz = abx * acy - aby * acx,
      area = Math.hypot(nx, ny, nz);
    if (!area) continue;
    const inv = 1 / area,
      inv2 = inv * inv,
      o = faceCount * 24;
    fIds[faceCount++] = i / 3;
    fData[o] = ax;
    fData[o + 1] = ay;
    fData[o + 2] = az;
    fData[o + 3] = bx;
    fData[o + 4] = by;
    fData[o + 5] = bz;
    fData[o + 6] = cx;
    fData[o + 7] = cy;
    fData[o + 8] = cz;
    fData[o + 9] = nx * inv;
    fData[o + 10] = ny * inv;
    fData[o + 11] = nz * inv;
    fData[o + 12] = (acy * nz - acz * ny) * inv2;
    fData[o + 13] = (acz * nx - acx * nz) * inv2;
    fData[o + 14] = (acx * ny - acy * nx) * inv2;
    fData[o + 15] = (ny * abz - nz * aby) * inv2;
    fData[o + 16] = (nz * abx - nx * abz) * inv2;
    fData[o + 17] = (nx * aby - ny * abx) * inv2;
    fData[o + 18] = Math.min(ax, bx, cx);
    fData[o + 19] = Math.min(ay, by, cy);
    fData[o + 20] = Math.min(az, bz, cz);
    fData[o + 21] = Math.max(ax, bx, cx);
    fData[o + 22] = Math.max(ay, by, cy);
    fData[o + 23] = Math.max(az, bz, cz);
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
      offset = base + 4 * i;
    let best = Infinity;
    for (let c = 0; c < chunkCount; c++) {
      if (boxDistSq(px, py, pz, bounds, c * 6) >= best) continue;
      for (let k = c * chunkSize, end = Math.min(k + chunkSize, faceCount); k < end; k++) {
        const o = k * 24;
        if (boxDistSq(px, py, pz, fData, o + 18) >= best) continue;
        const ax = fData[o],
          ay = fData[o + 1],
          az = fData[o + 2],
          rx = px - ax,
          ry = py - ay,
          rz = pz - az;
        const u = rx * fData[o + 12] + ry * fData[o + 13] + rz * fData[o + 14],
          v = rx * fData[o + 15] + ry * fData[o + 16] + rz * fData[o + 17],
          h = rx * fData[o + 9] + ry * fData[o + 10] + rz * fData[o + 11];
        const d =
          u >= 0 && v >= 0 && u + v <= 1
            ? h * h
            : Math.min(
                segDistSq(px, py, pz, ax, ay, az, fData[o + 3], fData[o + 4], fData[o + 5]),
                segDistSq(
                  px,
                  py,
                  pz,
                  fData[o + 3],
                  fData[o + 4],
                  fData[o + 5],
                  fData[o + 6],
                  fData[o + 7],
                  fData[o + 8]
                ),
                segDistSq(px, py, pz, fData[o + 6], fData[o + 7], fData[o + 8], ax, ay, az)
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

/** Pack scaled heightfield samples into the flat f32 layout consumed by `cloth_blob_create`. */
export function buildHeightfieldBlob(
  s: HeightfieldSpec,
  thickness: number,
  sx: number,
  sy: number,
  sz: number
): PackedMeshBvh {
  const count = s.nx * s.nz;
  const data = new Float32Array(8 + count);
  const ox = s.originX * sx;
  const oz = s.originZ * sz;
  const cx = s.cellSizeX * sx;
  const cz = s.cellSizeZ * sz;
  const minY = (sy >= 0 ? s.minY : s.maxY) * sy;
  const maxY = (sy >= 0 ? s.maxY : s.minY) * sy;
  data.set([s.nx, s.nz, cx, cz, ox, oz, minY, maxY]);
  for (let i = 0; i < count; i++) data[8 + i] = s.heights[i] * sy;
  const th = thickness > 0 ? thickness * Math.abs(sy) : 0;
  const ry = thickness > 0 ? Math.max(Math.abs(minY - th), Math.abs(maxY)) : Infinity;
  const r = (o: number, n: number, c: number) => Math.max(Math.abs(o), Math.abs(o + (n - 1) * c));
  return { data, boundingRadius: Number.isFinite(ry) ? Math.hypot(r(ox, s.nx, cx), ry, r(oz, s.nz, cz)) : Infinity };
}
