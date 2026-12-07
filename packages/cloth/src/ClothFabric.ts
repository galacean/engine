import {
  DynamicCollider,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Quaternion,
  SkinnedMeshRenderer,
  Vector3
} from "@galacean/engine";
import {
  BoundPin,
  ClothMemoryViews,
  ClothParamsSource,
  ClothTargetSamples,
  writeRestPose,
  writeTopologyBuffers
} from "./ClothAbi";
import * as A from "./ClothAbiLayout";
import { bakeTethers } from "./ClothBvh";
import { ClothSimFrame, entityPointToOtherLocal64, entityToSimMatrix64 } from "./ClothFrame";
import { ClothKernel, ClothMemory, ClothRuntime } from "./ClothRuntime";
import type { ClothSession } from "./ClothSession";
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
}

const fabricCaches = new WeakMap<WebAssembly.Memory, Map<string, SharedFabricEntry>>();
const meshIds = new WeakMap<ModelMesh, number>();
let nextMeshId = 1;

ClothRuntime._onDispose((kernel) => {
  const cache = fabricCaches.get(kernel.memory);
  if (!cache) return;
  cache.forEach((entry) => kernel.cloth_fabric_destroy(entry.handle));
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

function f32Bits(value: number): number {
  _f32[0] = value;
  return _u32[0];
}

function getMeshId(mesh: ModelMesh): number {
  let id = meshIds.get(mesh);
  if (id === undefined) meshIds.set(mesh, (id = nextMeshId++));
  return id;
}

export function bakeSlotTethers(views: ClothMemoryViews, topology: ClothTopology, sources: number[]): void {
  const { addresses, words, floats } = views,
    count = topology.localPositions.length / 3,
    restAddr = addresses[A.SLOT_REST] >>> 2,
    stretchAddr = addresses[A.SLOT_STRETCH_EDGES] >>> 2,
    anchorsAddr = addresses[A.SLOT_ANCHORS] >>> 2,
    lengthsAddr = addresses[A.SLOT_TETHER_LENGTHS] >>> 2;
  bakeTethers(
    floats.subarray(restAddr, restAddr + count * 3),
    words.subarray(stretchAddr, stretchAddr + topology.stretch.length),
    sources,
    words.subarray(anchorsAddr, anchorsAddr + count),
    floats.subarray(lengthsAddr, lengthsAddr + count)
  );
}

export function releaseFabric(entry: SharedFabricEntry): void {
  if (--entry.refCount > 0) return;
  const cache = fabricCaches.get(entry.kernel.memory);
  if (cache?.get(entry.key) === entry) cache.delete(entry.key);
  entry.kernel.cloth_fabric_destroy(entry.handle);
}

export function acquireSharedFabric(
  api: ClothKernel,
  mesh: ModelMesh,
  proxyMesh: ModelMesh | null,
  topology: ClothTopology,
  render: ClothTopology,
  pins: BoundPin[],
  decomp: DecomposedRest,
  weldVertices: boolean,
  subMeshIndex: number,
  customShear: boolean,
  flags: number
): { sharedFabric: SharedFabricEntry; tetherKey: string } {
  const sources = sortedRigidPinIds(pins),
    tetherKey = sources.join(","),
    { localPositions, stretch, bend } = topology,
    simMesh = proxyMesh ?? mesh;
  const key = `${getMeshId(simMesh)}:${getMeshId(mesh)}:${weldVertices ? 1 : 0}:${subMeshIndex}:${customShear ? topology.shearStart : -1}:${mesh.vertexCount}:${localPositions.length}:${render.triangles.length}:${flags}:${decomp.scaleKey}:${tetherKey}`;
  let cache = fabricCaches.get(api.memory);
  if (!cache) fabricCaches.set(api.memory, (cache = new Map()));
  const existing = cache.get(key);
  if (existing) {
    existing.refCount++;
    return { sharedFabric: existing, tetherKey };
  }

  const fabricHandle = api.cloth_fabric_create(
    localPositions.length / 3,
    mesh.vertexCount,
    topology.triangles.length / 3,
    render.triangles.length / 3,
    stretch.length / 2,
    bend.length / 2,
    flags
  );
  try {
    const views = new ClothMemory(fabricHandle, 0).views;
    writeTopologyBuffers(views, topology, render, !!proxyMesh);
    writeRestPose(views, topology, render, null, [], decomp.scaleMatrix, decomp.winding, !!proxyMesh);
    bakeSlotTethers(views, topology, sources);
    if (customShear && views.addresses[A.SLOT_STATE])
      views.words[(views.addresses[A.SLOT_STATE] >>> 2) + A.STATE_SHEAR_SPLIT] = topology.shearStart;
    api.cloth_fabric_cook(fabricHandle, decomp.winding);
  } catch (error) {
    api.cloth_fabric_destroy(fabricHandle);
    throw error;
  }
  const sharedFabric: SharedFabricEntry = {
    kernel: api,
    key,
    handle: fabricHandle,
    winding: decomp.winding,
    scaleKey: decomp.scaleKey,
    refCount: 1
  };
  cache.set(key, sharedFabric);
  return { sharedFabric, tetherKey };
}

export function computeActiveRestArea(topology: ClothTopology, renderer: MeshRenderer | null): number {
  const pos = topology.localPositions,
    tris = topology.triangles,
    m = renderer?.entity.transform.worldMatrix.elements;
  const ax = m ? Math.hypot(m[0], m[1], m[2]) : 1,
    ay = m ? Math.hypot(m[4], m[5], m[6]) : 1,
    az = m ? Math.hypot(m[8], m[9], m[10]) : 1;
  let total = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const i0 = tris[t] * 3,
      i1 = tris[t + 1] * 3,
      i2 = tris[t + 2] * 3;
    const e1x = (pos[i1] - pos[i0]) * ax,
      e1y = (pos[i1 + 1] - pos[i0 + 1]) * ay,
      e1z = (pos[i1 + 2] - pos[i0 + 2]) * az;
    const e2x = (pos[i2] - pos[i0]) * ax,
      e2y = (pos[i2 + 1] - pos[i0 + 1]) * ay,
      e2z = (pos[i2 + 2] - pos[i0 + 2]) * az;
    total += 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
  }
  return total;
}

export function sortedRigidPinIds(pins: readonly BoundPin[]): number[] {
  const sources: number[] = [];
  for (let i = 0; i < pins.length; i++) if (pins[i].weight === 1) sources.push(pins[i].particle);
  return sources.sort((a, b) => a - b);
}

/** Factors shear-free world matrix into `T * R * diag(sx, sy, sz)` with `det(R) = +1`. */
export function decomposeRestTransform(world: Matrix, hasTangents: boolean): DecomposedRest | null {
  const e = world.elements;
  if (!world.decompose(_decompPos, _decompRot, _decompScale)) return null;
  const sx = _decompScale.x,
    lx = Math.abs(sx),
    ly = _decompScale.y,
    lz = _decompScale.z;
  if (lx <= 1e-6 || ly <= 1e-6 || lz <= 1e-6) return null;
  if (
    Math.abs(e[0] * e[4] + e[1] * e[5] + e[2] * e[6]) > 1e-4 * lx * ly ||
    Math.abs(e[0] * e[8] + e[1] * e[9] + e[2] * e[10]) > 1e-4 * lx * lz ||
    Math.abs(e[4] * e[8] + e[5] * e[9] + e[6] * e[10]) > 1e-4 * ly * lz
  ) {
    return null;
  }
  const qLen = _decompRot.length();
  if (!(qLen > 0)) return null;
  Quaternion.scale(_decompRot, _decompRot.w < 0 ? -1 / qLen : 1 / qLen, _decompRot);
  if (
    hasTangents &&
    (Math.abs(_decompRot.x) >= 1e-6 || Math.abs(_decompRot.y) >= 1e-6 || Math.abs(_decompRot.z) >= 1e-6)
  )
    return null;
  const winding = sx < 0 ? -1 : 1,
    se = _scaleMatrix.elements;
  se[0] = sx;
  se[5] = ly;
  se[10] = lz;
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

export function decomposeSurfaceRest(renderer: MeshRenderer, frame: ClothSimFrame | null, hasTangents: boolean) {
  if (frame) {
    entityToSimMatrix64(renderer.entity, frame, _inverse.elements);
    return decomposeRestTransform(_inverse, hasTangents);
  }
  return decomposeRestTransform(renderer.entity.transform.worldMatrix, hasTangents);
}

export function packSelfCollisionMask(
  topology: ClothTopology,
  mask: Uint8Array | readonly boolean[] | ClothSamples
): Uint8Array {
  const count = topology.localPositions.length / 3,
    renderMap = topology.renderMap,
    packed = new Uint8Array(count);
  if (mask.length === renderMap.length && renderMap.length !== count) {
    for (let i = 0; i < renderMap.length; i++) if (mask[i]) packed[renderMap[i]] = 1;
  } else {
    for (let i = 0, n = Math.min(count, mask.length); i < n; i++) packed[i] = mask[i] ? 1 : 0;
  }
  return packed;
}

export function resolveFrameEntity(renderer: MeshRenderer, inertiaReference: Entity | null): Entity {
  const ref =
    inertiaReference ?? ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
  return ref.destroyed ? renderer.entity : ref;
}

export function hasCustomInertia(params: ClothParamsSource): boolean {
  const lin = params.linearInertia;
  return (
    params.inertiaScale < 1 ||
    lin.x !== 1 ||
    lin.y !== 1 ||
    lin.z !== 1 ||
    params.angularInertia !== 1 ||
    params.centrifugalInertia !== 1
  );
}

export function resolveClothPins(
  binding: PreparedSurface | ClothSession,
  pins: readonly { vertex: number; weight?: number; target?: Entity; localPosition?: Vector3 }[],
  weights: ClothWeights,
  hasProxy: boolean
): BoundPin[] {
  const rest = binding.topology,
    map = rest.renderMap,
    count = map.length,
    owner = binding.renderer.entity;
  const vertices = "memory" in binding && !hasProxy ? binding.memory.views.vertices : null;
  const painted = weights === "colorRed" ? rest.red : weights;
  if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
  if (painted && painted.length !== count)
    throw new Error("Cloth weights must match the simulation mesh vertex count.");
  const byParticle = new Map<number, BoundPin>();
  const upsert = (particle: number, weight: number, target: Entity, local: Vector3, allowDyn: boolean) => {
    if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
    const cur = byParticle.get(particle);
    if (cur) {
      if (cur.target !== target || !Vector3.equals(cur.local, local))
        throw new Error("Conflicting cloth pin targets on the same welded particle.");
      cur.weight = Math.max(weight, cur.weight);
    } else
      byParticle.set(particle, {
        particle,
        weight,
        target,
        local,
        dynamicBody: allowDyn ? target.getComponent(DynamicCollider) : null
      });
  };
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i],
      v = pin.vertex;
    if (!Number.isInteger(v) || v < 0 || v >= count) throw new Error("Cloth pin vertex is outside the mesh.");
    const particle = map[v],
      target = pin.target ?? owner,
      local = new Vector3();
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
      const weight = painted[i],
        particle = map[i];
      if (!weight || explicit.has(particle)) {
        if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
        continue;
      }
      upsert(particle, weight, owner, new Vector3().copyFromArray(rest.localPositions, 3 * particle), true);
    }
  }
  const isSkinned = binding.renderer instanceof SkinnedMeshRenderer && !!(binding.renderer as SkinnedMeshRenderer).skin;
  if (rest.inactiveParticles && !isSkinned) {
    for (let i = 0; i < rest.inactiveParticles.length; i++) {
      const p = rest.inactiveParticles[i];
      if (!byParticle.has(p)) upsert(p, 1, owner, new Vector3().copyFromArray(rest.localPositions, 3 * p), false);
    }
  }
  const resolved: BoundPin[] = [];
  byParticle.forEach((pin) => {
    if (pin.weight > 0) resolved.push(pin);
  });
  return resolved;
}

export function buildTargetList(
  renderer: MeshRenderer,
  topology: ClothTopology,
  config: ClothTargetSamples | null,
  pins: readonly BoundPin[]
): { targets: number[]; inactiveSet: Set<number> | null } {
  const isSkinned = renderer instanceof SkinnedMeshRenderer && !!renderer.skin;
  const inactiveSet = isSkinned && topology.inactiveParticles ? new Set(topology.inactiveParticles) : null;
  if (!config && !inactiveSet) return { targets: [], inactiveSet: null };
  const { renderMap, joints, weights, normals } = topology;
  const lists = [config?.maxDistances, config?.backstopDistances, config?.backstopRadii];
  for (let i = 0; i < 3; i++) {
    if (lists[i] && lists[i]!.length !== renderMap.length)
      throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
  }
  const first = new Int32Array(topology.localPositions.length / 3).fill(-1),
    pinned = new Set<number>(),
    targets: number[] = [];
  for (let i = 0; i < pins.length; i++) pinned.add(pins[i].particle);
  for (let i = 0; i < renderMap.length; i++) {
    const id = renderMap[i],
      prev = first[id],
      isInact = inactiveSet?.has(id) ?? false;
    const max = isInact ? 0 : (config?.maxDistances?.[i] ?? Infinity),
      dist = isInact ? 0 : (config?.backstopDistances?.[i] ?? 0),
      rad = isInact ? 0 : (config?.backstopRadii?.[i] ?? 0);
    if (!(max >= 0) || !Number.isFinite(dist) || !Number.isFinite(rad))
      throw new Error(`Invalid cloth constraint at vertex ${i}.`);
    if (prev !== -1) {
      if (
        !isInact &&
        ((config?.maxDistances?.[prev] ?? Infinity) !== max ||
          (config?.backstopDistances?.[prev] ?? 0) !== dist ||
          (config?.backstopRadii?.[prev] ?? 0) !== rad)
      ) {
        throw new Error(`Conflicting cloth constraints on welded vertices ${prev} and ${i}.`);
      }
    } else {
      first[id] = i;
      if (!pinned.has(id) && (max !== Infinity || rad > 0)) targets.push(i);
    }
  }
  if (!targets.length) return { targets: [], inactiveSet };
  if (!(renderer instanceof SkinnedMeshRenderer) || !renderer.skin || !weights || !joints) {
    throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
  }
  if (config?.backstopRadii?.some((r) => r > 0) && !normals) throw new Error("Cloth backstops require NORMAL.");
  return { targets, inactiveSet };
}
