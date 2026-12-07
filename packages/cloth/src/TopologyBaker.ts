import { Buffer, MeshTopology, ModelMesh, VertexAttribute } from "@galacean/engine";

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

export function readBufferBytes(buffer: Buffer, cache?: Map<Buffer, Uint8Array>): Uint8Array {
  let bytes = cache?.get(buffer);
  if (!bytes) {
    bytes = buffer.readable && buffer.data ? buffer.data : new Uint8Array(buffer.byteLength);
    if (!(buffer.readable && buffer.data)) buffer.getData(bytes);
    cache?.set(buffer, bytes);
  }
  return bytes;
}

export function readMeshAttribute(
  mesh: ModelMesh,
  name: VertexAttribute,
  components: number,
  cache?: Map<Buffer, Uint8Array>
): Float32Array | null {
  const el = mesh.getVertexElement(name),
    count = mesh.vertexCount;
  if (!el || !count) return null;
  const binding = mesh.vertexBufferBindings[el.bindingIndex]!,
    bytes = readBufferBytes(binding.buffer, cache);
  const { type, normalized, normalizedScaleFactor, size } = el._formatMetaInfo;
  const data = mesh._getVertexTypedArray(bytes.buffer, type)!,
    width = data.BYTES_PER_ELEMENT;
  const offset = (el.offset + bytes.byteOffset) / width,
    stride = binding.stride / width;
  const result = new Float32Array(count * components);
  for (let i = 0; i < count; i++) {
    for (let k = 0, n = Math.min(components, size); k < n; k++) {
      const value = data[offset + i * stride + k];
      result[i * components + k] = normalized ? Math.max(-1, value * normalizedScaleFactor) : value;
    }
  }
  return result;
}

export function readMeshIndices(
  mesh: ModelMesh,
  cache?: Map<Buffer, Uint8Array>
): Uint8Array | Uint16Array | Uint32Array | undefined {
  const indexBinding = mesh._primitive.indexBufferBinding;
  if (!indexBinding) return undefined;
  const bytes = readBufferBytes(indexBinding.buffer, cache),
    Type = [Uint8Array, Uint16Array, Uint32Array][indexBinding.format];
  return new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
}

function pairKey(a: number, b: number, count: number): number {
  return Math.min(a, b) * count + Math.max(a, b);
}

/** Read the uploaded layout, including meshes whose CPU vertex arrays were released. */
export function bakeTopology(
  mesh: ModelMesh,
  weld: boolean,
  skinned = false,
  backstop = false,
  subMeshIndex = -1
): ClothTopology {
  if (subMeshIndex >= mesh.subMeshes.length || subMeshIndex < -1)
    throw new RangeError(`Cloth subMeshIndex ${subMeshIndex} is out of bounds.`);
  const count = mesh.vertexCount,
    cache = new Map<Buffer, Uint8Array>(),
    attr = (name: VertexAttribute, n: number) => readMeshAttribute(mesh, name, n, cache);
  const positions = attr(VertexAttribute.Position, 3);
  if (!positions || !count) throw new Error("Cloth requires an uploaded ModelMesh with POSITION vertices.");
  const normals = attr(VertexAttribute.Normal, 3),
    joints = skinned ? attr(VertexAttribute.BoneIndex, 4) : null,
    weights = skinned ? attr(VertexAttribute.BoneWeight, 4) : null;

  const localPositions: number[] = [],
    renderMap = new Uint32Array(count),
    normalGroups = new Uint32Array(count),
    particles = new Map<string, number>(),
    groups = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const j = 3 * i,
      x = positions[j],
      y = positions[j + 1],
      z = positions[j + 2];
    let key = weld ? `${x},${y},${z}` : "";
    if (weld && weights && joints) {
      const inf: string[] = [];
      for (let k = i * 4; k < i * 4 + 4; k++) if (weights[k]) inf.push(`${joints[k]}:${weights[k]}`);
      key += "|" + inf.sort().join(",");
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
      const gKey = `${particle}:${normals[j]},${normals[j + 1]},${normals[j + 2]}`;
      let group = groups.get(gKey);
      if (group === undefined) groups.set(gKey, (group = groups.size));
      normalGroups[i] = group;
    } else normalGroups[i] = particle;
  }

  const indices = readMeshIndices(mesh, cache),
    triangles: number[] = [],
    stretch: number[] = [],
    bend: number[] = [],
    opposites = new Map<number, number>(),
    stretchPairs = new Set<number>(),
    edgeOpposites: number[] = [],
    particlesCount = localPositions.length / 3,
    activeMask = subMeshIndex >= 0 ? new Uint8Array(particlesCount) : null;
  const edge = (a: number, b: number, opp: number) => {
    const key = pairKey(a, b, particlesCount),
      other = opposites.get(key);
    if (other === undefined) {
      opposites.set(key, opp);
      stretch.push(a, b);
      stretchPairs.add(key);
    } else if (other !== opp) edgeOpposites.push(a, b, other, opp);
  };
  const restart = indices ? 2 ** (8 * indices.BYTES_PER_ELEMENT) - 1 : -1;
  for (let i = 0, n = mesh.subMeshes.length; i < n; i++) {
    const { start, count: length, topology } = mesh.subMeshes[i];
    if (
      topology !== MeshTopology.Triangles &&
      topology !== MeshTopology.TriangleStrip &&
      topology !== MeshTopology.TriangleFan
    ) {
      throw new Error("Cloth requires triangle, triangle strip or triangle fan submeshes.");
    }
    const simActive = subMeshIndex < 0 || i === subMeshIndex;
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
        const flip = topology === MeshTopology.TriangleStrip && run % 2 === 1,
          a = flip ? second : first,
          b = flip ? first : second,
          pa = renderMap[a],
          pb = renderMap[b],
          pc = renderMap[vertex];
        if (pa !== pb && pb !== pc && pc !== pa) {
          triangles.push(a, b, vertex);
          if (simActive) {
            if (activeMask) activeMask[pa] = activeMask[pb] = activeMask[pc] = 1;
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

  const cornerWide = (p: number, a: number, b: number) => {
    const ax = localPositions[3 * a] - localPositions[3 * p],
      ay = localPositions[3 * a + 1] - localPositions[3 * p + 1],
      az = localPositions[3 * a + 2] - localPositions[3 * p + 2];
    const bx = localPositions[3 * b] - localPositions[3 * p],
      by = localPositions[3 * b + 1] - localPositions[3 * p + 1],
      bz = localPositions[3 * b + 2] - localPositions[3 * p + 2];
    return (
      ax * bx + ay * by + az * bz > 0.25 * Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz))
    );
  };

  const shearKeys = new Set<number>();
  for (let i = 0; i < edgeOpposites.length; i += 4) {
    const a = edgeOpposites[i],
      b = edgeOpposites[i + 1],
      c = edgeOpposites[i + 2],
      d = edgeOpposites[i + 3],
      pair = pairKey(c, d, particlesCount);
    if (stretchPairs.has(pair)) continue;
    const ax = localPositions[3 * a],
      ay = localPositions[3 * a + 1],
      az = localPositions[3 * a + 2];
    const abx = localPositions[3 * b] - ax,
      aby = localPositions[3 * b + 1] - ay,
      abz = localPositions[3 * b + 2] - az;
    const acx = localPositions[3 * c] - ax,
      acy = localPositions[3 * c + 1] - ay,
      acz = localPositions[3 * c + 2] - az;
    const adx = localPositions[3 * d] - ax,
      ady = localPositions[3 * d + 1] - ay,
      adz = localPositions[3 * d + 2] - az;
    const n1x = aby * acz - abz * acy,
      n1y = abz * acx - abx * acz,
      n1z = abx * acy - aby * acx;
    const n2x = ady * abz - adz * aby,
      n2y = adz * abx - adx * abz,
      n2z = adx * aby - ady * abx;
    const nDot = n1x * n2x + n1y * n2y + n1z * n2z,
      n1Sq = n1x * n1x + n1y * n1y + n1z * n1z,
      n2Sq = n2x * n2x + n2y * n2y + n2z * n2z;
    if (
      !(nDot > 0 && n1Sq > 0 && n2Sq > 0 && nDot * nDot > 0.81 * n1Sq * n2Sq) ||
      cornerWide(c, a, b) ||
      cornerWide(d, a, b)
    ) {
      continue;
    }
    stretchPairs.add(pair);
    shearKeys.add(pairKey(a, b, particlesCount));
    shearKeys.add(pair);
    stretch.push(c, d);
  }
  let shearStart = stretch.length / 2;
  if (shearKeys.size > 0) {
    const primary: number[] = [],
      shear: number[] = [];
    for (let i = 0; i < stretch.length; i += 2) {
      const u = stretch[i],
        v = stretch[i + 1];
      (shearKeys.has(pairKey(u, v, particlesCount)) ? shear : primary).push(u, v);
    }
    shearStart = primary.length / 2;
    stretch.length = 0;
    for (let i = 0; i < primary.length; i++) stretch.push(primary[i]);
    for (let i = 0; i < shear.length; i++) stretch.push(shear[i]);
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
    adj[stretch[i]].push(stretch[i + 1]);
    adj[stretch[i + 1]].push(stretch[i]);
  }
  const bendPairs = new Set<number>(),
    bendDegree = new Int32Array(particlesCount);
  for (let v = 0; v < particlesCount; v++) {
    const nbrs = adj[v],
      vx = localPositions[3 * v],
      vy = localPositions[3 * v + 1],
      vz = localPositions[3 * v + 2];
    for (let i = 0, n = nbrs.length; i < n; i++) {
      const a = nbrs[i],
        ux = vx - localPositions[3 * a],
        uy = vy - localPositions[3 * a + 1],
        uz = vz - localPositions[3 * a + 2],
        uSq = ux * ux + uy * uy + uz * uz;
      for (let j = i + 1; j < n; j++) {
        const b = nbrs[j],
          wx = localPositions[3 * b] - vx,
          wy = localPositions[3 * b + 1] - vy,
          wz = localPositions[3 * b + 2] - vz;
        if (ux * wx + uy * wy + uz * wz <= 0) continue;
        const cx = uy * wz - uz * wy,
          cy = uz * wx - ux * wz,
          cz = ux * wy - uy * wx;
        if (cx * cx + cy * cy + cz * cz >= 0.0256 * uSq * (wx * wx + wy * wy + wz * wz)) continue;
        const pair = pairKey(a, b, particlesCount);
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
    const c = edgeOpposites[i + 2],
      d = edgeOpposites[i + 3],
      pair = pairKey(c, d, particlesCount);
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
    uv: attr(VertexAttribute.UV, 2),
    tangents: attr(VertexAttribute.Tangent, 4),
    joints,
    weights,
    normals: backstop ? normals : null,
    red: attr(VertexAttribute.Color, 1)
  };
}
