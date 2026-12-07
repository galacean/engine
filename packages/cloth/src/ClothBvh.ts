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
const [_ab, _ac, _n, _u, _v, _e, _r] = Array.from({ length: 7 }, () => new Vector3());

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

function segDistSq(p: Vector3, a: Vector3, b: Vector3): number {
  Vector3.subtract(b, a, _e);
  Vector3.subtract(p, a, _r);
  const t = Math.max(0, Math.min(1, Vector3.dot(_r, _e) / _e.lengthSquared()));
  return Vector3.distanceSquared(_r, _e.scale(t));
}

function transformPts(src: number[], m: Matrix): Vector3[] {
  const out: Vector3[] = [];
  for (let i = 0; i < src.length; i += 3) out.push(new Vector3(src[i], src[i + 1], src[i + 2]).transformToVec3(m));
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
  const verts = transformPts(sim.localPositions, world);
  const rPts = transformPts(render.localPositions, world);
  const faces: {
    id: number;
    a: Vector3;
    b: Vector3;
    c: Vector3;
    n: Vector3;
    u: Vector3;
    v: Vector3;
    min: Vector3;
    max: Vector3;
  }[] = [];
  for (let i = 0; i < sim.triangles.length; i += 3) {
    const a = verts[sim.renderMap[sim.triangles[i]]];
    const b = verts[sim.renderMap[sim.triangles[i + 1]]];
    const c = verts[sim.renderMap[sim.triangles[i + 2]]];
    Vector3.subtract(b, a, _ab);
    Vector3.subtract(c, a, _ac);
    Vector3.cross(_ab, _ac, _n);
    const area2 = _n.lengthSquared();
    if (!area2) continue;
    Vector3.cross(_ac, _n, _u);
    Vector3.cross(_n, _ab, _v);
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    Vector3.min(min, a, min);
    Vector3.max(max, a, max);
    Vector3.min(min, b, min);
    Vector3.max(max, b, max);
    Vector3.min(min, c, min);
    Vector3.max(max, c, max);
    faces.push({
      id: i / 3,
      a,
      b,
      c,
      n: _n.clone().scale(1 / Math.sqrt(area2)),
      u: _u.clone().scale(1 / area2),
      v: _v.clone().scale(1 / area2),
      min,
      max
    });
  }
  if (!faces.length) throw new Error("Cloth proxy needs a non-degenerate triangle.");
  for (let i = 0, rm = render.renderMap; i < rm.length; i++) {
    const p = rPts[rm[i]];
    const offset = base + 4 * i;
    let best = Infinity;
    for (const f of faces) {
      const dx = Math.max(f.min.x - p.x, p.x - f.max.x, 0);
      const dy = Math.max(f.min.y - p.y, p.y - f.max.y, 0);
      const dz = Math.max(f.min.z - p.z, p.z - f.max.z, 0);
      if (dx * dx + dy * dy + dz * dz >= best) continue;
      Vector3.subtract(p, f.a, _r);
      const u = Vector3.dot(_r, f.u);
      const v = Vector3.dot(_r, f.v);
      const h = Vector3.dot(_r, f.n);
      const d =
        u >= 0 && v >= 0 && u + v <= 1
          ? h * h
          : Math.min(segDistSq(p, f.a, f.b), segDistSq(p, f.b, f.c), segDistSq(p, f.c, f.a));
      if (d < best) {
        best = d;
        words[offset] = f.id;
        floats[offset + 1] = u;
        floats[offset + 2] = v;
        floats[offset + 3] = h * winding;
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
