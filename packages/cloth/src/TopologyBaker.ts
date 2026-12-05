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

export interface UniformGridInfo {
  width: number;
  height: number;
  dx: number;
  dy: number;
  linearUv: boolean;
  uvOriginX: number;
  uvOriginY: number;
  uvStepU: number;
  uvStepV: number;
}

export interface ProxyGpuAttributes {
  ids: Float32Array;
  bind: Float32Array;
  tangents: Float32Array | null;
  padding: number;
}

/** Detect an indexed quad-grid topology with uniform world-space spacing. */
export function detectUniformGrid(
  topology: ClothTopology,
  restWorld: Float32Array,
  minWidth = 5
): UniformGridInfo | null {
  const { renderMap, normalGroups, triangles } = topology;
  const count = restWorld.length / 3;
  if (renderMap.length !== count || triangles.length < 6) return null;
  for (let i = 0; i < count; i++) {
    if (renderMap[i] !== i || normalGroups[i] !== i) return null;
  }

  const width = triangles[1];
  if (width < minWidth || width >= count || count % width !== 0) return null;
  const height = count / width;
  if (height < 2 || triangles.length !== 6 * (width - 1) * (height - 1)) return null;

  let triOffset = 0;
  for (let row = 0; row < height - 1; row++) {
    let a = row * width;
    let b = a + width;
    for (let col = 0; col < width - 1; col++, a++, b++, triOffset += 6) {
      const mismatch =
        (triangles[triOffset] ^ a) |
        (triangles[triOffset + 1] ^ b) |
        (triangles[triOffset + 2] ^ (a + 1)) |
        (triangles[triOffset + 3] ^ (a + 1)) |
        (triangles[triOffset + 4] ^ b) |
        (triangles[triOffset + 5] ^ (b + 1));
      if (mismatch !== 0) return null;
    }
  }

  const dx = Math.hypot(restWorld[3] - restWorld[0], restWorld[4] - restWorld[1], restWorld[5] - restWorld[2]);
  const dy = Math.hypot(
    restWorld[3 * width] - restWorld[0],
    restWorld[3 * width + 1] - restWorld[1],
    restWorld[3 * width + 2] - restWorld[2]
  );
  if (!(dx > 1e-6 && dy > 1e-6)) return null;
  const diag = Math.hypot(dx, dy);
  const tol = 1e-3 * Math.max(dx, dy);

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = (row * width + col) * 3;
      const px = restWorld[i],
        py = restWorld[i + 1],
        pz = restWorld[i + 2];
      if (col + 1 < width) {
        const r = i + 3;
        if (Math.abs(Math.hypot(restWorld[r] - px, restWorld[r + 1] - py, restWorld[r + 2] - pz) - dx) > tol) {
          return null;
        }
      }
      if (row + 1 < height) {
        const d = i + width * 3;
        if (Math.abs(Math.hypot(restWorld[d] - px, restWorld[d + 1] - py, restWorld[d + 2] - pz) - dy) > tol) {
          return null;
        }
      }
      if (col + 1 < width && row + 1 < height) {
        const br = i + (width + 1) * 3;
        const bl = i + width * 3;
        const tr = i + 3;
        if (
          Math.abs(Math.hypot(restWorld[br] - px, restWorld[br + 1] - py, restWorld[br + 2] - pz) - diag) > tol ||
          Math.abs(
            Math.hypot(
              restWorld[bl] - restWorld[tr],
              restWorld[bl + 1] - restWorld[tr + 1],
              restWorld[bl + 2] - restWorld[tr + 2]
            ) - diag
          ) > tol
        ) {
          return null;
        }
      }
    }
  }

  let linearUv = false;
  let uvOriginX = 0,
    uvOriginY = 0,
    uvStepU = 0,
    uvStepV = 0;
  const uv = topology.uv;
  if (uv && uv.length >= count * 2) {
    uvOriginX = uv[0];
    uvOriginY = uv[1];
    uvStepU = uv[2] - uvOriginX;
    uvStepV = uv[width * 2 + 1] - uvOriginY;
    linearUv = Math.abs(uv[3] - uvOriginY) < 1e-5 && Math.abs(uv[width * 2] - uvOriginX) < 1e-5;
    if (linearUv) {
      for (let row = 0; row < height && linearUv; row++) {
        for (let col = 0; col < width; col++) {
          const uIdx = (row * width + col) * 2;
          if (
            Math.abs(uv[uIdx] - (uvOriginX + col * uvStepU)) > 1e-4 ||
            Math.abs(uv[uIdx + 1] - (uvOriginY + row * uvStepV)) > 1e-4
          ) {
            linearUv = false;
            break;
          }
        }
      }
    }
  }
  if (topology.tangents && !linearUv) return null;

  return { width, height, dx, dy, linearUv, uvOriginX, uvOriginY, uvStepU, uvStepV };
}

/** Bake static GPU Transform Feedback binding and local rest tangent attributes for a proxy cloth. */
export function bakeProxyGpuAttributes(
  render: ClothTopology,
  sim: ClothTopology,
  restWorld: Matrix,
  winding: number
): ProxyGpuAttributes {
  const renderCount = render.renderMap.length;
  const floats = new Float32Array(renderCount * 4);
  const words = new Uint32Array(floats.buffer);
  bindProxy(render, sim, restWorld, winding, words, floats, 0);

  const simPositions = sim.localPositions;
  const simWorld = new Float32Array(simPositions.length);
  const point = new Vector3();
  for (let i = 0; i < simPositions.length; i += 3) {
    point.copyFromArray(simPositions, i);
    Vector3.transformCoordinate(point, restWorld, point);
    point.copyToArray(simWorld, i);
  }

  const renderPositions = render.localPositions;
  const renderWorld = new Float32Array(renderPositions.length);
  for (let i = 0; i < renderPositions.length; i += 3) {
    point.copyFromArray(renderPositions, i);
    Vector3.transformCoordinate(point, restWorld, point);
    point.copyToArray(renderWorld, i);
  }

  const ids = new Float32Array(renderCount * 4);
  const bind = new Float32Array(renderCount * 2);
  const simTris = sim.triangles;
  const simMap = sim.renderMap;
  const renderMap = render.renderMap;

  let padding = 0;
  for (let v = 0; v < renderCount; v++) {
    const face = words[v * 4];
    const bu = floats[v * 4 + 1];
    const bv = floats[v * 4 + 2];
    const hStored = floats[v * 4 + 3];
    const t0 = face * 3;
    const ia = simMap[simTris[t0]];
    const ib = simMap[simTris[t0 + 1]];
    const ic = simMap[simTris[t0 + 2]];

    const o = v * 4;
    ids[o] = ia;
    ids[o + 1] = ib;
    ids[o + 2] = ic;
    ids[o + 3] = hStored;
    bind[v * 2] = bu;
    bind[v * 2 + 1] = bv;

    const rp = renderMap[v] * 3;
    const rx = renderWorld[rp],
      ry = renderWorld[rp + 1],
      rz = renderWorld[rp + 2];
    const ax = simWorld[ia * 3],
      ay = simWorld[ia * 3 + 1],
      az = simWorld[ia * 3 + 2];
    const bx = simWorld[ib * 3],
      by = simWorld[ib * 3 + 1],
      bz = simWorld[ib * 3 + 2];
    const cx = simWorld[ic * 3],
      cy = simWorld[ic * 3 + 1],
      cz = simWorld[ic * 3 + 2];
    const bw = 1 - bu - bv;
    if (bu >= 0 && bv >= 0 && bw >= 0) {
      padding = Math.max(padding, Math.abs(hStored));
    } else {
      padding = Math.max(
        padding,
        Math.hypot(rx - ax, ry - ay, rz - az),
        Math.hypot(rx - bx, ry - by, rz - bz),
        Math.hypot(rx - cx, ry - cy, rz - cz)
      );
    }
  }

  let tangents: Float32Array | null = null;
  if (render.tangents) {
    tangents = new Float32Array(renderCount * 4);
    const accT = new Float32Array(renderCount * 3);
    const accB = new Float32Array(renderCount * 3);
    const accN = new Float32Array(render.normalGroups.reduce((m, g) => Math.max(m, g), 0) * 3 + 3);
    const uv = render.uv;
    const tris = render.triangles;
    const groups = render.normalGroups;
    for (let i = 0; i < tris.length; i += 3) {
      const v0 = tris[i],
        v1 = tris[i + 1],
        v2 = tris[i + 2];
      const p0 = renderMap[v0] * 3,
        p1 = renderMap[v1] * 3,
        p2 = renderMap[v2] * 3;
      const e1x = renderWorld[p1] - renderWorld[p0],
        e1y = renderWorld[p1 + 1] - renderWorld[p0 + 1],
        e1z = renderWorld[p1 + 2] - renderWorld[p0 + 2];
      const e2x = renderWorld[p2] - renderWorld[p0],
        e2y = renderWorld[p2 + 1] - renderWorld[p0 + 1],
        e2z = renderWorld[p2 + 2] - renderWorld[p0 + 2];
      const nx = (e1y * e2z - e1z * e2y) * winding,
        ny = (e1z * e2x - e1x * e2z) * winding,
        nz = (e1x * e2y - e1y * e2x) * winding;
      for (const rv of [v0, v1, v2]) {
        const go = groups[rv] * 3;
        accN[go] += nx;
        accN[go + 1] += ny;
        accN[go + 2] += nz;
      }
      if (uv) {
        const u1 = uv[v1 * 2] - uv[v0 * 2],
          vv1 = uv[v1 * 2 + 1] - uv[v0 * 2 + 1];
        const u2 = uv[v2 * 2] - uv[v0 * 2],
          vv2 = uv[v2 * 2 + 1] - uv[v0 * 2 + 1];
        const det = u1 * vv2 - u2 * vv1;
        if (Math.abs(det) > 1e-12) {
          const inv = 1 / det;
          const tx = (e1x * vv2 - e2x * vv1) * inv,
            ty = (e1y * vv2 - e2y * vv1) * inv,
            tz = (e1z * vv2 - e2z * vv1) * inv;
          const btx = (e2x * u1 - e1x * u2) * inv,
            bty = (e2y * u1 - e1y * u2) * inv,
            btz = (e2z * u1 - e1z * u2) * inv;
          for (const rv of [v0, v1, v2]) {
            const to = rv * 3;
            accT[to] += tx;
            accT[to + 1] += ty;
            accT[to + 2] += tz;
            accB[to] += btx;
            accB[to + 1] += bty;
            accB[to + 2] += btz;
          }
        }
      }
    }

    const restTans = render.tangents;
    const faceCount = simTris.length / 3;
    const uAxes = new Float32Array(faceCount * 3);
    const vAxes = new Float32Array(faceCount * 3);
    const fNorms = new Float32Array(faceCount * 3);
    for (let f = 0; f < faceCount; f++) {
      const t0 = f * 3;
      const ia = simMap[simTris[t0]] * 3,
        ib = simMap[simTris[t0 + 1]] * 3,
        ic = simMap[simTris[t0 + 2]] * 3;
      const abx = simWorld[ib] - simWorld[ia],
        aby = simWorld[ib + 1] - simWorld[ia + 1],
        abz = simWorld[ib + 2] - simWorld[ia + 2];
      const acx = simWorld[ic] - simWorld[ia],
        acy = simWorld[ic + 1] - simWorld[ia + 1],
        acz = simWorld[ic + 2] - simWorld[ia + 2];
      const nx = aby * acz - abz * acy,
        ny = abz * acx - abx * acz,
        nz = abx * acy - aby * acx;
      const area = Math.hypot(nx, ny, nz);
      if (area <= 1e-12) continue;
      const invArea = 1 / area;
      const nnx = nx * invArea,
        nny = ny * invArea,
        nnz = nz * invArea;
      const fo = f * 3;
      // Signed by rest winding so runtime `normalize(cross(ab, ac) * uWinding)` reconstructs this axis.
      fNorms[fo] = nnx * winding;
      fNorms[fo + 1] = nny * winding;
      fNorms[fo + 2] = nnz * winding;
      // Dual reciprocal vectors in the triangle plane: uAxis = (ac x normal) / area, vAxis = (normal x ab) / area.
      uAxes[fo] = (acy * nnz - acz * nny) * invArea;
      uAxes[fo + 1] = (acz * nnx - acx * nnz) * invArea;
      uAxes[fo + 2] = (acx * nny - acy * nnx) * invArea;
      vAxes[fo] = (nny * abz - nnz * aby) * invArea;
      vAxes[fo + 1] = (nnz * abx - nnx * abz) * invArea;
      vAxes[fo + 2] = (nnx * aby - nny * abx) * invArea;
    }

    for (let v = 0; v < renderCount; v++) {
      const go = groups[v] * 3;
      let nx = accN[go],
        ny = accN[go + 1],
        nz = accN[go + 2];
      const nl = Math.hypot(nx, ny, nz);
      if (nl > 1e-12) {
        nx /= nl;
        ny /= nl;
        nz /= nl;
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }
      const to = v * 3;
      let tx = accT[to],
        ty = accT[to + 1],
        tz = accT[to + 2];
      const nDotT = nx * tx + ny * ty + nz * tz;
      tx -= nx * nDotT;
      ty -= ny * nDotT;
      tz -= nz * nDotT;
      const tl2 = tx * tx + ty * ty + tz * tz;
      let handedness: number;
      if (tl2 > 1e-20) {
        const inv = 1 / Math.sqrt(tl2);
        tx *= inv;
        ty *= inv;
        tz *= inv;
        const bx = ny * tz - nz * ty,
          by = nz * tx - nx * tz,
          bz = nx * ty - ny * tx;
        handedness = bx * accB[to] + by * accB[to + 1] + bz * accB[to + 2] < 0 ? -1 : 1;
      } else {
        point.copyFromArray(restTans, v * 4);
        Vector3.transformNormal(point, restWorld, point);
        const rLen = point.length();
        if (rLen > 0) point.scale(1 / rLen);
        const pDotN = point.x * nx + point.y * ny + point.z * nz;
        tx = point.x - nx * pDotN;
        ty = point.y - ny * pDotN;
        tz = point.z - nz * pDotN;
        const rl2 = tx * tx + ty * ty + tz * tz;
        if (rl2 > 1e-12) {
          const inv = 1 / Math.sqrt(rl2);
          tx *= inv;
          ty *= inv;
          tz *= inv;
        } else {
          const ax = Math.abs(nx) < 0.9 ? 1 : 0;
          const ay = 1 - ax;
          tx = ny * 0 - nz * ay;
          ty = nz * ax - nx * 0;
          tz = nx * ay - ny * ax;
          const cl = Math.hypot(tx, ty, tz) || 1;
          tx /= cl;
          ty /= cl;
          tz /= cl;
        }
        handedness = restTans[v * 4 + 3] * winding;
      }

      const fo = words[v * 4] * 3;
      const o = v * 4;
      tangents[o] = tx * uAxes[fo] + ty * uAxes[fo + 1] + tz * uAxes[fo + 2];
      tangents[o + 1] = tx * vAxes[fo] + ty * vAxes[fo + 1] + tz * vAxes[fo + 2];
      tangents[o + 2] = tx * fNorms[fo] + ty * fNorms[fo + 1] + tz * fNorms[fo + 2];
      tangents[o + 3] = handedness;
    }
  }

  return { ids, bind, tangents, padding };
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
