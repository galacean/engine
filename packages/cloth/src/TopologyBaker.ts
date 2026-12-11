import { Buffer, MeshTopology, ModelMesh, Vector3, VertexAttribute } from "@galacean/engine";

export interface ClothTopology {
  localPositions: number[];
  renderMap: Uint32Array;
  normalGroups: Uint32Array;
  triangles: number[];
  activeTriangleStart: number;
  activeTriangleEnd: number;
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

const [_v0, _v1, _v2, _v3, _n1, _n2] = Array.from({ length: 6 }, () => new Vector3());
const loadV = (p: number[], i: number, out: Vector3) => out.set(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
const pairKey = (a: number, b: number, n: number): number => Math.min(a, b) * n + Math.max(a, b);

function readBufferBytes(buf: Buffer, cache?: Map<Buffer, Uint8Array>): Uint8Array {
  let bytes = cache?.get(buf);
  if (!bytes) {
    bytes = buf.readable && buf.data ? buf.data : new Uint8Array(buf.byteLength);
    if (!(buf.readable && buf.data)) buf.getData(bytes);
    cache?.set(buf, bytes);
  }
  return bytes;
}

function readMeshAttribute(
  mesh: ModelMesh,
  name: VertexAttribute,
  comps: number,
  cache: Map<Buffer, Uint8Array>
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

function eachSubMeshTri(
  mesh: ModelMesh,
  cb: (sub: number, a: number, b: number, c: number) => void,
  idx?: Uint8Array | Uint16Array | Uint32Array,
  count = 0
): void {
  const restart = idx ? 2 ** (8 * idx.BYTES_PER_ELEMENT) - 1 : -1;
  for (let i = 0, n = mesh.subMeshes.length; i < n; i++) {
    const { start, count: len, topology: top } = mesh.subMeshes[i];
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
        const flip = top === MeshTopology.TriangleStrip && run % 2 === 1;
        cb(i, flip ? second : first, flip ? first : second, v);
        if (top === MeshTopology.Triangles) {
          run = 0;
          continue;
        }
        if (top === MeshTopology.TriangleStrip) first = second;
        second = v;
      }
      run++;
    }
  }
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
  const count = mesh.vertexCount;
  const cache = new Map<Buffer, Uint8Array>();
  const attr = (n: VertexAttribute, c: number) => readMeshAttribute(mesh, n, c, cache);
  const pos = attr(VertexAttribute.Position, 3);
  if (!pos || !count) throw new Error("Cloth requires an uploaded ModelMesh with POSITION vertices.");
  const normals = attr(VertexAttribute.Normal, 3);
  const joints = skinned ? attr(VertexAttribute.BoneIndex, 4) : null;
  const weights = skinned ? attr(VertexAttribute.BoneWeight, 4) : null;
  const localPositions: number[] = [];
  const renderMap = new Uint32Array(count);
  const normalGroups = new Uint32Array(count);
  const particles = new Map<string, number>();
  const groups = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const j = 3 * i;
    let key = weld ? `${pos[j]},${pos[j + 1]},${pos[j + 2]}` : "";
    if (weld && weights && joints) {
      const inf: string[] = [];
      for (let k = i * 4; k < i * 4 + 4; k++) if (weights[k]) inf.push(`${joints[k]}:${weights[k]}`);
      key += "|" + inf.sort().join(",");
    }
    if (weld && backstop && normals) key += `|${normals[j]},${normals[j + 1]},${normals[j + 2]}`;
    let p = weld ? particles.get(key) : undefined;
    if (p === undefined) {
      p = localPositions.length / 3;
      localPositions.push(pos[j], pos[j + 1], pos[j + 2]);
      if (weld) particles.set(key, p);
    }
    renderMap[i] = p;
    const gk = normals && weld ? `${p}:${normals[j]},${normals[j + 1]},${normals[j + 2]}` : "";
    normalGroups[i] = gk ? (groups.get(gk) ?? groups.set(gk, groups.size).get(gk)!) : p;
  }

  const pCount = localPositions.length / 3;
  const triangles: number[] = [];
  let activeIndexStart = 0;
  let activeIndexEnd = 0;
  const stretch: number[] = [];
  const bend: number[] = [];
  const opposites = new Map<number, number>();
  const stretchPairs = new Set<number>();
  const edgeOpposites: number[] = [];
  const activeMask = subMeshIndex >= 0 ? new Uint8Array(pCount) : null;
  const addEdge = (a: number, b: number, opp: number) => {
    const key = pairKey(a, b, pCount);
    const other = opposites.get(key);
    if (other === undefined) {
      opposites.set(key, opp);
      stretch.push(a, b);
      stretchPairs.add(key);
    } else if (other !== opp) edgeOpposites.push(a, b, other, opp);
  };
  eachSubMeshTri(
    mesh,
    (sub, a, b, c) => {
      const pa = renderMap[a];
      const pb = renderMap[b];
      const pc = renderMap[c];
      if (pa === pb || pb === pc || pc === pa) return;
      triangles.push(a, b, c);
      if (subMeshIndex < 0 || sub === subMeshIndex) {
        if (activeIndexEnd === 0) activeIndexStart = triangles.length - 3;
        activeIndexEnd = triangles.length;
        if (activeMask) activeMask[pa] = activeMask[pb] = activeMask[pc] = 1;
        addEdge(pa, pb, pc);
        addEdge(pb, pc, pa);
        addEdge(pc, pa, pb);
      }
    },
    readMeshIndices(mesh, cache),
    count
  );

  const cornerWide = (p: number, a: number, b: number) => {
    loadV(localPositions, p, _v0);
    Vector3.subtract(loadV(localPositions, a, _v1), _v0, _v1);
    Vector3.subtract(loadV(localPositions, b, _v2), _v0, _v2);
    return Vector3.dot(_v1, _v2) > 0.25 * Math.sqrt(_v1.lengthSquared() * _v2.lengthSquared());
  };
  const shearKeys = new Set<number>();
  for (let i = 0; i < edgeOpposites.length; i += 4) {
    const a = edgeOpposites[i];
    const b = edgeOpposites[i + 1];
    const c = edgeOpposites[i + 2];
    const d = edgeOpposites[i + 3];
    const pair = pairKey(c, d, pCount);
    if (stretchPairs.has(pair)) continue;
    loadV(localPositions, a, _v0);
    Vector3.subtract(loadV(localPositions, b, _v1), _v0, _v1);
    Vector3.subtract(loadV(localPositions, c, _v2), _v0, _v2);
    Vector3.subtract(loadV(localPositions, d, _v3), _v0, _v3);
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
    stretchPairs.add(pair);
    shearKeys.add(pairKey(a, b, pCount));
    shearKeys.add(pair);
    stretch.push(c, d);
  }
  let shearStart = stretch.length / 2;
  if (shearKeys.size > 0) {
    const primary: number[] = [];
    const shear: number[] = [];
    for (let i = 0; i < stretch.length; i += 2)
      (shearKeys.has(pairKey(stretch[i], stretch[i + 1], pCount)) ? shear : primary).push(stretch[i], stretch[i + 1]);
    shearStart = primary.length / 2;
    stretch.length = 0;
    for (const v of primary) stretch.push(v);
    for (const v of shear) stretch.push(v);
  }
  let inactiveParticles: Uint32Array | null = null;
  if (activeMask) {
    const inactive: number[] = [];
    for (let i = 0; i < pCount; i++) if (!activeMask[i]) inactive.push(i);
    if (inactive.length) inactiveParticles = new Uint32Array(inactive);
  }
  const adj: number[][] = Array.from({ length: pCount }, () => []);
  for (let i = 0; i < stretch.length; i += 2) {
    adj[stretch[i]].push(stretch[i + 1]);
    adj[stretch[i + 1]].push(stretch[i]);
  }
  const bendPairs = new Set<number>();
  const bendDegree = new Int32Array(pCount);
  for (let v = 0; v < pCount; v++) {
    const nbrs = adj[v];
    loadV(localPositions, v, _v0);
    for (let i = 0, n = nbrs.length; i < n; i++) {
      const a = nbrs[i];
      Vector3.subtract(_v0, loadV(localPositions, a, _v1), _v1);
      const uSq = _v1.lengthSquared();
      for (let j = i + 1; j < n; j++) {
        const b = nbrs[j];
        Vector3.subtract(loadV(localPositions, b, _v2), _v0, _v2);
        if (Vector3.dot(_v1, _v2) <= 0) continue;
        Vector3.cross(_v1, _v2, _n1);
        if (_n1.lengthSquared() >= 0.0256 * uSq * _v2.lengthSquared()) continue;
        const pair = pairKey(a, b, pCount);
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
    const pair = pairKey(c, d, pCount);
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
    activeTriangleStart: activeIndexStart / 3,
    activeTriangleEnd: activeIndexEnd / 3,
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
