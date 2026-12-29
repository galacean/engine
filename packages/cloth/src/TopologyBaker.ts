import { Buffer, MeshTopology, ModelMesh, Vector3, VertexAttribute } from "@galacean/engine";

export interface ClothSurface {
  versions: { geometry: number; normals: number | null; tangents: number | null };
  drawRanges: number[];
  localPositions: number[];
  renderMap: Uint32Array;
  normalGroups: Uint32Array;
  hasHardSeams: boolean;
  triangles: number[];
  activeTriangleStart: number;
  activeTriangleEnd: number;
  uv: Float32Array | null;
  tangents: Float32Array | null;
  joints: Float32Array | null;
  weights: Float32Array | null;
  normals: Float32Array | null;
}

export interface ClothTopology extends ClothSurface {
  backstop: boolean;
  stretch: number[];
  shearStart: number;
  bend: number[];
  activeMask: Uint8Array | null;
}

const [_v1, _v2, _v3, _n1, _n2] = Array.from({ length: 5 }, () => new Vector3());
function edge(p: number[], from: number, to: number, out: Vector3): void {
  const a = 3 * from,
    b = 3 * to;
  out.set(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
}
const pairKey = (a: number, b: number, n: number): number => Math.min(a, b) * n + Math.max(a, b);

function readBufferBytes(buf: Buffer, cache: Map<Buffer, Uint8Array>): Uint8Array {
  if (buf.readable) return buf.data!;
  let bytes = cache.get(buf);
  if (!bytes) {
    bytes = new Uint8Array(buf.byteLength);
    buf.getData(bytes);
    cache.set(buf, bytes);
  }
  return bytes;
}

export function readMeshAttribute(
  mesh: ModelMesh,
  name: VertexAttribute,
  comps: number,
  cache = new Map<Buffer, Uint8Array>()
): Float32Array | null {
  const el = mesh.getVertexElement(name);
  const count = mesh.vertexCount;
  if (!el || !count) return null;
  const binding = mesh.vertexBufferBindings[el.bindingIndex]!;
  const bytes = readBufferBytes(binding.buffer, cache);
  const { type, normalized, normalizedScaleFactor, size } = el._formatMetaInfo;
  const data = mesh._getVertexTypedArray(bytes.buffer, type)!;
  const width = data.BYTES_PER_ELEMENT;
  const off = (el.offset + bytes.byteOffset) / width;
  const stride = binding.stride / width;
  const out = new Float32Array(count * comps);
  for (let i = 0; i < count; i++) {
    for (let k = 0, n = Math.min(comps, size); k < n; k++) {
      const v = data[off + i * stride + k];
      out[i * comps + k] = normalized ? Math.max(-1, v * normalizedScaleFactor) : v;
    }
  }
  return out;
}

function readMeshIndices(
  mesh: ModelMesh,
  cache: Map<Buffer, Uint8Array>
): Uint8Array | Uint16Array | Uint32Array | undefined {
  const b = mesh._primitive.indexBufferBinding;
  if (!b) return undefined;
  const bytes = readBufferBytes(b.buffer, cache);
  const T = [Uint8Array, Uint16Array, Uint32Array][b.format];
  return new T(bytes.buffer, bytes.byteOffset, bytes.byteLength / T.BYTES_PER_ELEMENT);
}

function normalsSplitWelds(map: Uint32Array, normals: Float32Array): boolean {
  const first = new Int32Array(map.length).fill(-1);
  for (let i = 0, j = 0; i < map.length; i++, j += 3) {
    const p = map[i];
    const k = first[p];
    if (k === -1) first[p] = j;
    else if (normals[k] !== normals[j] || normals[k + 1] !== normals[j + 1] || normals[k + 2] !== normals[j + 2])
      return true;
  }
  return false;
}

/** Read the uploaded layout, including meshes whose CPU vertex arrays were released. */
function bakeSurface(
  mesh: ModelMesh,
  weld: boolean,
  skinned = false,
  backstop = false,
  subMeshIndex = -1,
  cache = new Map<Buffer, Uint8Array>(),
  render = true
): ClothSurface {
  if (subMeshIndex >= mesh.subMeshes.length || subMeshIndex < -1)
    throw new RangeError(`Cloth subMeshIndex ${subMeshIndex} is out of bounds.`);
  const count = mesh.vertexCount;
  const attr = (n: VertexAttribute, c: number) => readMeshAttribute(mesh, n, c, cache);
  const pos = attr(VertexAttribute.Position, 3);
  if (!pos) throw new Error("Cloth requires an uploaded ModelMesh with POSITION vertices.");
  const joints = skinned ? attr(VertexAttribute.BoneIndex, 4) : null;
  const weights = skinned ? attr(VertexAttribute.BoneWeight, 4) : null;
  const localPositions: number[] = [];
  let renderMap = new Uint32Array(count);
  const particles = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const j = 3 * i;
    let key = weld ? `${pos[j]},${pos[j + 1]},${pos[j + 2]}` : "";
    if (weld && weights && joints) {
      const inf: string[] = [];
      for (let k = i * 4; k < i * 4 + 4; k++) if (weights[k]) inf.push(`${joints[k]}:${weights[k]}`);
      key += "|" + inf.sort().join(",");
    }
    let p = weld ? particles.get(key) : undefined;
    if (p === undefined) {
      p = localPositions.length / 3;
      localPositions.push(pos[j], pos[j + 1], pos[j + 2]);
      if (weld) particles.set(key, p);
    }
    renderMap[i] = p;
  }

  // Hard seams split render normals and, with backstops enabled, simulation particles.
  let normalGroups = renderMap;
  const hasWelds = weld && particles.size < count;
  const normals = backstop || (render && hasWelds) ? attr(VertexAttribute.Normal, 3) : null;
  const hasHardSeams = hasWelds && !!normals && normalsSplitWelds(renderMap, normals);
  if (hasHardSeams) {
    const groups = new Map<string, number>();
    normalGroups = new Uint32Array(count);
    if (backstop) localPositions.length = 0;
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const key = `${renderMap[i]}:${normals[j]},${normals[j + 1]},${normals[j + 2]}`;
      let group = groups.get(key);
      if (group === undefined) {
        group = groups.size;
        groups.set(key, group);
        if (backstop) localPositions.push(pos[j], pos[j + 1], pos[j + 2]);
      }
      normalGroups[i] = group;
    }
    if (backstop) renderMap = normalGroups;
  }

  const idx = readMeshIndices(mesh, cache);
  const tangents = render ? attr(VertexAttribute.Tangent, 4) : null;
  const uv = tangents ? attr(VertexAttribute.UV, 2) : null;
  const triangles: number[] = [];
  const drawRanges: number[] = [];
  let activeTriangleStart = 0,
    activeTriangleEnd = 0;
  const restart = idx ? 2 ** (8 * idx.BYTES_PER_ELEMENT) - 1 : -1;
  for (let i = 0, n = mesh.subMeshes.length; i < n; i++) {
    const { start, count: len, topology: top } = mesh.subMeshes[i];
    drawRanges.push(start, len, top);
    const begin = triangles.length;
    if (top !== MeshTopology.Triangles && top !== MeshTopology.TriangleStrip && top !== MeshTopology.TriangleFan) {
      throw new Error("Cloth requires triangle, triangle strip or triangle fan submeshes.");
    }
    for (let k = start, end = start + len, first = 0, second = 0, run = 0; k < end; k++) {
      const v = idx ? idx[k] : k;
      if (v === restart) {
        run = 0;
        continue;
      }
      if (!(v < count)) throw new Error("Cloth triangle index exceeds the mesh vertex count.");
      if (run === 0) first = v;
      else if (run === 1) second = v;
      else {
        const a = renderMap[first],
          b = renderMap[second],
          c = renderMap[v];
        if (a !== b && b !== c && a !== c) {
          if (top === MeshTopology.TriangleStrip && run % 2 === 1) triangles.push(second, first, v);
          else triangles.push(first, second, v);
        }
        if (top === MeshTopology.Triangles) {
          run = 0;
          continue;
        }
        if (top === MeshTopology.TriangleStrip) first = second;
        second = v;
      }
      run++;
    }
    if (i === subMeshIndex && triangles.length !== begin) {
      activeTriangleStart = begin / 3;
      activeTriangleEnd = triangles.length / 3;
    }
  }
  return {
    versions: {
      geometry: mesh._geometryVersion,
      normals: normals ? mesh._normalVersion : null,
      tangents: tangents ? mesh._tangentVersion : null
    },
    drawRanges,
    localPositions,
    renderMap,
    normalGroups,
    hasHardSeams,
    triangles,
    activeTriangleStart,
    activeTriangleEnd: subMeshIndex < 0 ? triangles.length / 3 : activeTriangleEnd,
    uv,
    tangents,
    joints,
    weights,
    normals: backstop ? normals : null
  };
}

/** Submeshes can be edited in place, independently of vertex and index uploads. */
export function surfaceMatches(mesh: ModelMesh, surface: ClothSurface): boolean {
  const { versions, drawRanges } = surface;
  if (mesh.destroyed || versions.geometry !== mesh._geometryVersion) return false;
  if (versions.normals !== null && versions.normals !== mesh._normalVersion) return false;
  if (versions.tangents !== null && versions.tangents !== mesh._tangentVersion) return false;
  const { subMeshes } = mesh;
  if (drawRanges.length !== subMeshes.length * 3) return false;
  for (let i = 0, j = 0; i < subMeshes.length; i++, j += 3) {
    const { start, count, topology } = subMeshes[i];
    if (start !== drawRanges[j] || count !== drawRanges[j + 1] || topology !== drawRanges[j + 2]) return false;
  }
  return true;
}

// Share immutable mesh snapshots across bindings. Pins and simulation state remain per instance.
interface MeshBake {
  key: string;
  topology: ClothTopology;
  render: ClothSurface;
  users: number;
}

const meshBakes = new WeakMap<ModelMesh, MeshBake[]>();

export function acquireMeshBake(
  mesh: ModelMesh,
  sim: ModelMesh,
  weld: boolean,
  skinned: boolean,
  backstop: boolean,
  subMeshIndex: number,
  cache?: Map<Buffer, Uint8Array>
): MeshBake {
  const key = `${sim.instanceId}:${weld}:${skinned}:${subMeshIndex}`;
  const bakes = meshBakes.get(mesh);
  let matched: MeshBake | undefined;
  if (bakes) {
    for (let i = 0; i < bakes.length; i++) {
      const b = bakes[i];
      if (b.key !== key || !surfaceMatches(sim, b.topology) || (sim !== mesh && !surfaceMatches(mesh, b.render)))
        continue;
      if (b.topology.backstop === backstop) {
        b.users++;
        return b;
      }
      matched = b;
    }
  }
  let topology: ClothTopology | undefined;
  if (matched && !matched.topology.hasHardSeams) {
    const prior = matched.topology;
    const hasWelds = prior.localPositions.length < 3 * sim.vertexCount;
    const normals = backstop ? readMeshAttribute(sim, VertexAttribute.Normal, 3, (cache ??= new Map())) : null;
    // A proxy without backstops did not sample its normals. Check its welds on demand.
    if (!normals || !hasWelds || sim === mesh || !normalsSplitWelds(prior.renderMap, normals)) {
      const normalVersion = normals || (sim === mesh && hasWelds) ? sim._normalVersion : null;
      topology = { ...prior, backstop, normals, versions: { ...prior.versions, normals: normalVersion } };
    }
  }
  topology ??= bakeTopology(sim, weld, skinned, backstop, subMeshIndex, cache, sim === mesh);
  const render = sim === mesh ? topology : (matched?.render ?? bakeSurface(mesh, weld));
  const bake = { key, topology, render, users: 1 };
  if (bakes) bakes.push(bake);
  else meshBakes.set(mesh, [bake]);
  return bake;
}

export function releaseMeshBake(mesh: ModelMesh, topology: ClothTopology): void {
  const bakes = meshBakes.get(mesh)!;
  const i = bakes.findIndex((b) => b.topology === topology);
  if (--bakes[i].users === 0) bakes.splice(i, 1);
}

export function bakeTopology(
  mesh: ModelMesh,
  weld: boolean,
  skinned = false,
  backstop = false,
  subMeshIndex = -1,
  cache?: Map<Buffer, Uint8Array>,
  render = true
): ClothTopology {
  const surface = bakeSurface(mesh, weld, skinned, backstop, subMeshIndex, cache, render);
  const { localPositions, renderMap, triangles, activeTriangleStart, activeTriangleEnd } = surface;
  const pCount = localPositions.length / 3;
  const stretch: number[] = [];
  const bend: number[] = [];
  // Each mesh edge stores its first opposite vertex until classified as shear.
  // Reuse the pair index for bend constraints once only membership matters.
  const edges = new Map<number, number | null>();
  const edgeOpposites: number[] = [];
  const activeMask = subMeshIndex >= 0 ? new Uint8Array(pCount) : null;
  const addEdge = (a: number, b: number, opp: number) => {
    const key = pairKey(a, b, pCount);
    const other = edges.get(key);
    if (other == null) {
      edges.set(key, opp);
      stretch.push(a, b);
    } else if (other !== opp) edgeOpposites.push(a, b, other, opp);
  };
  for (let i = activeTriangleStart * 3; i < activeTriangleEnd * 3; i += 3) {
    const a = renderMap[triangles[i]],
      b = renderMap[triangles[i + 1]],
      c = renderMap[triangles[i + 2]];
    if (activeMask) activeMask[a] = activeMask[b] = activeMask[c] = 1;
    addEdge(a, b, c);
    addEdge(b, c, a);
    addEdge(c, a, b);
  }

  const cornerWide = (p: number, a: number, b: number) => {
    edge(localPositions, p, a, _v1);
    edge(localPositions, p, b, _v2);
    return Vector3.dot(_v1, _v2) > 0.25 * Math.sqrt(_v1.lengthSquared() * _v2.lengthSquared());
  };
  const shear: number[] = [];

  for (let i = 0; i < edgeOpposites.length; i += 4) {
    const a = edgeOpposites[i];
    const b = edgeOpposites[i + 1];
    const c = edgeOpposites[i + 2];
    const d = edgeOpposites[i + 3];
    const pair = pairKey(c, d, pCount);
    if (edges.has(pair)) continue;
    edge(localPositions, a, b, _v1);
    edge(localPositions, a, c, _v2);
    edge(localPositions, a, d, _v3);
    Vector3.cross(_v1, _v2, _n1);
    Vector3.cross(_v3, _v1, _n2);
    const nDot = Vector3.dot(_n1, _n2);
    const n1Sq = _n1.lengthSquared();
    const n2Sq = _n2.lengthSquared();
    if (
      !(nDot > 0 && n1Sq > 0 && n2Sq > 0 && nDot * nDot > 0.81 * n1Sq * n2Sq) ||
      cornerWide(c, a, b) ||
      cornerWide(d, a, b)
    )
      continue;
    edges.set(pairKey(a, b, pCount), null);
    edges.set(pair, null);
    stretch.push(c, d);
  }
  let end = 0;
  for (let i = 0; i < stretch.length; i += 2) {
    const a = stretch[i],
      b = stretch[i + 1];
    if (edges.get(pairKey(a, b, pCount)) === null) shear.push(a, b);
    else {
      stretch[end++] = a;
      stretch[end++] = b;
    }
  }
  const shearStart = end / 2;
  for (let i = 0; i < shear.length; i++) stretch[end++] = shear[i];
  const adj: number[][] = Array.from({ length: pCount }, () => []);
  for (let i = 0; i < stretch.length; i += 2) {
    adj[stretch[i]].push(stretch[i + 1]);
    adj[stretch[i + 1]].push(stretch[i]);
  }
  const hasBend = new Uint8Array(pCount);
  for (let v = 0; v < pCount; v++) {
    const nbrs = adj[v];
    // Test near-collinearity at v without writing temporary vectors for each neighbor pair.
    const x = localPositions[3 * v],
      y = localPositions[3 * v + 1],
      z = localPositions[3 * v + 2];
    for (let i = 0, n = nbrs.length; i < n; i++) {
      const a = nbrs[i];
      const ax = x - localPositions[3 * a],
        ay = y - localPositions[3 * a + 1],
        az = z - localPositions[3 * a + 2];
      const uSq = ax * ax + ay * ay + az * az;
      for (let j = i + 1; j < n; j++) {
        const b = nbrs[j];
        const bx = localPositions[3 * b] - x,
          by = localPositions[3 * b + 1] - y,
          bz = localPositions[3 * b + 2] - z;
        if (ax * bx + ay * by + az * bz <= 0) continue;
        const cx = ay * bz - az * by,
          cy = az * bx - ax * bz,
          cz = ax * by - ay * bx;
        if (cx * cx + cy * cy + cz * cz >= 0.0256 * uSq * (bx * bx + by * by + bz * bz)) continue;
        const pair = pairKey(a, b, pCount);
        if (edges.has(pair)) continue;
        edges.set(pair, null);
        bend.push(a, b);
        hasBend[a] = hasBend[b] = hasBend[v] = 1;
      }
    }
  }
  for (let i = 0; i < edgeOpposites.length; i += 4) {
    const c = edgeOpposites[i + 2];
    const d = edgeOpposites[i + 3];
    const pair = pairKey(c, d, pCount);
    if ((!hasBend[c] || !hasBend[d]) && !edges.has(pair)) {
      edges.set(pair, null);
      bend.push(c, d);
    }
  }
  return {
    ...surface,
    backstop,
    stretch,
    shearStart,
    bend,
    activeMask: activeMask?.indexOf(0) === -1 ? null : activeMask
  };
}
