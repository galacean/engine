import { Matrix, MeshTopology, ModelMesh, Vector3, VertexAttribute } from "@galacean/engine";
import { ClothTopology, readMeshAttribute, readMeshIndices } from "./TopologyBaker";

export interface PackedMeshBvh {
  readonly data: Float32Array;
  readonly boundingRadius: number;
}

const _cMinMax = new Float64Array(6);

/** Build a flat 8-float-per-node BVH matching `mesh_contact` in Rust (`kind == 6`). */
export function buildMeshColliderBvh(
  positions: Float32Array | readonly Vector3[],
  indices: Uint8Array | Uint16Array | Uint32Array | readonly number[],
  scaleX = 1,
  scaleY = 1,
  scaleZ = 1
): PackedMeshBvh {
  const isVec3 = Array.isArray(positions) && (positions.length === 0 || typeof positions[0] !== "number");
  const vertCount = isVec3 ? positions.length : (positions as ArrayLike<number>).length / 3;
  const rawTriCount = Math.floor(indices.length / 3);
  if (!vertCount || !rawTriCount) return { data: new Float32Array(0), boundingRadius: 0 };

  const verts = new Float32Array(vertCount * 3);
  for (let i = 0; i < vertCount; i++) {
    if (isVec3) {
      const v = (positions as readonly Vector3[])[i];
      verts[3 * i] = v.x * scaleX;
      verts[3 * i + 1] = v.y * scaleY;
      verts[3 * i + 2] = v.z * scaleZ;
    } else {
      const s = positions as ArrayLike<number>;
      verts[3 * i] = s[3 * i] * scaleX;
      verts[3 * i + 1] = s[3 * i + 1] * scaleY;
      verts[3 * i + 2] = s[3 * i + 2] * scaleZ;
    }
  }

  const triIndices = new Uint32Array(rawTriCount * 3),
    triBounds = new Float32Array(rawTriCount * 6),
    triCentroids = new Float32Array(rawTriCount * 3);
  let triCount = 0;
  for (let t = 0; t < rawTriCount; t++) {
    const a = indices[3 * t],
      b = indices[3 * t + 1],
      c = indices[3 * t + 2];
    if (a >= vertCount || b >= vertCount || c >= vertCount || a === b || b === c || c === a) continue;
    const t3 = triCount * 3,
      b6 = triCount * 6;
    triIndices[t3] = a;
    triIndices[t3 + 1] = b;
    triIndices[t3 + 2] = c;
    for (let k = 0; k < 3; k++) {
      const va = verts[3 * a + k],
        vb = verts[3 * b + k],
        vc = verts[3 * c + k];
      triBounds[b6 + k] = Math.min(va, vb, vc);
      triBounds[b6 + k + 3] = Math.max(va, vb, vc);
      triCentroids[t3 + k] = (va + vb + vc) * (1 / 3);
    }
    triCount++;
  }
  if (!triCount) return { data: new Float32Array(0), boundingRadius: 0 };

  const order = new Uint32Array(triCount);
  for (let i = 0; i < triCount; i++) order[i] = i;

  const nodes: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  let nextNode = 1;
  const stack: number[] = [0, 0, triCount];
  while (stack.length > 0) {
    const count = stack.pop()!,
      start = stack.pop()!,
      base = stack.pop()! * 8;
    for (let k = 0; k < 3; k++) {
      nodes[base + k] = _cMinMax[k] = Infinity;
      nodes[base + k + 3] = _cMinMax[k + 3] = -Infinity;
    }
    for (let i = start, end = start + count; i < end; i++) {
      const ti = order[i],
        b6 = ti * 6,
        c3 = ti * 3;
      for (let k = 0; k < 3; k++) {
        nodes[base + k] = Math.min(nodes[base + k], triBounds[b6 + k]);
        nodes[base + k + 3] = Math.max(nodes[base + k + 3], triBounds[b6 + k + 3]);
        _cMinMax[k] = Math.min(_cMinMax[k], triCentroids[c3 + k]);
        _cMinMax[k + 3] = Math.max(_cMinMax[k + 3], triCentroids[c3 + k]);
      }
    }
    const dx = _cMinMax[3] - _cMinMax[0],
      dy = _cMinMax[4] - _cMinMax[1],
      dz = _cMinMax[5] - _cMinMax[2];
    if (count <= 4 || Math.max(dx, dy, dz) <= 1e-8) {
      nodes[base + 6] = start;
      nodes[base + 7] = count;
      continue;
    }
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2,
      midVal = 0.5 * (_cMinMax[axis] + _cMinMax[axis + 3]);
    let lo = start,
      hi = start + count - 1;
    while (lo <= hi) {
      if (triCentroids[order[lo] * 3 + axis] < midVal) lo++;
      else {
        const tmp = order[lo];
        order[lo] = order[hi];
        order[hi--] = tmp;
      }
    }
    const leftCount = lo - start;
    if (leftCount === 0 || leftCount === count) {
      nodes[base + 6] = start;
      nodes[base + 7] = count;
      continue;
    }
    const left = nextNode++,
      right = nextNode++;
    for (let z = 0; z < 16; z++) nodes.push(0);
    nodes[base + 6] = left;
    nodes[base + 7] = -right;
    stack.push(right, start + leftCount, count - leftCount, left, start, leftCount);
  }

  const nodesOff = 12,
    trisOff = nodesOff + nextNode * 8,
    vertsOff = trisOff + triCount * 3;
  const data = new Float32Array(vertsOff + vertCount * 3);
  data[0] = nextNode;
  data[1] = triCount;
  data[2] = vertCount;
  data[3] = nodesOff;
  data[4] = trisOff;
  data[5] = vertsOff;
  for (let i = 0; i < 6; i++) data[6 + i] = nodes[i];
  data.set(nodes, nodesOff);
  for (let i = 0; i < triCount; i++) {
    const t3 = order[i] * 3,
      dst = trisOff + 3 * i;
    data[dst] = triIndices[t3];
    data[dst + 1] = triIndices[t3 + 1];
    data[dst + 2] = triIndices[t3 + 2];
  }
  data.set(verts, vertsOff);
  return {
    data,
    boundingRadius: Math.hypot(
      Math.max(Math.abs(nodes[0]), Math.abs(nodes[3])),
      Math.max(Math.abs(nodes[1]), Math.abs(nodes[4])),
      Math.max(Math.abs(nodes[2]), Math.abs(nodes[5]))
    )
  };
}

function sequentialTriangleIndices(mesh: ModelMesh, vertCount: number): Uint32Array {
  if (!mesh.subMeshes.length) {
    const tris = Math.floor(vertCount / 3) * 3,
      out = new Uint32Array(tris);
    for (let i = 0; i < tris; i++) out[i] = i;
    return out;
  }
  const out: number[] = [];
  for (let i = 0, n = mesh.subMeshes.length; i < n; i++) {
    const { start, count, topology } = mesh.subMeshes[i];
    if (
      topology !== MeshTopology.Triangles &&
      topology !== MeshTopology.TriangleStrip &&
      topology !== MeshTopology.TriangleFan
    )
      continue;
    for (let run = 2; run < count; ) {
      const flip = topology === MeshTopology.TriangleStrip && run % 2 === 1;
      const a =
        topology === MeshTopology.TriangleStrip
          ? start + run - (flip ? 1 : 2)
          : topology === MeshTopology.Triangles
            ? start + run - 2
            : start;
      const b = topology === MeshTopology.TriangleStrip ? start + run - (flip ? 2 : 1) : start + run - 1;
      out.push(a, b, start + run);
      run += topology === MeshTopology.Triangles ? 3 : 1;
    }
  }
  return new Uint32Array(out);
}

/** Read geometry from a ModelMesh and build a scaled BVH for collider collision. */
export function buildModelMeshColliderBvh(mesh: ModelMesh, sx: number, sy: number, sz: number): PackedMeshBvh {
  const positions =
    (mesh.accessible ? mesh.getPositions() : null) ?? readMeshAttribute(mesh, VertexAttribute.Position, 3);
  if (!positions) return { data: new Float32Array(0), boundingRadius: 0 };
  const indices =
    (mesh.accessible ? mesh.getIndices() : null) ??
    readMeshIndices(mesh) ??
    sequentialTriangleIndices(mesh, positions.length / 3);
  return buildMeshColliderBvh(positions, indices, sx, sy, sz);
}

type Neighbor = { particle: number; distance: number };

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
  const neighbors: Neighbor[][] = Array.from({ length: anchors.length }, () => []);
  for (let i = 0, n = edges.length; i < n; i += 2) {
    const a = edges[i],
      b = edges[i + 1],
      distance = Math.hypot(
        rest[3 * a] - rest[3 * b],
        rest[3 * a + 1] - rest[3 * b + 1],
        rest[3 * a + 2] - rest[3 * b + 2]
      );
    neighbors[a].push({ particle: b, distance });
    neighbors[b].push({ particle: a, distance });
  }
  const heap: Neighbor[] = [];
  lengths.fill(Infinity);
  for (let i = 0; i < sources.length; i++) {
    const p = sources[i];
    anchors[p] = p;
    lengths[p] = 0;
    heap.push({ particle: p, distance: 0 });
  }
  while (heap.length) {
    const { particle, distance } = heap[0],
      last = heap.pop()!;
    if (heap.length) {
      let parent = 0;
      for (let child = 1; child < heap.length; child = 2 * parent + 1) {
        if (child + 1 < heap.length && heap[child + 1].distance < heap[child].distance) child++;
        if (last.distance <= heap[child].distance) break;
        heap[parent] = heap[child];
        parent = child;
      }
      heap[parent] = last;
    }
    if (distance > lengths[particle]) continue;
    const adjacent = neighbors[particle];
    for (let i = 0; i < adjacent.length; i++) {
      const other = adjacent[i].particle,
        next = Math.fround(distance + adjacent[i].distance);
      if (next >= lengths[other]) continue;
      anchors[other] = anchors[particle];
      lengths[other] = next;
      let j = heap.length;
      while (j > 0) {
        const parent = (j - 1) >> 1;
        if (heap[parent].distance <= next) break;
        heap[j] = heap[parent];
        j = parent;
      }
      heap[j] = { particle: other, distance: next };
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

/** Pack scaled heightfield samples into the flat f32 layout consumed by `cloth_blob_create`. */
export function buildHeightfieldBlob(
  spec: HeightfieldSpec,
  thickness: number,
  sx: number,
  sy: number,
  sz: number
): PackedMeshBvh {
  const count = spec.nx * spec.nz,
    data = new Float32Array(8 + count);
  const ox = spec.originX * sx,
    oz = spec.originZ * sz,
    cx = spec.cellSizeX * sx,
    cz = spec.cellSizeZ * sz;
  const minY = (sy >= 0 ? spec.minY : spec.maxY) * sy,
    maxY = (sy >= 0 ? spec.maxY : spec.minY) * sy;
  data[0] = spec.nx;
  data[1] = spec.nz;
  data[2] = cx;
  data[3] = cz;
  data[4] = ox;
  data[5] = oz;
  data[6] = minY;
  data[7] = maxY;
  for (let i = 0; i < count; i++) data[8 + i] = spec.heights[i] * sy;
  const th = thickness > 0 ? thickness * Math.abs(sy) : 0;
  const rx = Math.max(Math.abs(ox), Math.abs(ox + (spec.nx - 1) * cx));
  const ry = thickness > 0 ? Math.max(Math.abs(minY - th), Math.abs(maxY)) : Infinity;
  const rz = Math.max(Math.abs(oz), Math.abs(oz + (spec.nz - 1) * cz));
  return { data, boundingRadius: Number.isFinite(ry) ? Math.hypot(rx, ry, rz) : Infinity };
}
