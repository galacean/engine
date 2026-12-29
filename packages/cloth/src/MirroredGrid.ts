import type { ClothTopology } from "./TopologyBaker";

// Only the cooked fabric uses this order. The source mesh and public vertex IDs stay unchanged.
export function mirrorGrid(top: ClothTopology, corners: number[]): ClothTopology | undefined {
  const { localPositions, stretch, shearStart, renderMap, triangles } = top;
  const count = renderMap.length;
  if (
    count < 36 ||
    count * 3 !== localPositions.length ||
    top.activeMask ||
    top.activeTriangleStart !== 0 ||
    top.activeTriangleEnd * 3 !== triangles.length
  )
    return;

  // Structural edges give Manhattan distances to both corners, independent of vertex numbering.
  const offsets = new Uint32Array(count + 1);
  const neighbors = new Uint32Array(2 * shearStart);
  for (let i = 0; i < neighbors.length; i++) offsets[stretch[i]]++;
  for (let i = 1; i <= count; i++) offsets[i] += offsets[i - 1];
  for (let i = 0; i < neighbors.length; i++) neighbors[--offsets[stretch[i]]] = stretch[i ^ 1];
  const queue = new Uint32Array(count);
  function distances(start: number): Int32Array {
    const distance = new Int32Array(count).fill(-1);
    distance[start] = 0;
    queue[0] = start;
    let end = 1;
    for (let head = 0; head < end; head++) {
      const a = queue[head];
      for (let k = offsets[a]; k < offsets[a + 1]; k++) {
        const b = neighbors[k];
        if (distance[b] >= 0) continue;
        queue[end++] = b;
        distance[b] = distance[a] + 1;
      }
    }
    return distance;
  }

  const left = distances(corners[0]);
  const width = left[corners[1]] + 1;
  const rows = count / width;
  if (
    width < 9 ||
    !(width & 1) ||
    rows < 4 ||
    !Number.isInteger(rows) ||
    triangles.length !== 6 * (width - 1) * (rows - 1)
  )
    return;
  const right = distances(corners[1]);
  const half = width >> 1;
  const center = 2 * rows * half;
  const map = new Uint32Array(count);
  const rest = new Array<number>(localPositions.length);
  for (let i = 0; i < count; i++) {
    const row = (left[i] + right[i]) / 2 - half;
    const col = left[i] - row;
    if (!Number.isInteger(row) || col < 0 || col >= width || row < 0 || row >= rows) return;
    // Interleave each reflected pair and append the shared center column.
    const depth = Math.min(col, width - 1 - col);
    const j = col === half ? center + row : 2 * (row * half + depth) + Number(col > half);
    if (rest[3 * j] !== undefined) return;
    map[i] = j;
    for (let k = 0; k < 3; k++) rest[3 * j + k] = localPositions[3 * i + k];
  }
  const faces = pairFaces(triangles, map, half, center);
  if (!faces) return;

  // Both center tethers use the same rest length. Check the weighted graph, including
  // diagonals, so a curved or asymmetric mesh cannot silently inherit that assumption.
  const mirror = (v: number) => (v < center ? v ^ 1 : v);
  const key = (a: number, b: number) => Math.min(a, b) * count + Math.max(a, b);
  const edges = stretch.map((i) => map[i]);
  const pairs = new Set<number>();
  for (let i = 0; i < edges.length; i += 2) pairs.add(key(edges[i], edges[i + 1]));
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i],
      b = edges[i + 1],
      c = mirror(a),
      d = mirror(b);
    if (!pairs.has(key(c, d))) return;
    for (let k = 0; k < 3; k++) {
      if (Math.abs(rest[3 * a + k] - rest[3 * b + k]) !== Math.abs(rest[3 * c + k] - rest[3 * d + k])) return;
    }
  }
  return {
    ...top,
    localPositions: rest,
    renderMap: map,
    triangles: faces,
    stretch: edges,
    bend: top.bend.map((i) => map[i])
  };
}

// A row-major strip has up to four faces per leading vertex. Keep winding and
// render indices intact while putting opposing faces next to one another.
function pairFaces(indices: number[], map: Uint32Array, half: number, center: number): number[] | undefined {
  const depth = (v: number) => (v < center ? v >>> 1 : v);
  const slots = new Uint32Array(4 * center);
  for (let j = 0; j < indices.length; j += 3) {
    const a = depth(map[indices[j]]);
    const b = depth(map[indices[j + 1]]);
    const c = depth(map[indices[j + 2]]);
    const first = Math.min(a, b, c);
    const p = first === a ? 0 : first === b ? 1 : 2;
    const second = p === 0 ? Math.min(b, c) : Math.min(a, p === 1 ? c : b);
    const last = Math.max(a, b, c);
    const col = first % half;
    const mid = center + Math.floor(first / half);
    // The strip kernel walks the outer-to-inner diagonal. Reject opposite or mixed splits
    // before changing particle order, even if the other half uses the same split.
    let rank: number;
    if (last === first + half && last < center / 2) {
      if (col < half - 1 && second === first + 1) rank = 0;
      else if (col > 0 && second === last - 1) rank = 1;
      else return;
    } else if (col === half - 1 && last === mid) {
      if (second === first + half && second < center / 2) rank = 2;
      else if (second === mid - 1 && mid > center) rank = 3;
      else return;
    } else return;
    const side = map[indices[j + p]] & 1;
    for (let k = j; k < j + 3; k++) {
      const v = map[indices[k]];
      if (v < center && (v & 1) !== side) return;
    }
    const slot = first * 8 + 2 * rank + side;
    if (slots[slot] !== 0) return;
    slots[slot] = j + p + 1;
  }
  const faces = new Array<number>(indices.length);
  let k = 0;
  for (let i = 0; i < slots.length; i += 2) {
    if (!slots[i] && !slots[i + 1]) continue;
    for (let s = i; s < i + 2; s++) {
      const first = slots[s] - 1;
      if (first < 0) return;
      const p = first % 3,
        j = first - p;
      faces[k++] = indices[first];
      faces[k++] = indices[j + ((p + 1) % 3)];
      faces[k++] = indices[j + ((p + 2) % 3)];
    }
  }
  return faces;
}
