import { Buffer, MeshTopology, ModelMesh, VertexAttribute, Vector3, Matrix } from "@galacean/engine";

export interface ClothTopology {
  localPositions: number[];
  renderMap: Uint32Array;
  normalGroups: Uint32Array;
  triangles: number[];
  stretch: number[];
  shearStart: number;
  bend: number[];
  inactiveParticles: Uint32Array | null;
  uv: Float32Array | null;
  tangents: Float32Array | null;
  red: Float32Array | null;
  joints: Float32Array | null;
  weights: Float32Array | null;
  normals: Float32Array | null;
}

/** Read the uploaded layout, including meshes whose CPU vertex arrays were released. */
export function bakeTopology(
  mesh: ModelMesh,
  weld: boolean,
  skinned = false,
  backstop = false,
  subMeshIndex = -1
): ClothTopology {
  if (subMeshIndex >= mesh.subMeshes.length || subMeshIndex < -1) {
    throw new RangeError(`Cloth subMeshIndex ${subMeshIndex} is out of bounds.`);
  }
  const count = mesh.vertexCount;
  const buffers = new Map<Buffer, Uint8Array>();
  function read(buffer: Buffer): Uint8Array {
    let bytes = buffers.get(buffer);
    if (!bytes) {
      if (buffer.readable) bytes = buffer.data!;
      else {
        bytes = new Uint8Array(buffer.byteLength);
        buffer.getData(bytes);
      }
      buffers.set(buffer, bytes);
    }
    return bytes;
  }
  function attribute(name: VertexAttribute, components: number): Float32Array | null {
    const element = mesh.getVertexElement(name);
    if (!element) return null;
    const binding = mesh.vertexBufferBindings[element.bindingIndex]!;
    const bytes = read(binding.buffer);
    const { type, normalized, normalizedScaleFactor, size } = element._formatMetaInfo;
    const data = mesh._getVertexTypedArray(bytes.buffer, type)!;
    const width = data.BYTES_PER_ELEMENT;
    const offset = (element.offset + bytes.byteOffset) / width;
    const stride = binding.stride / width;
    const result = new Float32Array(count * components);
    for (let i = 0; i < count; i++) {
      for (let k = 0, n = Math.min(components, size); k < n; k++) {
        const value = data[offset + i * stride + k];
        result[i * components + k] = normalized ? Math.max(-1, value * normalizedScaleFactor) : value;
      }
    }
    return result;
  }

  const positions = attribute(VertexAttribute.Position, 3);
  if (!positions || !count) throw new Error("Cloth requires an uploaded ModelMesh with POSITION vertices.");
  const normals = attribute(VertexAttribute.Normal, 3);
  const joints = skinned ? attribute(VertexAttribute.BoneIndex, 4) : null;
  const weights = skinned ? attribute(VertexAttribute.BoneWeight, 4) : null;
  const localPositions: number[] = [];
  const renderMap = new Uint32Array(count);
  const normalGroups = new Uint32Array(count);
  const particles = new Map<string, number>();
  const groups = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const j = 3 * i;
    const x = positions[j],
      y = positions[j + 1],
      z = positions[j + 2];
    let key = weld ? `${x},${y},${z}` : "";
    if (weld && weights && joints) {
      const influences: string[] = [];
      for (let k = i * 4; k < i * 4 + 4; k++) if (weights[k]) influences.push(`${joints[k]}:${weights[k]}`);
      key += "|" + influences.sort().join(",");
    }
    if (weld && backstop && normals) key += `|${normals[j]},${normals[j + 1]},${normals[j + 2]}`;
    let particle = weld ? particles.get(key) : undefined;
    if (particle === undefined) {
      particle = localPositions.length / 3;
      localPositions.push(x, y, z);
      if (weld) particles.set(key, particle);
    }
    renderMap[i] = particle;
    if (normals && weld) {
      const key = `${particle}:${normals[j]},${normals[j + 1]},${normals[j + 2]}`;
      let group = groups.get(key);
      if (group === undefined) groups.set(key, (group = groups.size));
      normalGroups[i] = group;
    } else normalGroups[i] = particle;
  }

  const indexBinding = mesh._primitive.indexBufferBinding;
  let indices: Uint8Array | Uint16Array | Uint32Array | undefined;
  if (indexBinding) {
    const bytes = read(indexBinding.buffer);
    const Type = [Uint8Array, Uint16Array, Uint32Array][indexBinding.format];
    indices = new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
  }
  const triangles: number[] = [];
  const stretch: number[] = [];
  const bend: number[] = [];
  const opposites = new Map<number, number>();
  const stretchPairs = new Set<number>();
  const edgeOpposites: number[] = [];
  const particlesCount = localPositions.length / 3;
  const activeMask = subMeshIndex >= 0 ? new Uint8Array(particlesCount) : null;
  function edge(a: number, b: number, opposite: number): void {
    const key = Math.min(a, b) * particlesCount + Math.max(a, b);
    const other = opposites.get(key);
    if (other === undefined) {
      opposites.set(key, opposite);
      stretch.push(a, b);
      stretchPairs.add(key);
    } else if (other !== opposite) {
      edgeOpposites.push(a, b, other, opposite);
    }
  }
  const restart = indices ? 2 ** (8 * indices.BYTES_PER_ELEMENT) - 1 : -1;
  for (let i = 0, n = mesh.subMeshes.length; i < n; i++) {
    const { start, count: length, topology } = mesh.subMeshes[i];
    if (
      topology !== MeshTopology.Triangles &&
      topology !== MeshTopology.TriangleStrip &&
      topology !== MeshTopology.TriangleFan
    )
      throw new Error("Cloth requires triangle, triangle strip or triangle fan submeshes.");
    const simActive = subMeshIndex < 0 || i === subMeshIndex;
    // WebGL 2 restarts indexed runs at the maximum value of their index type.
    let first = 0,
      second = 0,
      run = 0;
    for (let k = start, end = start + length; k < end; k++) {
      const vertex = indices ? indices[k] : k;
      if (vertex === restart) {
        run = 0;
        continue;
      }
      if (!(vertex < count)) throw new Error("Cloth triangle index exceeds the mesh vertex count.");
      if (run === 0) first = vertex;
      else if (run === 1) second = vertex;
      else {
        const flip = topology === MeshTopology.TriangleStrip && run % 2 === 1;
        const a = flip ? second : first;
        const b = flip ? first : second;
        const pa = renderMap[a],
          pb = renderMap[b],
          pc = renderMap[vertex];
        if (pa !== pb && pb !== pc && pc !== pa) {
          triangles.push(a, b, vertex);
          if (simActive) {
            if (activeMask) {
              activeMask[pa] = 1;
              activeMask[pb] = 1;
              activeMask[pc] = 1;
            }
            edge(pa, pb, pc);
            edge(pb, pc, pa);
            edge(pc, pa, pb);
          }
        }
        if (topology === MeshTopology.Triangles) {
          run = 0;
          continue;
        }
        if (topology === MeshTopology.TriangleStrip) first = second;
        second = vertex;
      }
      run++;
    }
  }
  const shearKeys = new Set<number>();
  for (let i = 0; i < edgeOpposites.length; i += 4) {
    const a = edgeOpposites[i];
    const b = edgeOpposites[i + 1];
    const c = edgeOpposites[i + 2];
    const d = edgeOpposites[i + 3];
    const pair = Math.min(c, d) * particlesCount + Math.max(c, d);
    if (stretchPairs.has(pair)) continue;
    const ax = localPositions[3 * a],
      ay = localPositions[3 * a + 1],
      az = localPositions[3 * a + 2];
    const bx = localPositions[3 * b],
      by = localPositions[3 * b + 1],
      bz = localPositions[3 * b + 2];
    const cx = localPositions[3 * c],
      cy = localPositions[3 * c + 1],
      cz = localPositions[3 * c + 2];
    const dx = localPositions[3 * d],
      dy = localPositions[3 * d + 1],
      dz = localPositions[3 * d + 2];
    const abx = bx - ax,
      aby = by - ay,
      abz = bz - az;
    const acx = cx - ax,
      acy = cy - ay,
      acz = cz - az;
    const adx = dx - ax,
      ady = dy - ay,
      adz = dz - az;
    const n1x = aby * acz - abz * acy,
      n1y = abz * acx - abx * acz,
      n1z = abx * acy - aby * acx;
    const n2x = ady * abz - adz * aby,
      n2y = adz * abx - adx * abz,
      n2z = adx * aby - ady * abx;
    const nDot = n1x * n2x + n1y * n2y + n1z * n2z;
    const n1Sq = n1x * n1x + n1y * n1y + n1z * n1z;
    const n2Sq = n2x * n2x + n2y * n2y + n2z * n2z;
    if (!(nDot > 0 && n1Sq > 0 && n2Sq > 0 && nDot * nDot > 0.81 * n1Sq * n2Sq)) continue;
    const cax = ax - cx,
      cay = ay - cy,
      caz = az - cz;
    const cbx = bx - cx,
      cby = by - cy,
      cbz = bz - cz;
    const cDot = cax * cbx + cay * cby + caz * cbz;
    if (cDot > 0.25 * Math.sqrt((cax * cax + cay * cay + caz * caz) * (cbx * cbx + cby * cby + cbz * cbz))) continue;
    const dax = ax - dx,
      day = ay - dy,
      daz = az - dz;
    const dbx = bx - dx,
      dby = by - dy,
      dbz = bz - dz;
    const dDot = dax * dbx + day * dby + daz * dbz;
    if (dDot > 0.25 * Math.sqrt((dax * dax + day * day + daz * daz) * (dbx * dbx + dby * dby + dbz * dbz))) continue;
    stretchPairs.add(pair);
    shearKeys.add(Math.min(a, b) * particlesCount + Math.max(a, b));
    shearKeys.add(pair);
    stretch.push(c, d);
  }
  let shearStart = stretch.length / 2;
  if (shearKeys.size > 0) {
    const primary: number[] = [];
    const shear: number[] = [];
    for (let i = 0; i < stretch.length; i += 2) {
      const u = stretch[i];
      const v = stretch[i + 1];
      const key = Math.min(u, v) * particlesCount + Math.max(u, v);
      if (shearKeys.has(key)) shear.push(u, v);
      else primary.push(u, v);
    }
    shearStart = primary.length / 2;
    stretch.length = 0;
    stretch.push(...primary, ...shear);
  }
  let inactiveParticles: Uint32Array | null = null;
  if (activeMask) {
    let inactiveCount = 0;
    for (let i = 0; i < particlesCount; i++) if (!activeMask[i]) inactiveCount++;
    if (inactiveCount > 0) {
      inactiveParticles = new Uint32Array(inactiveCount);
      for (let i = 0, dst = 0; i < particlesCount; i++) if (!activeMask[i]) inactiveParticles[dst++] = i;
    }
  }
  const adj: number[][] = Array.from({ length: particlesCount }, () => []);
  for (let i = 0; i < stretch.length; i += 2) {
    const a = stretch[i],
      b = stretch[i + 1];
    adj[a].push(b);
    adj[b].push(a);
  }
  const bendPairs = new Set<number>();
  const bendDegree = new Int32Array(particlesCount);
  for (let v = 0; v < particlesCount; v++) {
    const nbrs = adj[v];
    const vx = localPositions[3 * v],
      vy = localPositions[3 * v + 1],
      vz = localPositions[3 * v + 2];
    for (let i = 0, n = nbrs.length; i < n; i++) {
      const a = nbrs[i];
      const ux = vx - localPositions[3 * a],
        uy = vy - localPositions[3 * a + 1],
        uz = vz - localPositions[3 * a + 2];
      const uSq = ux * ux + uy * uy + uz * uz;
      for (let j = i + 1; j < n; j++) {
        const b = nbrs[j];
        const wx = localPositions[3 * b] - vx,
          wy = localPositions[3 * b + 1] - vy,
          wz = localPositions[3 * b + 2] - vz;
        const dot = ux * wx + uy * wy + uz * wz;
        if (dot <= 0) continue;
        const wSq = wx * wx + wy * wy + wz * wz;
        const crossX = uy * wz - uz * wy,
          crossY = uz * wx - ux * wz,
          crossZ = ux * wy - uy * wx;
        const crossSq = crossX * crossX + crossY * crossY + crossZ * crossZ;
        if (crossSq >= 0.0256 * uSq * wSq) continue;
        const pair = Math.min(a, b) * particlesCount + Math.max(a, b);
        if (stretchPairs.has(pair) || bendPairs.has(pair)) continue;
        bendPairs.add(pair);
        bend.push(a, b);
        bendDegree[a]++;
        bendDegree[b]++;
        bendDegree[v]++;
      }
    }
  }
  for (let i = 0; i < edgeOpposites.length; i += 4) {
    const c = edgeOpposites[i + 2];
    const d = edgeOpposites[i + 3];
    const pair = Math.min(c, d) * particlesCount + Math.max(c, d);
    if (!stretchPairs.has(pair) && !bendPairs.has(pair) && (bendDegree[c] === 0 || bendDegree[d] === 0)) {
      bendPairs.add(pair);
      bend.push(c, d);
    }
  }
  return {
    localPositions,
    renderMap,
    normalGroups,
    triangles,
    stretch,
    shearStart,
    bend,
    inactiveParticles,
    uv: attribute(VertexAttribute.UV, 2),
    tangents: attribute(VertexAttribute.Tangent, 4),
    joints,
    weights,
    normals: backstop ? normals : null,
    red: attribute(VertexAttribute.Color, 1)
  };
}

export interface PackedMeshBvh {
  readonly data: Float32Array;
  readonly boundingRadius: number;
}

const modelBvhCache = new WeakMap<ModelMesh, Map<string, PackedMeshBvh>>();

function readBufferBytes(buffer: Buffer): Uint8Array {
  if (buffer.readable && buffer.data) return buffer.data;
  const bytes = new Uint8Array(buffer.byteLength);
  buffer.getData(bytes);
  return bytes;
}

/** Build a flat 8-float-per-node BVH matching `mesh_contact` in Rust (`kind == 6`). */
export function buildMeshColliderBvh(
  positions: Float32Array | readonly Vector3[],
  indices: Uint8Array | Uint16Array | Uint32Array | readonly number[],
  scaleX = 1,
  scaleY = 1,
  scaleZ = 1
): PackedMeshBvh {
  const isVec3Array = Array.isArray(positions) && (positions.length === 0 || typeof positions[0] !== "number");
  const vertCount = isVec3Array ? positions.length : (positions as ArrayLike<number>).length / 3;
  const rawTriCount = Math.floor(indices.length / 3);
  if (vertCount === 0 || rawTriCount === 0) {
    return { data: new Float32Array(0), boundingRadius: 0 };
  }

  const verts = new Float32Array(vertCount * 3);
  if (isVec3Array) {
    const src = positions as readonly Vector3[];
    for (let i = 0; i < vertCount; i++) {
      const v = src[i];
      verts[3 * i] = v.x * scaleX;
      verts[3 * i + 1] = v.y * scaleY;
      verts[3 * i + 2] = v.z * scaleZ;
    }
  } else {
    const src = positions as ArrayLike<number>;
    for (let i = 0; i < vertCount; i++) {
      verts[3 * i] = src[3 * i] * scaleX;
      verts[3 * i + 1] = src[3 * i + 1] * scaleY;
      verts[3 * i + 2] = src[3 * i + 2] * scaleZ;
    }
  }

  const triIndices = new Uint32Array(rawTriCount * 3);
  const tMinX = new Float32Array(rawTriCount);
  const tMinY = new Float32Array(rawTriCount);
  const tMinZ = new Float32Array(rawTriCount);
  const tMaxX = new Float32Array(rawTriCount);
  const tMaxY = new Float32Array(rawTriCount);
  const tMaxZ = new Float32Array(rawTriCount);
  const cx = new Float32Array(rawTriCount);
  const cy = new Float32Array(rawTriCount);
  const cz = new Float32Array(rawTriCount);

  let triCount = 0;
  for (let t = 0; t < rawTriCount; t++) {
    const a = indices[3 * t];
    const b = indices[3 * t + 1];
    const c = indices[3 * t + 2];
    if (a >= vertCount || b >= vertCount || c >= vertCount || a === b || b === c || c === a) continue;
    const ax = verts[3 * a],
      ay = verts[3 * a + 1],
      az = verts[3 * a + 2];
    const bx = verts[3 * b],
      by = verts[3 * b + 1],
      bz = verts[3 * b + 2];
    const ccx = verts[3 * c],
      ccy = verts[3 * c + 1],
      ccz = verts[3 * c + 2];
    triIndices[3 * triCount] = a;
    triIndices[3 * triCount + 1] = b;
    triIndices[3 * triCount + 2] = c;
    tMinX[triCount] = Math.min(ax, bx, ccx);
    tMinY[triCount] = Math.min(ay, by, ccy);
    tMinZ[triCount] = Math.min(az, bz, ccz);
    tMaxX[triCount] = Math.max(ax, bx, ccx);
    tMaxY[triCount] = Math.max(ay, by, ccy);
    tMaxZ[triCount] = Math.max(az, bz, ccz);
    cx[triCount] = (ax + bx + ccx) * (1 / 3);
    cy[triCount] = (ay + by + ccy) * (1 / 3);
    cz[triCount] = (az + bz + ccz) * (1 / 3);
    triCount++;
  }
  if (triCount === 0) {
    return { data: new Float32Array(0), boundingRadius: 0 };
  }

  const order = new Uint32Array(triCount);
  for (let i = 0; i < triCount; i++) order[i] = i;

  const nodes: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  let nextNode = 1;
  const stack: number[] = [0, 0, triCount];
  while (stack.length > 0) {
    const count = stack.pop()!;
    const start = stack.pop()!;
    const node = stack.pop()!;

    let bminX = Infinity,
      bminY = Infinity,
      bminZ = Infinity,
      bmaxX = -Infinity,
      bmaxY = -Infinity,
      bmaxZ = -Infinity;
    let cminX = Infinity,
      cminY = Infinity,
      cminZ = Infinity,
      cmaxX = -Infinity,
      cmaxY = -Infinity,
      cmaxZ = -Infinity;
    for (let i = start, end = start + count; i < end; i++) {
      const ti = order[i];
      bminX = Math.min(bminX, tMinX[ti]);
      bminY = Math.min(bminY, tMinY[ti]);
      bminZ = Math.min(bminZ, tMinZ[ti]);
      bmaxX = Math.max(bmaxX, tMaxX[ti]);
      bmaxY = Math.max(bmaxY, tMaxY[ti]);
      bmaxZ = Math.max(bmaxZ, tMaxZ[ti]);
      cminX = Math.min(cminX, cx[ti]);
      cminY = Math.min(cminY, cy[ti]);
      cminZ = Math.min(cminZ, cz[ti]);
      cmaxX = Math.max(cmaxX, cx[ti]);
      cmaxY = Math.max(cmaxY, cy[ti]);
      cmaxZ = Math.max(cmaxZ, cz[ti]);
    }
    const base = node * 8;
    nodes[base] = bminX;
    nodes[base + 1] = bminY;
    nodes[base + 2] = bminZ;
    nodes[base + 3] = bmaxX;
    nodes[base + 4] = bmaxY;
    nodes[base + 5] = bmaxZ;

    if (count <= 4) {
      nodes[base + 6] = start;
      nodes[base + 7] = count;
      continue;
    }

    const dx = cmaxX - cminX,
      dy = cmaxY - cminY,
      dz = cmaxZ - cminZ;
    const span = Math.max(dx, dy, dz);
    if (span <= 1e-8) {
      nodes[base + 6] = start;
      nodes[base + 7] = count;
      continue;
    }
    const centroids = dx >= dy && dx >= dz ? cx : dy >= dz ? cy : cz;
    const midVal =
      dx >= dy && dx >= dz ? 0.5 * (cminX + cmaxX) : dy >= dz ? 0.5 * (cminY + cmaxY) : 0.5 * (cminZ + cmaxZ);
    let lo = start;
    let hi = start + count - 1;
    while (lo <= hi) {
      if (centroids[order[lo]] < midVal) lo++;
      else {
        const tmp = order[lo];
        order[lo] = order[hi];
        order[hi] = tmp;
        hi--;
      }
    }
    const leftCount = lo - start;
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
    stack.push(right, start + leftCount, count - leftCount);
    stack.push(left, start, leftCount);
  }

  const nodesOff = 12;
  const trisOff = nodesOff + nextNode * 8;
  const vertsOff = trisOff + triCount * 3;
  const data = new Float32Array(vertsOff + vertCount * 3);
  data[0] = nextNode;
  data[1] = triCount;
  data[2] = vertCount;
  data[3] = nodesOff;
  data[4] = trisOff;
  data[5] = vertsOff;
  data[6] = nodes[0];
  data[7] = nodes[1];
  data[8] = nodes[2];
  data[9] = nodes[3];
  data[10] = nodes[4];
  data[11] = nodes[5];
  data.set(nodes, nodesOff);
  for (let i = 0; i < triCount; i++) {
    const t = order[i];
    data[trisOff + 3 * i] = triIndices[3 * t];
    data[trisOff + 3 * i + 1] = triIndices[3 * t + 1];
    data[trisOff + 3 * i + 2] = triIndices[3 * t + 2];
  }
  data.set(verts, vertsOff);

  const rx = Math.max(Math.abs(nodes[0]), Math.abs(nodes[3]));
  const ry = Math.max(Math.abs(nodes[1]), Math.abs(nodes[4]));
  const rz = Math.max(Math.abs(nodes[2]), Math.abs(nodes[5]));
  return { data, boundingRadius: Math.hypot(rx, ry, rz) };
}

/** Read geometry from a ModelMesh and cache its scaled BVH for collider collision. */
export function getModelMeshColliderBvh(
  mesh: ModelMesh,
  scaleX: number,
  scaleY: number,
  scaleZ: number
): PackedMeshBvh {
  const key = `${scaleX},${scaleY},${scaleZ}`;
  let byScale = modelBvhCache.get(mesh);
  const cached = byScale?.get(key);
  if (cached) return cached;

  let positions: Float32Array | readonly Vector3[] | null = mesh.accessible ? mesh.getPositions() : null;
  if (!positions) {
    const element = mesh.getVertexElement(VertexAttribute.Position);
    const count = mesh.vertexCount;
    if (element && count) {
      const binding = mesh.vertexBufferBindings[element.bindingIndex]!;
      const bytes = readBufferBytes(binding.buffer);
      const { type, normalized, normalizedScaleFactor } = element._formatMetaInfo;
      const typed = mesh._getVertexTypedArray(bytes.buffer, type)!;
      const width = typed.BYTES_PER_ELEMENT;
      const offset = (element.offset + bytes.byteOffset) / width;
      const stride = binding.stride / width;
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) {
          const val = typed[offset + i * stride + k];
          arr[3 * i + k] = normalized ? Math.max(-1, val * normalizedScaleFactor) : val;
        }
      }
      positions = arr;
    }
  }

  let indices: Uint8Array | Uint16Array | Uint32Array | number[] | null = mesh.accessible ? mesh.getIndices() : null;
  if (!indices) {
    const indexBinding = mesh._primitive.indexBufferBinding;
    if (indexBinding) {
      const bytes = readBufferBytes(indexBinding.buffer);
      const Type = [Uint8Array, Uint16Array, Uint32Array][indexBinding.format];
      indices = new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
    }
  }

  let bvh: PackedMeshBvh;
  if (!positions || !indices) {
    bvh = { data: new Float32Array(0), boundingRadius: 0 };
  } else {
    bvh = buildMeshColliderBvh(positions, indices, scaleX, scaleY, scaleZ);
  }
  if (!byScale) modelBvhCache.set(mesh, (byScale = new Map()));
  byScale.set(key, bvh);
  return bvh;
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
      b = edges[i + 1];
    const distance = Math.hypot(
      rest[3 * a] - rest[3 * b],
      rest[3 * a + 1] - rest[3 * b + 1],
      rest[3 * a + 2] - rest[3 * b + 2]
    );
    neighbors[a].push({ particle: b, distance });
    neighbors[b].push({ particle: a, distance });
  }
  const heap: Neighbor[] = [];
  lengths.fill(Infinity);
  for (let i = 0, n = sources.length; i < n; i++) {
    const particle = sources[i];
    anchors[particle] = particle;
    lengths[particle] = 0;
    heap.push({ particle, distance: 0 });
  }
  while (heap.length) {
    const { particle, distance } = heap[0];
    const last = heap.pop()!;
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
    for (let i = 0, n = adjacent.length; i < n; i++) {
      const other = adjacent[i].particle;
      const next = Math.fround(distance + adjacent[i].distance);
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
  function points(positions: number[]): Vector3[] {
    const result: Vector3[] = [];
    for (let i = 0; i < positions.length; i += 3) {
      const p = new Vector3().copyFromArray(positions, i);
      Vector3.transformCoordinate(p, world, p);
      result.push(p);
    }
    return result;
  }
  function segment(p: Vector3, a: Vector3, b: Vector3): number {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      dz = b.z - a.z;
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / (dx * dx + dy * dy + dz * dz))
    );
    return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2 + (p.z - a.z - t * dz) ** 2;
  }
  const vertices = points(sim.localPositions),
    renderPoints = points(render.localPositions);
  const faces: {
    id: number;
    a: Vector3;
    b: Vector3;
    c: Vector3;
    normal: Vector3;
    uAxis: Vector3;
    vAxis: Vector3;
    min: Vector3;
    max: Vector3;
  }[] = [];
  for (let i = 0; i < sim.triangles.length; i += 3) {
    const a = vertices[sim.renderMap[sim.triangles[i]]],
      b = vertices[sim.renderMap[sim.triangles[i + 1]]],
      c = vertices[sim.renderMap[sim.triangles[i + 2]]];
    const ab = b.clone().subtract(a),
      ac = c.clone().subtract(a);
    const normal = new Vector3();
    Vector3.cross(ab, ac, normal);
    const area = normal.length();
    if (!area) continue;
    normal.scale(1 / area);
    const uAxis = new Vector3(),
      vAxis = new Vector3();
    Vector3.cross(ac, normal, uAxis);
    Vector3.cross(normal, ab, vAxis);
    faces.push({
      id: i / 3,
      a,
      b,
      c,
      normal,
      uAxis: uAxis.scale(1 / area),
      vAxis: vAxis.scale(1 / area),
      min: new Vector3(Math.min(a.x, b.x, c.x), Math.min(a.y, b.y, c.y), Math.min(a.z, b.z, c.z)),
      max: new Vector3(Math.max(a.x, b.x, c.x), Math.max(a.y, b.y, c.y), Math.max(a.z, b.z, c.z))
    });
  }
  if (!faces.length) throw new Error("Cloth proxy needs a non-degenerate triangle.");
  const delta = new Vector3();

  function scanFaces(p: Vector3, start: number, end: number, offset: number, best: number): number {
    const { x, y, z } = p;
    for (let k = start; k < end; k++) {
      const f = faces[k];
      const { min, max, a, b, c } = f;
      const dx = Math.max(min.x - x, x - max.x, 0),
        dy = Math.max(min.y - y, y - max.y, 0),
        dz = Math.max(min.z - z, z - max.z, 0);
      if (dx * dx + dy * dy + dz * dz >= best) continue;
      Vector3.subtract(p, a, delta);
      const u = Vector3.dot(delta, f.uAxis),
        v = Vector3.dot(delta, f.vAxis),
        h = Vector3.dot(delta, f.normal);
      const d = u >= 0 && v >= 0 && u + v <= 1 ? h * h : Math.min(segment(p, a, b), segment(p, b, c), segment(p, c, a));
      if (d < best) {
        best = d;
        words[offset] = f.id;
        floats[offset + 1] = u;
        floats[offset + 2] = v;
        floats[offset + 3] = h * winding;
      }
    }
    return best;
  }

  const chunkSize = 16;
  const renderMap = render.renderMap;
  const faceCount = faces.length;
  if (faceCount <= chunkSize) {
    for (let i = 0, n = renderMap.length; i < n; i++) {
      scanFaces(renderPoints[renderMap[i]], 0, faceCount, base + 4 * i, Infinity);
    }
    return;
  }

  const chunkCount = Math.ceil(faceCount / chunkSize);
  // Keep the precision of the transformed vertices so the union never shrinks.
  const bounds = new Float64Array(chunkCount * 6);
  for (let chunk = 0; chunk < chunkCount; chunk++) {
    const start = chunk * chunkSize;
    const { min, max } = faces[start];
    let minX = min.x,
      minY = min.y,
      minZ = min.z,
      maxX = max.x,
      maxY = max.y,
      maxZ = max.z;
    for (let k = start + 1, end = Math.min(start + chunkSize, faceCount); k < end; k++) {
      const { min, max } = faces[k];
      minX = Math.min(minX, min.x);
      minY = Math.min(minY, min.y);
      minZ = Math.min(minZ, min.z);
      maxX = Math.max(maxX, max.x);
      maxY = Math.max(maxY, max.y);
      maxZ = Math.max(maxZ, max.z);
    }
    const j = chunk * 6;
    bounds[j] = minX;
    bounds[j + 1] = minY;
    bounds[j + 2] = minZ;
    bounds[j + 3] = maxX;
    bounds[j + 4] = maxY;
    bounds[j + 5] = maxZ;
  }
  for (let i = 0, n = renderMap.length; i < n; i++) {
    const p = renderPoints[renderMap[i]];
    const { x, y, z } = p;
    const offset = base + 4 * i;
    let best = Infinity;
    for (let chunk = 0; chunk < chunkCount; chunk++) {
      const j = chunk * 6;
      const dx = Math.max(bounds[j] - x, x - bounds[j + 3], 0),
        dy = Math.max(bounds[j + 1] - y, y - bounds[j + 4], 0),
        dz = Math.max(bounds[j + 2] - z, z - bounds[j + 5], 0);
      if (dx * dx + dy * dy + dz * dz >= best) continue;
      const start = chunk * chunkSize;
      best = scanFaces(p, start, Math.min(start + chunkSize, faceCount), offset, best);
    }
  }
}
