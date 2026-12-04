import { Buffer, MeshTopology, ModelMesh, VertexAttribute, Vector3, Matrix } from "@galacean/engine";

export interface ClothTopology {
  localPositions: number[];
  renderMap: Uint32Array;
  normalGroups: Uint32Array;
  triangles: number[];
  stretch: number[];
  bend: number[];
  uv: Float32Array | null;
  tangents: Float32Array | null;
  red: Float32Array | null;
  joints: Float32Array | null;
  weights: Float32Array | null;
  normals: Float32Array | null;
}

/** Read the uploaded layout, including meshes whose CPU vertex arrays were released. */
export function bakeTopology(mesh: ModelMesh, weld: boolean, skinned = false, backstop = false): ClothTopology {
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
  const bendPairs = new Set<number>();
  const particlesCount = localPositions.length / 3;
  function edge(a: number, b: number, opposite: number): void {
    const key = Math.min(a, b) * particlesCount + Math.max(a, b);
    const other = opposites.get(key);
    if (other === undefined) {
      opposites.set(key, opposite);
      stretch.push(a, b);
    } else if (other !== opposite) {
      const pair = Math.min(opposite, other) * particlesCount + Math.max(opposite, other);
      if (!bendPairs.has(pair)) {
        bendPairs.add(pair);
        bend.push(other, opposite);
      }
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
          edge(pa, pb, pc);
          edge(pb, pc, pa);
          edge(pc, pa, pb);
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
  return {
    localPositions,
    renderMap,
    normalGroups,
    triangles,
    stretch,
    bend,
    uv: attribute(VertexAttribute.UV, 2),
    tangents: attribute(VertexAttribute.Tangent, 4),
    joints,
    weights,
    normals: backstop ? normals : null,
    red: attribute(VertexAttribute.Color, 1)
  };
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
  for (let i = 0; i < render.renderMap.length; i++) {
    const p = renderPoints[render.renderMap[i]];
    let best = Infinity;
    for (let k = 0, m = faces.length; k < m; k++) {
      const f = faces[k];
      const { min, max, a, b, c } = f;
      const dx = Math.max(min.x - p.x, p.x - max.x, 0),
        dy = Math.max(min.y - p.y, p.y - max.y, 0),
        dz = Math.max(min.z - p.z, p.z - max.z, 0);
      if (dx * dx + dy * dy + dz * dz >= best) continue;
      Vector3.subtract(p, a, delta);
      const u = Vector3.dot(delta, f.uAxis),
        v = Vector3.dot(delta, f.vAxis),
        h = Vector3.dot(delta, f.normal);
      const d = u >= 0 && v >= 0 && u + v <= 1 ? h * h : Math.min(segment(p, a, b), segment(p, b, c), segment(p, c, a));
      if (d < best) {
        best = d;
        const offset = base + 4 * i;
        words[offset] = f.id;
        floats[offset + 1] = u;
        floats[offset + 2] = v;
        floats[offset + 3] = h * winding;
      }
    }
  }
}
