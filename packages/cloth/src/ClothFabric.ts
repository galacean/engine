import {
  Buffer,
  DynamicCollider,
  Engine,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Quaternion,
  SkinnedMeshRenderer,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine";
import type { Cloth } from "./Cloth";
import { BoundPin, ClothTargetSamples, writeRestPose, writeShearSplit, writeTopologyBuffers } from "./ClothAbi";
import * as AbiLayout from "./ClothAbiLayout";
import { bakeTethers } from "./ClothBvh";
import { ClothSimFrame, entityPointToOtherLocal64, entityToSimMatrix64 } from "./ClothFrame";
import { ClothKernel, ClothMemory, ClothMemoryViews, ClothRuntime } from "./ClothRuntime";
import type { ClothTopology } from "./TopologyBaker";

export type ClothSamples = readonly number[] | Float32Array;
export type ClothWeights = ClothSamples | "colorRed" | null;
export interface DecomposedRest {
  scaleMatrix: Matrix;
  winding: number;
  scaleKey: string;
  pos: Vector3;
  rot: Quaternion;
  isZeroPos: boolean;
  isIdentityRot: boolean;
}
export interface PreparedSurface {
  renderer: MeshRenderer;
  mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothTopology;
  pins?: BoundPin[];
}
export interface SharedFabricEntry {
  readonly kernel: ClothKernel;
  readonly key: string;
  readonly handle: number;
  readonly winding: number;
  readonly scaleKey: string;
  refCount: number;
  destroyed?: boolean;
}

const fabricCaches = new WeakMap<WebAssembly.Memory, Map<string, SharedFabricEntry>>();
const meshIds = new WeakMap<ModelMesh, number>();
let nextMeshId = 1;

ClothRuntime._onDispose((kernel) => {
  const cache = fabricCaches.get(kernel.memory);
  if (!cache) return;
  cache.forEach((e) => {
    e.destroyed = true;
    kernel.cloth_fabric_destroy(e.handle);
  });
  cache.clear();
  fabricCaches.delete(kernel.memory);
});

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
const _inverse = new Matrix();
const _scaleMatrix = new Matrix();
const _decompPos = new Vector3();
const _decompRot = new Quaternion();
const _decompScale = new Vector3();
const _v0 = new Vector3();
const _v1 = new Vector3();
const _v2 = new Vector3();

const f32Bits = (v: number): number => {
  _f32[0] = v;
  return _u32[0];
};
const getMeshId = (m: ModelMesh): number => meshIds.get(m) ?? meshIds.set(m, nextMeshId++).get(m)!;

function bakeSlotTethers(views: ClothMemoryViews, top: ClothTopology, sources: number[]): void {
  const { addresses, words, floats } = views;
  const count = top.localPositions.length / 3;
  const restAddr = addresses[AbiLayout.SLOT_REST] >>> 2;
  const stretchAddr = addresses[AbiLayout.SLOT_STRETCH_EDGES] >>> 2;
  const anchorsAddr = addresses[AbiLayout.SLOT_ANCHORS] >>> 2;
  const lengthsAddr = addresses[AbiLayout.SLOT_TETHER_LENGTHS] >>> 2;
  bakeTethers(
    floats.subarray(restAddr, restAddr + count * 3),
    words.subarray(stretchAddr, stretchAddr + top.stretch.length),
    sources,
    words.subarray(anchorsAddr, anchorsAddr + count),
    floats.subarray(lengthsAddr, lengthsAddr + count)
  );
}

export function updateSlotTethers(
  views: ClothMemoryViews,
  top: ClothTopology,
  pins: readonly BoundPin[],
  targetCount: number
): void {
  const { words, floats, addresses } = views;
  const sources: number[] = [];
  for (const pin of pins) if (pin.weight === 1) sources.push(pin.particle);
  for (let i = 0; i < targetCount; i++) {
    const off = (addresses[AbiLayout.SLOT_TARGETS] >>> 2) + AbiLayout.STRIDE_TARGET * i;
    if (floats[off + AbiLayout.TARGET_MAX_DISTANCE] === 0) sources.push(words[off]);
  }
  bakeSlotTethers(views, top, sources);
}

function hashPositions(positions: number[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < positions.length; i++) {
    const bits = f32Bits(positions[i]);
    h1 = Math.imul(h1 ^ bits, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (bits + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}:${h2.toString(36)}`;
}

export function buildOutputPrimitive(
  engine: Engine,
  mesh: ModelMesh,
  buffer: Buffer,
  stride: number,
  hasTan: boolean
): Primitive {
  const prim = new Primitive(engine);
  prim.setVertexBufferBindings(mesh._primitive.vertexBufferBindings);
  prim.setIndexBufferBinding(mesh._primitive.indexBufferBinding);
  const stream = prim.vertexBufferBindings.length;
  prim.setVertexBufferBinding(stream, new VertexBufferBinding(buffer, stride * 4));
  for (const el of mesh.vertexElements)
    if (
      el.attribute !== VertexAttribute.Position &&
      el.attribute !== VertexAttribute.Normal &&
      el.attribute !== VertexAttribute.Tangent
    )
      prim.addVertexElement(el);
  prim.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
  prim.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
  if (hasTan)
    prim.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));
  return prim;
}

export function releaseFabric(entry: SharedFabricEntry, kernel = ClothRuntime._currentApi): void {
  if (--entry.refCount > 0 || entry.destroyed) return;
  entry.destroyed = true;
  const cache = fabricCaches.get(entry.kernel.memory);
  if (cache?.get(entry.key) === entry) cache.delete(entry.key);
  if (kernel && kernel.memory === entry.kernel.memory) kernel.cloth_fabric_destroy(entry.handle);
}

export function acquireSharedFabric(
  api: ClothKernel,
  owner: Cloth,
  prepared: PreparedSurface,
  pins: BoundPin[],
  decomp: DecomposedRest,
  customShear: boolean,
  flags: number
): { sharedFabric: SharedFabricEntry; tetherKey: string } {
  const { mesh, topology, render } = prepared;
  const proxyMesh = owner.proxyMesh;
  const sources = sortedRigidPinIds(pins);
  const tetherKey = sources.join(",");
  const { localPositions, stretch, bend } = topology;
  const key = `${getMeshId(proxyMesh ?? mesh)}:${getMeshId(mesh)}:${hashPositions(localPositions)}:${owner.weldVertices ? 1 : 0}:${owner.subMeshIndex}:${customShear ? topology.shearStart : -1}:${mesh.vertexCount}:${localPositions.length}:${render.triangles.length}:${flags}:${decomp.scaleKey}:${tetherKey}`;
  const cache = fabricCaches.get(api.memory) ?? fabricCaches.set(api.memory, new Map()).get(api.memory)!;
  const existing = cache.get(key);
  if (existing) {
    existing.refCount++;
    return { sharedFabric: existing, tetherKey };
  }
  const handle = api.cloth_fabric_create(
    localPositions.length / 3,
    mesh.vertexCount,
    topology.triangles.length / 3,
    render.triangles.length / 3,
    stretch.length / 2,
    bend.length / 2,
    flags
  );
  if (!handle) throw new RangeError("Cloth mesh exceeds WASM fabric capacity.");
  try {
    const views = new ClothMemory(handle, 0).views;
    writeTopologyBuffers(views, topology, render, !!proxyMesh);
    writeRestPose(views, topology, render, null, [], decomp.scaleMatrix, decomp.winding, !!proxyMesh);
    bakeSlotTethers(views, topology, sources);
    if (customShear) writeShearSplit(views, topology, true);
    api.cloth_fabric_cook(handle, decomp.winding);
  } catch (e) {
    api.cloth_fabric_destroy(handle);
    throw e;
  }
  const sharedFabric: SharedFabricEntry = {
    kernel: api,
    key,
    handle,
    winding: decomp.winding,
    scaleKey: decomp.scaleKey,
    refCount: 1
  };
  cache.set(key, sharedFabric);
  return { sharedFabric, tetherKey };
}

export function computeActiveRestArea(topology: ClothTopology, renderer: MeshRenderer | null): number {
  const { localPositions: p, triangles: tris } = topology;
  const m = renderer?.entity.transform.worldMatrix;
  let total = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3;
    const b = tris[t + 1] * 3;
    const c = tris[t + 2] * 3;
    _v0.set(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    _v1.set(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    if (m) {
      Vector3.transformNormal(_v0, m, _v0);
      Vector3.transformNormal(_v1, m, _v1);
    }
    Vector3.cross(_v0, _v1, _v2);
    total += 0.5 * _v2.length();
  }
  return total;
}

export function sortedRigidPinIds(pins: readonly BoundPin[]): number[] {
  const sources: number[] = [];
  for (const pin of pins) if (pin.weight === 1) sources.push(pin.particle);
  return sources.sort((a, b) => a - b);
}

/** Factors shear-free world matrix into `T * R * diag(sx, sy, sz)` with `det(R) = +1`. */
function decomposeRestTransform(world: Matrix, hasTan: boolean): DecomposedRest | null {
  const e = world.elements;
  if (!world.decompose(_decompPos, _decompRot, _decompScale)) return null;
  const sx = _decompScale.x;
  const lx = Math.abs(sx);
  const ly = _decompScale.y;
  const lz = _decompScale.z;
  if (lx <= 1e-6 || ly <= 1e-6 || lz <= 1e-6) return null;
  if (
    Math.abs(e[0] * e[4] + e[1] * e[5] + e[2] * e[6]) > 1e-4 * lx * ly ||
    Math.abs(e[0] * e[8] + e[1] * e[9] + e[2] * e[10]) > 1e-4 * lx * lz ||
    Math.abs(e[4] * e[8] + e[5] * e[9] + e[6] * e[10]) > 1e-4 * ly * lz
  )
    return null;
  const qLen = _decompRot.length();
  if (!(qLen > 0)) return null;
  Quaternion.scale(_decompRot, _decompRot.w < 0 ? -1 / qLen : 1 / qLen, _decompRot);
  if (hasTan && (Math.abs(_decompRot.x) >= 1e-6 || Math.abs(_decompRot.y) >= 1e-6 || Math.abs(_decompRot.z) >= 1e-6))
    return null;
  const winding = sx < 0 ? -1 : 1;
  _scaleMatrix.elements[0] = sx;
  _scaleMatrix.elements[5] = ly;
  _scaleMatrix.elements[10] = lz;
  return {
    scaleMatrix: _scaleMatrix,
    winding,
    scaleKey: `${winding}:${f32Bits(sx)}:${f32Bits(ly)}:${f32Bits(lz)}`,
    pos: _decompPos,
    rot: _decompRot,
    isZeroPos: e[12] === 0 && e[13] === 0 && e[14] === 0,
    isIdentityRot: _decompRot.x === 0 && _decompRot.y === 0 && _decompRot.z === 0
  };
}

export function decomposeSurfaceRest(
  renderer: MeshRenderer,
  frame: ClothSimFrame | null,
  hasTan: boolean
): DecomposedRest | null {
  let world: Matrix;
  if (frame) {
    entityToSimMatrix64(renderer.entity, frame, _inverse.elements);
    world = _inverse;
  } else world = renderer.entity.transform.worldMatrix;
  return decomposeRestTransform(world, hasTan);
}

export function packSelfCollisionMask(
  top: ClothTopology,
  mask: Uint8Array | readonly boolean[] | ClothSamples
): Uint8Array {
  const count = top.localPositions.length / 3;
  const rm = top.renderMap;
  const packed = new Uint8Array(count);
  if (mask.length === rm.length && rm.length !== count)
    for (let i = 0; i < rm.length; i++) {
      if (mask[i]) packed[rm[i]] = 1;
    }
  else for (let i = 0, n = Math.min(count, mask.length); i < n; i++) packed[i] = mask[i] ? 1 : 0;
  return packed;
}

export function pickInertiaReference(renderer: MeshRenderer, inertiaRef: Entity | null): Entity {
  return inertiaRef ?? ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
}

export function resolveFrameEntity(renderer: MeshRenderer, inertiaRef: Entity | null): Entity {
  const ref = pickInertiaReference(renderer, inertiaRef);
  return ref.destroyed ? renderer.entity : ref;
}

export function hasCustomInertia(p: Cloth): boolean {
  const lin = p.linearInertia;
  return (
    p.inertiaScale < 1 ||
    lin.x !== 1 ||
    lin.y !== 1 ||
    lin.z !== 1 ||
    p.angularInertia !== 1 ||
    p.centrifugalInertia !== 1
  );
}

export function checkTargetLengths(cfg: ClothTargetSamples | null | undefined, count: number): void {
  for (const list of [cfg?.maxDistances, cfg?.backstopDistances, cfg?.backstopRadii])
    if (list && list.length !== count)
      throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
}

export function resolveClothPins(
  binding: PreparedSurface & { memory?: ClothMemory },
  pins: readonly { vertex: number; weight?: number; target?: Entity; localPosition?: Vector3 }[],
  weights: ClothWeights,
  hasProxy: boolean
): BoundPin[] {
  const rest = binding.topology;
  const map = rest.renderMap;
  const count = map.length;
  const owner = binding.renderer.entity;
  const vertices = binding.memory && !hasProxy ? binding.memory.views.vertices : null;
  const painted = weights === "colorRed" ? rest.red : weights;
  if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
  if (painted && painted.length !== count)
    throw new Error("Cloth weights must match the simulation mesh vertex count.");
  const byParticle = new Map<number, BoundPin>();
  const upsert = (particle: number, weight: number, target: Entity, local: Vector3, allowDyn: boolean) => {
    if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
    const cur = byParticle.get(particle);
    if (!cur)
      byParticle.set(particle, {
        particle,
        weight,
        target,
        local,
        dynamicBody: allowDyn ? target.getComponent(DynamicCollider) : null
      });
    else {
      if (cur.target !== target || !Vector3.equals(cur.local, local))
        throw new Error("Conflicting cloth pin targets on the same welded particle.");
      cur.weight = Math.max(weight, cur.weight);
    }
  };
  for (const pin of pins) {
    const v = pin.vertex;
    if (!Number.isInteger(v) || v < 0 || v >= count) throw new Error("Cloth pin vertex is outside the mesh.");
    const particle = map[v];
    const target = pin.target ?? owner;
    const local = new Vector3();
    if (pin.localPosition) local.copyFrom(pin.localPosition);
    else if (pin.target) {
      if (vertices) {
        local.copyFromArray(vertices, v * (vertices.length / count));
        Matrix.invert(target.transform.worldMatrix, _inverse);
        Vector3.transformCoordinate(local, _inverse, local);
      } else {
        local.copyFromArray(rest.localPositions, particle * 3);
        entityPointToOtherLocal64(owner, local, target, local);
      }
      pin.localPosition = local;
    } else local.copyFromArray(rest.localPositions, particle * 3);
    upsert(particle, pin.weight ?? painted?.[v] ?? 1, target, local, true);
  }
  if (painted) {
    const explicit = new Set(byParticle.keys());
    for (let i = 0; i < count; i++) {
      const weight = painted[i];
      const particle = map[i];
      if (!weight || explicit.has(particle)) {
        if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
        continue;
      }
      upsert(particle, weight, owner, new Vector3().copyFromArray(rest.localPositions, 3 * particle), true);
    }
  }
  const isSkinned = binding.renderer instanceof SkinnedMeshRenderer && !!binding.renderer.skin;
  if (rest.inactiveParticles && !isSkinned)
    for (const p of rest.inactiveParticles)
      if (!byParticle.has(p)) upsert(p, 1, owner, new Vector3().copyFromArray(rest.localPositions, 3 * p), false);
  const resolved: BoundPin[] = [];
  byParticle.forEach((pin) => {
    if (pin.weight > 0) resolved.push(pin);
  });
  return resolved;
}

export function buildTargetList(
  renderer: MeshRenderer,
  top: ClothTopology,
  cfg: ClothTargetSamples | null,
  pins: readonly BoundPin[]
): { targets: number[]; inactiveSet: Set<number> | null } {
  const isSkinned = renderer instanceof SkinnedMeshRenderer && !!renderer.skin;
  const inactiveSet = isSkinned && top.inactiveParticles ? new Set(top.inactiveParticles) : null;
  if (!cfg && !inactiveSet) return { targets: [], inactiveSet: null };
  checkTargetLengths(cfg, top.renderMap.length);
  const first = new Int32Array(top.localPositions.length / 3).fill(-1);
  const pinned = new Set(pins.map((p) => p.particle));
  const targets: number[] = [];
  for (let i = 0; i < top.renderMap.length; i++) {
    const id = top.renderMap[i];
    const prev = first[id];
    const isInact = inactiveSet?.has(id) ?? false;
    const max = isInact ? 0 : (cfg?.maxDistances?.[i] ?? Infinity);
    const dist = isInact ? 0 : (cfg?.backstopDistances?.[i] ?? 0);
    const rad = isInact ? 0 : (cfg?.backstopRadii?.[i] ?? 0);
    if (!(max >= 0) || !Number.isFinite(dist) || !Number.isFinite(rad))
      throw new Error(`Invalid cloth constraint at vertex ${i}.`);
    if (prev !== -1) {
      if (
        !isInact &&
        ((cfg?.maxDistances?.[prev] ?? Infinity) !== max ||
          (cfg?.backstopDistances?.[prev] ?? 0) !== dist ||
          (cfg?.backstopRadii?.[prev] ?? 0) !== rad)
      )
        throw new Error(`Conflicting cloth constraints on welded vertices ${prev} and ${i}.`);
    } else {
      first[id] = i;
      if (!pinned.has(id) && (max !== Infinity || rad > 0)) targets.push(i);
    }
  }
  if (!targets.length) return { targets: [], inactiveSet };
  if (!(renderer instanceof SkinnedMeshRenderer) || !renderer.skin || !top.weights || !top.joints)
    throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
  if (cfg?.backstopRadii?.some((r) => r > 0) && !top.normals) throw new Error("Cloth backstops require NORMAL.");
  return { targets, inactiveSet };
}
