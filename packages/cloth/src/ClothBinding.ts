import {
  Buffer,
  BufferBindFlag,
  BufferUsage,
  DynamicCollider,
  Engine,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Quaternion,
  Scene,
  SkinnedMeshRenderer,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine";
import {
  BoundPin,
  ClothFlags,
  ClothParamsSource,
  ClothSlot,
  ClothStride,
  SceneCollider,
  measureColliderAux,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeColliders,
  writeParams,
  writeRestPose,
  writeTargetConfigs,
  writeTopologyBuffers,
  writeZones
} from "./ClothAbi";
import {
  ClothSimFrame,
  ClothSimulationSpace,
  copySimFrame,
  createSimFrame,
  entityPointToOtherLocal64,
  sampleSimFrame,
  worldMatrix64ToSimMatrix
} from "./ClothFrame";
import { ClothMemory, ClothRuntime, getExtendedKernel, getFabricKernel } from "./ClothRuntime";
import {
  ClothStepOwner,
  ClothSurface,
  PreparedSurface,
  SharedFabricEntry,
  getFabricCache,
  getMeshId,
  releaseFabric,
  retainFabric
} from "./ClothScheduler";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bakeTethers } from "./TopologyBaker";

export interface ClothPinInput {
  /** Simulation mesh vertex index, before welding. */
  vertex: number;
  /** Influence in [0, 1]. A weight of one fixes the particle to the target. */
  weight?: number;
  /** Anchor entity. Defaults to the renderer entity. */
  target?: Entity;
  /** Anchor-local point. Defaults to the current direct vertex or the proxy vertex at rest. */
  localPosition?: Readonly<Vector3>;
}

export type ClothSamples = readonly number[] | Float32Array;
export interface ClothSkinnedConstraints {
  maxDistances?: ClothSamples;
  backstopDistances?: ClothSamples;
  backstopRadii?: ClothSamples;
}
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

export interface ClothSurfaceCreateOptions {
  owner: ClothStepOwner;
  engine: Engine;
  prepared: PreparedSurface;
  pins: BoundPin[];
  constraints: ClothSkinnedConstraints | null;
  params: ClothParamsSource;
  proxyMesh: ModelMesh | null;
  inertiaReference: Entity | null;
  simulationSpace: ClothSimulationSpace;
  weldVertices: boolean;
  subMeshIndex: number;
  selfMask: Uint8Array | null;
  addResourceRef: (primitive: Primitive, delta: number) => void;
}

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
const _inverse = new Matrix();
const _scaleMatrix = new Matrix();
const _decompPos = new Vector3();
const _decompRot = new Quaternion();
const _auxCaps = new Int32Array(ClothSlot.Count);

function f32Bits(value: number): number {
  _f32[0] = value === 0 ? 0 : value;
  return _u32[0];
}

export function computeActiveRestArea(topology: ClothTopology, renderer: MeshRenderer | null): number {
  const { localPositions, triangles, renderMap, inactiveParticles } = topology;
  const inactive = inactiveParticles ? new Set(inactiveParticles) : null;
  const m = renderer ? renderer.entity.transform.worldMatrix.elements : null;
  const sx = m ? Math.hypot(m[0], m[1], m[2]) : 1;
  const sy = m ? Math.hypot(m[4], m[5], m[6]) : 1;
  const sz = m ? Math.hypot(m[8], m[9], m[10]) : 1;
  let totalArea = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = renderMap[triangles[i]];
    const b = renderMap[triangles[i + 1]];
    const c = renderMap[triangles[i + 2]];
    if (inactive && (inactive.has(a) || inactive.has(b) || inactive.has(c))) continue;
    const ax = localPositions[3 * a] * sx,
      ay = localPositions[3 * a + 1] * sy,
      az = localPositions[3 * a + 2] * sz;
    const abx = localPositions[3 * b] * sx - ax,
      aby = localPositions[3 * b + 1] * sy - ay,
      abz = localPositions[3 * b + 2] * sz - az;
    const acx = localPositions[3 * c] * sx - ax,
      acy = localPositions[3 * c + 1] * sy - ay,
      acz = localPositions[3 * c + 2] * sz - az;
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    totalArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  return totalArea;
}

export function sortedRigidPinIds(pins: readonly BoundPin[]): number[] {
  const sources: number[] = [];
  for (let i = 0, n = pins.length; i < n; i++) {
    if (pins[i].weight === 1) sources.push(pins[i].particle);
  }
  sources.sort((a, b) => a - b);
  return sources;
}

/**
 * Factors a shear-free non-skinned world matrix into `T * R * diag(sx, sy, sz)` with `det(R) = +1`.
 * Returns `null` when degenerate, sheared, or rotating a mesh that carries tangent streams.
 */
export function decomposeRestTransform(world: Matrix, hasTangents: boolean): DecomposedRest | null {
  const e = world.elements;
  const lx = Math.hypot(e[0], e[1], e[2]);
  const ly = Math.hypot(e[4], e[5], e[6]);
  const lz = Math.hypot(e[8], e[9], e[10]);
  if (lx <= 1e-6 || ly <= 1e-6 || lz <= 1e-6) return null;

  const u0x = e[0] / lx,
    u0y = e[1] / lx,
    u0z = e[2] / lx;
  const u1x = e[4] / ly,
    u1y = e[5] / ly,
    u1z = e[6] / ly;
  const u2x = e[8] / lz,
    u2y = e[9] / lz,
    u2z = e[10] / lz;
  if (
    Math.abs(u0x * u1x + u0y * u1y + u0z * u1z) > 1e-4 ||
    Math.abs(u0x * u2x + u0y * u2y + u0z * u2z) > 1e-4 ||
    Math.abs(u1x * u2x + u1y * u2y + u1z * u2z) > 1e-4
  ) {
    return null;
  }

  const winding = world.determinant() < 0 ? -1 : 1;
  const sx = winding * lx;
  const m00 = winding * u0x,
    m10 = winding * u0y,
    m20 = winding * u0z;
  const m01 = u1x,
    m11 = u1y,
    m21 = u1z;
  const m02 = u2x,
    m12 = u2y,
    m22 = u2z;

  let qx: number, qy: number, qz: number, qw: number;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  const qLen = Math.hypot(qx, qy, qz, qw);
  if (qLen <= 0) return null;
  const sign = qw < 0 ? -1 / qLen : 1 / qLen;
  qx *= sign;
  qy *= sign;
  qz *= sign;
  qw *= sign;
  const nearlyIdentityRot = Math.abs(qx) < 1e-6 && Math.abs(qy) < 1e-6 && Math.abs(qz) < 1e-6;
  if (hasTangents && !nearlyIdentityRot) return null;

  _decompPos.set(e[12], e[13], e[14]);
  _decompRot.set(qx, qy, qz, qw);
  const se = _scaleMatrix.elements;
  se.fill(0);
  se[0] = sx;
  se[5] = ly;
  se[10] = lz;
  se[15] = 1;
  return {
    scaleMatrix: _scaleMatrix,
    winding,
    scaleKey: `${winding}:${f32Bits(sx)}:${f32Bits(ly)}:${f32Bits(lz)}`,
    pos: _decompPos,
    rot: _decompRot,
    isZeroPos: e[12] === 0 && e[13] === 0 && e[14] === 0,
    isIdentityRot: qx === 0 && qy === 0 && qz === 0
  };
}

function decomposeSurfaceRest(
  renderer: MeshRenderer,
  frame: ClothSimFrame | null,
  hasTangents: boolean
): DecomposedRest | null {
  if (frame) {
    worldMatrix64ToSimMatrix(renderer.entity, frame, _inverse);
    return decomposeRestTransform(_inverse, hasTangents);
  }
  return decomposeRestTransform(renderer.entity.transform.worldMatrix, hasTangents);
}

/** Reserve an auxiliary WASM slot using the unified `cloth_reserve_slot` ABI with legacy plane fallback. */
export function reserveSurfaceSlot(surface: ClothSurface, slot: number, count: number, errorMessage: string): void {
  if (count <= surface.slotCapacities[slot]) return;
  const ext = getExtendedKernel(ClothRuntime._api);
  if (ext?.cloth_reserve_slot) {
    ext.cloth_reserve_slot(surface.memory.handle, slot, count);
  } else if (slot === ClothSlot.ConvexPlanes && ext?.cloth_reserve_planes) {
    ext.cloth_reserve_planes(surface.memory.handle, count);
  } else {
    throw new Error(errorMessage);
  }
  surface.slotCapacities[slot] = count;
}

export function packSelfCollisionMask(
  topology: ClothTopology,
  mask: Uint8Array | readonly boolean[] | ClothSamples
): Uint8Array {
  const count = topology.localPositions.length / 3;
  const renderMap = topology.renderMap;
  const packed = new Uint8Array(count);
  if (mask.length === renderMap.length && renderMap.length !== count) {
    for (let i = 0; i < renderMap.length; i++) {
      if (mask[i]) packed[renderMap[i]] = 1;
    }
  } else {
    for (let i = 0, n = Math.min(count, mask.length); i < n; i++) {
      packed[i] = mask[i] ? 1 : 0;
    }
  }
  return packed;
}

export function uploadSelfCollisionMask(surface: ClothSurface, mask: Uint8Array): void {
  reserveSurfaceSlot(
    surface,
    ClothSlot.SelfMask,
    mask.length,
    "Cloth setSelfCollisionMask requires a WASM binary with Phase 6 extensions."
  );
  const { addresses, bytes } = surface.memory.views;
  bytes.set(mask, addresses[ClothSlot.SelfMask]);
  surface.hasSelfMask = true;
}

export function resolveFrameEntity(renderer: MeshRenderer, inertiaReference: Entity | null): Entity {
  const ref =
    inertiaReference ?? ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
  return ref.destroyed ? renderer.entity : ref;
}

export function resolveSurfaceReference(surface: ClothSurface, inertiaReference: Entity | null): Entity | null {
  const r = surface.renderer;
  const ref = inertiaReference ?? ((r instanceof SkinnedMeshRenderer && r.skin?.rootBone) || r.entity);
  return ref.destroyed ? null : ref;
}

export function pushSimulationFrame(surface: ClothSurface, republish: boolean): void {
  const frame = surface.simFrame;
  const prev = surface.prevSimFrame;
  if (!frame || !prev) return;
  getExtendedKernel(ClothRuntime._api)?.cloth_set_simulation_frame?.(
    surface.memory.handle,
    1,
    frame.ox,
    frame.oy,
    frame.oz,
    frame.qx,
    frame.qy,
    frame.qz,
    frame.qw,
    prev.ox,
    prev.oy,
    prev.oz,
    prev.qx,
    prev.qy,
    prev.qz,
    prev.qw,
    republish ? 1 : 0
  );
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

export function sampleSurfaceReference(
  surface: ClothSurface,
  params: ClothParamsSource,
  inertiaReference: Entity | null
): boolean {
  const ref = resolveSurfaceReference(surface, inertiaReference);
  if (!ref) {
    surface.reference = null;
    surface.inertiaActive = false;
    return false;
  }
  const active = hasCustomInertia(params);
  const continuous = surface.reference === ref && surface.inertiaActive && active;
  surface.reference = ref;
  surface.inertiaActive = active;
  return sampleReferencePose(surface.memory.views, ref, continuous);
}

export function syncSurfaceSimulationFrame(
  surface: ClothSurface,
  params: ClothParamsSource,
  inertiaReference: Entity | null
): ClothSimFrame | null {
  if (!surface.localSpace) return null;
  const frame = (surface.simFrame ||= createSimFrame());
  surface.prevSimFrame ||= createSimFrame();
  sampleSimFrame(resolveFrameEntity(surface.renderer, inertiaReference), frame);
  surface.inertiaActive = hasCustomInertia(params);
  pushSimulationFrame(surface, false);
  return frame;
}

export function sampleSurfaceTargets(surface: ClothSurface, snap: boolean): boolean {
  if (!surface.targets.length) return false;
  const skin = (surface.renderer as SkinnedMeshRenderer).skin;
  if (!skin) throw new Error("Cloth skinned targets require a skin.");
  return sampleTargets(
    surface.memory.views,
    surface.targets,
    surface.topology,
    skin,
    surface.skinMatrices,
    snap,
    surface.simFrame
  );
}

export function snapSurfaceMotionSamples(surface: ClothSurface, coupling: number, solverFrequency: number): void {
  surface.colliderOwners.length = surface.colliderSources.length = surface.colliderBodies.length = 0;
  sampleSurfaceTargets(surface, true);
  samplePins(surface.memory.views, surface.pins, true, coupling, surface.simFrame);
  surface.wakeRemaining = 1 / solverFrequency;
}

export function resolveClothPins(
  binding: PreparedSurface | ClothSurface,
  pins: readonly ClothPinInput[],
  weights: ClothWeights,
  hasProxy: boolean
): BoundPin[] {
  const rest = binding.topology;
  const map = rest.renderMap;
  const count = map.length;
  const owner = binding.renderer.entity;
  const vertices = binding instanceof ClothSurface && !hasProxy ? binding.memory.views.vertices : null;
  const painted = weights === "colorRed" ? rest.red : weights;
  if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
  if (painted && painted.length !== count)
    throw new Error("Cloth weights must match the simulation mesh vertex count.");
  const byParticle = new Map<number, BoundPin>();
  for (let i = 0, n = pins.length; i < n; i++) {
    const pin = pins[i];
    const v = pin.vertex;
    if (!Number.isInteger(v) || v < 0 || v >= count) throw new Error("Cloth pin vertex is outside the mesh.");
    const particle = map[v];
    const weight = pin.weight ?? painted?.[v] ?? 1;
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
    const existing = byParticle.get(particle);
    if (existing && (existing.target !== target || !Vector3.equals(existing.local, local)))
      throw new Error("Conflicting cloth pin targets on the same welded particle.");
    if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
    if (existing) existing.weight = Math.max(weight, existing.weight);
    else
      byParticle.set(particle, {
        particle,
        weight,
        target,
        local,
        dynamicBody: target.getComponent(DynamicCollider)
      });
  }

  if (painted) {
    const explicit = new Set(byParticle.keys());
    for (let i = 0; i < count; i++) {
      const weight = painted[i];
      if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
      const particle = map[i];
      if (!weight || explicit.has(particle)) continue;
      const existing = byParticle.get(particle);
      if (existing) existing.weight = Math.max(weight, existing.weight);
      else
        byParticle.set(particle, {
          particle,
          weight,
          target: owner,
          local: new Vector3().copyFromArray(rest.localPositions, 3 * particle),
          dynamicBody: owner.getComponent(DynamicCollider)
        });
    }
  }
  const isSkinned = binding.renderer instanceof SkinnedMeshRenderer && !!(binding.renderer as SkinnedMeshRenderer).skin;
  if (rest.inactiveParticles && !isSkinned) {
    const inactive = rest.inactiveParticles;
    for (let i = 0; i < inactive.length; i++) {
      const particle = inactive[i];
      if (!byParticle.has(particle)) {
        byParticle.set(particle, {
          particle,
          weight: 1,
          target: owner,
          local: new Vector3().copyFromArray(rest.localPositions, 3 * particle),
          dynamicBody: null
        });
      }
    }
  }
  const resolved: BoundPin[] = [];
  byParticle.forEach((pin) => {
    if (pin.weight > 0) resolved.push(pin);
  });
  return resolved;
}

export function updateSurfaceTethers(surface: ClothSurface): void {
  const { words, floats, addresses } = surface.memory.views;
  const count = surface.topology.localPositions.length / 3;
  const start = addresses[ClothSlot.StretchEdges] >>> 2;
  const edges = words.subarray(start, start + surface.topology.stretch.length);
  const sources: number[] = [];
  for (let i = 0, n = surface.pins.length; i < n; i++) {
    const pin = surface.pins[i];
    if (pin.weight === 1) sources.push(pin.particle);
  }
  for (let i = 0; i < surface.targets.length; i++) {
    const offset = (addresses[ClothSlot.Targets] >>> 2) + ClothStride.Target * i;
    if (floats[offset + 1] === 0) sources.push(words[offset]);
  }
  const restStart = addresses[ClothSlot.Rest] >>> 2;
  const rest = floats.subarray(restStart, restStart + count * 3);
  bakeTethers(
    rest,
    edges,
    sources,
    words.subarray(addresses[ClothSlot.Anchors] >>> 2, (addresses[ClothSlot.Anchors] >>> 2) + count),
    floats.subarray(addresses[ClothSlot.TetherLengths] >>> 2, (addresses[ClothSlot.TetherLengths] >>> 2) + count)
  );
}

export function configureSurfaceTargets(
  surface: ClothSurface,
  config: ClothSkinnedConstraints | null,
  pins: BoundPin[]
): void {
  const isSkinned = surface.renderer instanceof SkinnedMeshRenderer && !!(surface.renderer as SkinnedMeshRenderer).skin;
  const inactiveSet =
    isSkinned && surface.topology.inactiveParticles ? new Set(surface.topology.inactiveParticles) : null;
  if (!config && !inactiveSet) {
    surface.targets.length = 0;
    return;
  }
  const targets: number[] = [];
  const { renderMap, joints, weights, normals } = surface.topology;
  for (const values of [config?.maxDistances, config?.backstopDistances, config?.backstopRadii]) {
    if (values && values.length !== renderMap.length)
      throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
  }
  const first = new Int32Array(surface.topology.localPositions.length / 3).fill(-1);
  const pinned = new Set(pins.map((pin) => pin.particle));
  for (let i = 0; i < renderMap.length; i++) {
    const id = renderMap[i],
      previous = first[id];
    const isInactive = inactiveSet?.has(id) ?? false;
    const max = isInactive ? 0 : (config?.maxDistances?.[i] ?? Infinity),
      distance = isInactive ? 0 : (config?.backstopDistances?.[i] ?? 0),
      radius = isInactive ? 0 : (config?.backstopRadii?.[i] ?? 0);
    if (!(max >= 0) || !Number.isFinite(distance) || !Number.isFinite(radius))
      throw new Error(`Invalid cloth constraint at vertex ${i}.`);
    if (previous !== -1) {
      if (
        !isInactive &&
        ((config?.maxDistances?.[previous] ?? Infinity) !== max ||
          (config?.backstopDistances?.[previous] ?? 0) !== distance ||
          (config?.backstopRadii?.[previous] ?? 0) !== radius)
      )
        throw new Error(`Conflicting cloth constraints on welded vertices ${previous} and ${i}.`);
    } else {
      first[id] = i;
      if (!pinned.has(id) && (max !== Infinity || radius > 0)) targets.push(i);
    }
  }
  if (!targets.length) {
    surface.targets.length = 0;
    return;
  }
  if (!(surface.renderer instanceof SkinnedMeshRenderer) || !surface.renderer.skin || !weights || !joints)
    throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
  if (config?.backstopRadii?.some((r) => r > 0) && !normals) throw new Error("Cloth backstops require NORMAL.");
  surface.targets = targets;
  ClothRuntime._api.cloth_reserve(surface.memory.handle, 0, targets.length, 0);
  writeTargetConfigs(surface.memory.views, targets, renderMap, config, inactiveSet);
}

export function finishSurfaceReset(
  surface: ClothSurface,
  params: ClothParamsSource,
  inertiaReference: Entity | null
): void {
  surface.reference = null;
  if (surface.localSpace) {
    surface.inertiaActive = hasCustomInertia(params);
  } else {
    sampleSurfaceReference(surface, params, inertiaReference);
  }
  writeParams(surface.memory.views, params, surface.inertiaActive, surface.simFrame);
  surface.colliderOwners.length = surface.colliderSources.length = 0;
  sampleSurfaceTargets(surface, true);
}

export function resetSurfaceRest(
  surface: ClothSurface,
  params: ClothParamsSource,
  inertiaReference: Entity | null,
  isProxy: boolean
): void {
  const { memory, renderer } = surface;
  const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
  const restEntity = skin?.rootBone ?? renderer.entity;
  const restWorld = surface.simFrame
    ? (worldMatrix64ToSimMatrix(restEntity, surface.simFrame, _inverse), _inverse)
    : restEntity.transform.worldMatrix;
  surface.winding = restWorld.determinant() < 0 ? -1 : 1;
  surface.restArea = computeActiveRestArea(surface.topology, renderer);
  writeRestPose(
    memory.views,
    surface.topology,
    surface.render,
    skin,
    surface.skinMatrices,
    restWorld,
    surface.winding,
    isProxy,
    surface.simFrame
  );
  ClothRuntime._api.cloth_reset(memory.handle, surface.winding);
  finishSurfaceReset(surface, params, inertiaReference);
}

export function createClothSurface(options: ClothSurfaceCreateOptions): ClothSurface {
  const {
    owner,
    engine,
    prepared,
    pins,
    constraints,
    params,
    proxyMesh,
    inertiaReference,
    simulationSpace,
    weldVertices,
    subMeshIndex,
    selfMask,
    addResourceRef
  } = options;
  const { renderer, mesh, topology, render } = prepared;
  const api = ClothRuntime._api;
  const fabricApi = getFabricKernel(api);
  const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
  const { localPositions, stretch, bend } = topology;
  const { triangles, tangents } = render;
  const stride = tangents ? 10 : 6;
  const flags = (tangents ? ClothFlags.Tangents : 0) | (proxyMesh ? ClothFlags.Proxy : 0);
  const localSpace = simulationSpace === ClothSimulationSpace.Local;
  let localFrame: ClothSimFrame | null = null;
  if (localSpace) {
    if (!getExtendedKernel(api)?.cloth_set_simulation_frame) {
      throw new Error("Cloth local simulation space requires a WASM binary with Phase 7 extensions.");
    }
    localFrame = createSimFrame();
    sampleSimFrame(resolveFrameEntity(renderer, inertiaReference), localFrame);
  }
  const decomp = fabricApi && !skin ? decomposeSurfaceRest(renderer, localFrame, !!tangents) : null;

  const pinCapacity = pins.length > 0 ? localPositions.length / 3 : 0;
  const customShear = params.shearCompliance >= 0 && topology.shearStart < stretch.length / 2;

  let sharedFabric: SharedFabricEntry | null = null;
  let tetherKey = "";
  let handle = 0;
  let primitive: Primitive | undefined;
  let buffer: Buffer | undefined;
  try {
    if (fabricApi && decomp) {
      const sources = sortedRigidPinIds(pins);
      tetherKey = sources.join(",");
      const simMesh = proxyMesh ?? mesh;
      const key = `${getMeshId(simMesh)}:${getMeshId(mesh)}:${weldVertices ? 1 : 0}:${subMeshIndex}:${customShear ? topology.shearStart : -1}:${mesh.vertexCount}:${localPositions.length}:${triangles.length}:${flags}:${decomp.scaleKey}:${tetherKey}`;
      const cache = getFabricCache(fabricApi);
      const existing = cache.get(key);
      if (existing) {
        sharedFabric = retainFabric(existing);
      } else {
        const fabricHandle = fabricApi.cloth_fabric_create(
          localPositions.length / 3,
          mesh.vertexCount,
          topology.triangles.length / 3,
          triangles.length / 3,
          stretch.length / 2,
          bend.length / 2,
          flags
        );
        try {
          const fabricViews = new ClothMemory(fabricHandle, 0).views;
          writeTopologyBuffers(fabricViews, topology, render, !!proxyMesh);
          writeRestPose(fabricViews, topology, render, null, [], decomp.scaleMatrix, decomp.winding, !!proxyMesh);
          const { addresses, words, floats } = fabricViews;
          const count = localPositions.length / 3;
          const edgeStart = addresses[ClothSlot.StretchEdges] >>> 2;
          const restStart = addresses[ClothSlot.Rest] >>> 2;
          const anchorStart = addresses[ClothSlot.Anchors] >>> 2;
          const lenStart = addresses[ClothSlot.TetherLengths] >>> 2;
          bakeTethers(
            floats.subarray(restStart, restStart + count * 3),
            words.subarray(edgeStart, edgeStart + stretch.length),
            sources,
            words.subarray(anchorStart, anchorStart + count),
            floats.subarray(lenStart, lenStart + count)
          );
          if (customShear && fabricApi.cloth_fabric_set_shear_split) {
            fabricApi.cloth_fabric_set_shear_split(fabricHandle, topology.shearStart);
          }
          fabricApi.cloth_fabric_cook(fabricHandle, decomp.winding);
        } catch (error) {
          fabricApi.cloth_fabric_destroy(fabricHandle);
          throw error;
        }
        sharedFabric = {
          kernel: fabricApi,
          key,
          handle: fabricHandle,
          winding: decomp.winding,
          scaleKey: decomp.scaleKey,
          refCount: 1
        };
        cache.set(key, sharedFabric);
      }
      handle = fabricApi.cloth_create_from_fabric(sharedFabric.handle, pinCapacity);
      if (!handle) throw new Error("Failed to create cloth from cooked fabric.");
    } else {
      handle = api.cloth_create_v2(
        localPositions.length / 3,
        mesh.vertexCount,
        topology.triangles.length / 3,
        triangles.length / 3,
        stretch.length / 2,
        bend.length / 2,
        flags
      );
      if (customShear) {
        getExtendedKernel(api)?.cloth_set_shear_split?.(handle, topology.shearStart);
      }
    }
    const memory = new ClothMemory(handle, mesh.vertexCount * stride);
    if (!sharedFabric) writeTopologyBuffers(memory.views, topology, render, !!proxyMesh);
    buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, mesh.vertexCount * stride * 4, BufferUsage.Dynamic);
    primitive = new Primitive(engine);
    primitive.setVertexBufferBindings(mesh._primitive.vertexBufferBindings);
    primitive.setIndexBufferBinding(mesh._primitive.indexBufferBinding);
    const stream = primitive.vertexBufferBindings.length;
    primitive.setVertexBufferBinding(stream, new VertexBufferBinding(buffer, stride * 4));
    const elements = mesh.vertexElements;
    for (let i = 0, n = elements.length; i < n; i++) {
      const element = elements[i];
      if (
        element.attribute !== VertexAttribute.Position &&
        element.attribute !== VertexAttribute.Normal &&
        element.attribute !== VertexAttribute.Tangent
      )
        primitive.addVertexElement(element);
    }
    primitive.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
    primitive.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
    if (tangents)
      primitive.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));

    const surface = new ClothSurface(buffer, owner, primitive, memory, renderer, mesh, proxyMesh, topology, render);
    surface.restArea = computeActiveRestArea(topology, renderer);
    surface.pins = pins;
    surface.localSpace = localFrame !== null;
    if (localFrame) {
      surface.simFrame = localFrame;
      surface.prevSimFrame = createSimFrame();
      copySimFrame(surface.prevSimFrame, localFrame);
      pushSimulationFrame(surface, Boolean(sharedFabric && decomp));
    }
    configureSurfaceTargets(surface, constraints, pins);
    if (sharedFabric && decomp) {
      surface.sharedFabric = sharedFabric;
      surface.pinCapacity = pinCapacity;
      surface.tetherKey = tetherKey;
      surface.winding = decomp.winding;
      if (!decomp.isZeroPos || !decomp.isIdentityRot) {
        api.cloth_transport(
          handle,
          0,
          0,
          0,
          decomp.pos.x,
          decomp.pos.y,
          decomp.pos.z,
          decomp.rot.x,
          decomp.rot.y,
          decomp.rot.z,
          decomp.rot.w
        );
      }
      finishSurfaceReset(surface, params, inertiaReference);
    } else {
      resetSurfaceRest(surface, params, inertiaReference, !!proxyMesh);
      updateSurfaceTethers(surface);
    }
    samplePins(surface.memory.views, surface.pins, true, params.rigidBodyCoupling, surface.simFrame);
    if (selfMask && selfMask.length === localPositions.length / 3) {
      uploadSelfCollisionMask(surface, selfMask);
    }
    engine.resourceManager.addContentRestorer(surface);
    addResourceRef(primitive, 1);
    return surface;
  } catch (error) {
    primitive?.destroy();
    buffer?.destroy();
    if (handle) api.cloth_destroy(handle);
    if (sharedFabric) releaseFabric(sharedFabric);
    throw error;
  }
}

export function resetClothSurface(
  surface: ClothSurface,
  params: ClothParamsSource,
  inertiaReference: Entity | null,
  isProxy: boolean
): boolean {
  if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
    sampleSimFrame(resolveFrameEntity(surface.renderer, inertiaReference), surface.simFrame);
    copySimFrame(surface.prevSimFrame, surface.simFrame);
  }
  if (surface.sharedFabric) {
    const skin = surface.renderer instanceof SkinnedMeshRenderer ? surface.renderer.skin : null;
    const decomp = !skin ? decomposeSurfaceRest(surface.renderer, surface.simFrame, !!surface.render.tangents) : null;
    if (!decomp || decomp.scaleKey !== surface.sharedFabric.scaleKey) return false;
    if (surface.localSpace) pushSimulationFrame(surface, false);
    const api = ClothRuntime._api;
    api.cloth_reset(surface.memory.handle, surface.winding);
    if (!decomp.isZeroPos || !decomp.isIdentityRot) {
      api.cloth_transport(
        surface.memory.handle,
        0,
        0,
        0,
        decomp.pos.x,
        decomp.pos.y,
        decomp.pos.z,
        decomp.rot.x,
        decomp.rot.y,
        decomp.rot.z,
        decomp.rot.w
      );
    }
    finishSurfaceReset(surface, params, inertiaReference);
  } else {
    if (surface.localSpace) pushSimulationFrame(surface, false);
    resetSurfaceRest(surface, params, inertiaReference, isProxy);
    updateSurfaceTethers(surface);
  }
  samplePins(surface.memory.views, surface.pins, true, params.rigidBodyCoupling, surface.simFrame);
  surface.wakeRemaining = 1 / params.solverFrequency;
  surface.stillAsleep = false;
  surface.publish();
  return true;
}

export function releaseClothSurface(
  surface: ClothSurface,
  addResourceRef: (primitive: Primitive, delta: number) => void
): void {
  surface.renderer._setRenderOverride(null, null);
  addResourceRef(surface.primitive, -1);
  surface.primitive.destroy();
  surface.resource.destroy();
  ClothRuntime._api.cloth_destroy(surface.memory.handle);
  if (surface.sharedFabric) {
    releaseFabric(surface.sharedFabric);
    surface.sharedFabric = null;
  }
}

export function sampleClothColliders(
  surface: ClothSurface,
  owners: readonly SceneCollider[],
  scene: Scene,
  coupling: number
): number {
  const { colliderCount, hasDynamicCollider } = measureColliderAux(owners, _auxCaps);
  const memory = surface.memory;
  if (colliderCount > surface.colliderCapacity) {
    ClothRuntime._api.cloth_reserve(memory.handle, colliderCount, 0, 0);
    surface.colliderCapacity = colliderCount;
  }
  reserveSurfaceSlot(
    surface,
    ClothSlot.ConvexPlanes,
    _auxCaps[ClothSlot.ConvexPlanes],
    "ClothConvexCollider requires a cloth WASM binary with convex plane support."
  );
  reserveSurfaceSlot(
    surface,
    ClothSlot.Heightfields,
    _auxCaps[ClothSlot.Heightfields],
    "ClothHeightfieldCollider requires Phase 6 WASM support."
  );
  reserveSurfaceSlot(
    surface,
    ClothSlot.MeshColliders,
    _auxCaps[ClothSlot.MeshColliders],
    "ClothMeshCollider requires Phase 6 WASM support."
  );
  let hasDynPin = false;
  for (let i = 0, n = surface.pins.length; i < n; i++) {
    const b = surface.pins[i].dynamicBody;
    if (b && !b.destroyed && !b.isKinematic) {
      hasDynPin = true;
      break;
    }
  }
  const dynActive = coupling > 0 && (hasDynamicCollider || hasDynPin);
  if (dynActive) {
    reserveSurfaceSlot(
      surface,
      ClothSlot.ColliderImpulses,
      colliderCount,
      "Dynamic rigid-body coupling requires Phase 6 WASM support."
    );
    reserveSurfaceSlot(
      surface,
      ClothSlot.PinImpulses,
      surface.pins.length,
      "Dynamic rigid-body coupling requires Phase 6 WASM support."
    );
  }
  surface.hasDynamicCoupling = dynActive;
  return writeColliders(
    memory.views,
    owners,
    scene,
    surface.colliderOwners,
    surface.colliderSources,
    surface.colliderBodies,
    coupling,
    surface.simFrame
  );
}

export function sampleClothZones(surface: ClothSurface, windZones: readonly ClothWindZone[], scene: Scene): number {
  if (!windZones.length) return 0;
  const memory = surface.memory;
  if (surface.zoneCapacity < windZones.length) {
    surface.zoneCapacity = windZones.length;
    ClothRuntime._api.cloth_reserve(memory.handle, 0, 0, surface.zoneCapacity);
  }
  return writeZones(memory.views, windZones, scene, surface.simFrame);
}
