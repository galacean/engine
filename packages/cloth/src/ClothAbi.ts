import {
  ColliderShape,
  Component,
  DynamicCollider,
  Entity,
  Matrix,
  MeshColliderShape,
  MeshRenderer,
  PhysicsMaterial,
  Quaternion,
  Scene,
  SkinnedMeshRenderer,
  StaticCollider,
  Vector3
} from "@galacean/engine";
import { ClothCollider, writePhysicsShape } from "./ClothCollider";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bindProxy } from "./TopologyBaker";

/** Byte/word slot indices inside `ClothInstance.addresses` matching `cloth-wasm/src/abi.rs`. */
export const ClothSlot = {
  Rest: 0,
  RenderMap: 1,
  NormalGroups: 2,
  Triangles: 3,
  StretchEdges: 4,
  BendEdges: 5,
  Uv: 6,
  RestTangents: 7,
  Anchors: 8,
  TetherLengths: 9,
  Pins: 10,
  Colliders: 11,
  Params: 12,
  Output: 13,
  Bounds: 14,
  SimTriangles: 15,
  Targets: 16,
  Zones: 17,
  Count: 18
} as const;

export const ClothStride = {
  Pin: 8,
  Target: 16,
  Zone: 17,
  Collider: 22,
  ParamsRefOffset: 17
} as const;

export const ClothFlags = {
  Tangents: 1,
  Proxy: 2
} as const;

export interface ClothMemoryViews {
  addresses: Uint32Array;
  floats: Float32Array;
  words: Uint32Array;
  vertices: Float32Array;
  bounds: Float32Array;
}

export type SceneCollider = ClothCollider | StaticCollider | DynamicCollider;
export type BoundPin = { particle: number; weight: number; target: Entity; local: Vector3 };

export interface ClothParamsSource {
  readonly gravity: Vector3;
  readonly windVelocity: Vector3;
  readonly turbulence: number;
  readonly drag: number;
  readonly lift: number;
  readonly damping: number;
  readonly surfaceDensity: number;
  readonly stretchCompliance: number;
  readonly bendCompliance: number;
  readonly tetherSlack: number;
  readonly collisionMargin: number;
  readonly solverFrequency: number;
  readonly inertiaScale: number;
}

export interface ClothTargetSamples {
  maxDistances?: readonly number[] | Float32Array;
  backstopDistances?: readonly number[] | Float32Array;
  backstopRadii?: readonly number[] | Float32Array;
}

const _point = new Vector3();
const _blend = new Matrix();
const _q0 = new Quaternion();
const _q1 = new Quaternion();

export function isActiveInScene(component: Component, scene: Scene): boolean {
  return !component.destroyed && component.enabled && component.scene === scene && component.entity.isActiveInHierarchy;
}

export function resolveReferenceEntity(
  inertiaScale: number,
  inertiaReference: Entity | null,
  renderer: MeshRenderer
): Entity | null {
  if (!(inertiaScale < 1)) return null;
  const ref =
    inertiaReference ?? ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
  return ref.destroyed ? null : ref;
}

export function resolveSkinnedTargets(
  renderer: MeshRenderer,
  topology: ClothTopology,
  config: ClothTargetSamples | null,
  pins: readonly BoundPin[]
): { targets: number[]; hasBackstop: boolean } {
  if (!config) return { targets: [], hasBackstop: false };
  const { renderMap, joints, weights, normals } = topology;
  for (const values of [config.maxDistances, config.backstopDistances, config.backstopRadii]) {
    if (values && values.length !== renderMap.length) {
      throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
    }
  }
  const first = new Int32Array(topology.localPositions.length / 3).fill(-1);
  const pinned = new Set<number>();
  for (let i = 0; i < pins.length; i++) pinned.add(pins[i].particle);
  const targets: number[] = [];
  for (let i = 0; i < renderMap.length; i++) {
    const id = renderMap[i];
    const previous = first[id];
    const max = config.maxDistances?.[i] ?? Infinity;
    const distance = config.backstopDistances?.[i] ?? 0;
    const radius = config.backstopRadii?.[i] ?? 0;
    if (!(max >= 0) || !Number.isFinite(distance) || !Number.isFinite(radius)) {
      throw new Error(`Invalid cloth constraint at vertex ${i}.`);
    }
    if (previous !== -1) {
      if (
        (config.maxDistances?.[previous] ?? Infinity) !== max ||
        (config.backstopDistances?.[previous] ?? 0) !== distance ||
        (config.backstopRadii?.[previous] ?? 0) !== radius
      ) {
        throw new Error(`Conflicting cloth constraints on welded vertices ${previous} and ${i}.`);
      }
    } else {
      first[id] = i;
      if (!pinned.has(id) && (max !== Infinity || radius > 0)) targets.push(i);
    }
  }
  if (!targets.length) return { targets, hasBackstop: false };
  if (!(renderer instanceof SkinnedMeshRenderer) || !renderer.skin || !weights || !joints) {
    throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
  }
  const hasBackstop = config.backstopRadii?.some((r) => r > 0) ?? false;
  if (hasBackstop && !normals) throw new Error("Cloth backstops require NORMAL.");
  return { targets, hasBackstop };
}

export function countColliderCapacity(owners: readonly SceneCollider[]): number {
  let cap = 0;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    cap += "shapes" in owner ? owner.shapes.length : 1;
  }
  return cap;
}

export type ColliderSlotWriter = (
  index: number,
  kind: number,
  friction: number,
  snapped: boolean,
  shape: ColliderShape | null,
  collider: ClothCollider | null
) => void;

export function collectActiveColliders(
  owners: readonly SceneCollider[],
  scene: Scene,
  colliderOwners: SceneCollider[],
  colliderShapes: (ColliderShape | null)[],
  writeSlot: ColliderSlotWriter
): number {
  let count = 0;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (!isActiveInScene(owner, scene)) continue;
    const shapes = "shapes" in owner ? owner.shapes : null;
    for (let j = 0, m = shapes?.length ?? 1; j < m; j++) {
      const shape = shapes?.[j] ?? null;
      if (shape && (shape.isTrigger || shape instanceof MeshColliderShape)) continue;
      const snapped = colliderOwners[count] !== owner || colliderShapes[count] !== shape;
      if (shape) {
        const friction = shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
        writeSlot(count, -1, friction, snapped, shape, null);
      } else {
        const collider = owner as ClothCollider;
        writeSlot(count, collider._kind, collider.friction, snapped, null, collider);
      }
      if (snapped) {
        colliderOwners[count] = owner;
        colliderShapes[count] = shape;
      }
      count++;
    }
  }
  colliderOwners.length = colliderShapes.length = count;
  return count;
}

export type WindZoneSlotWriter = (index: number, zone: ClothWindZone) => void;

export function collectActiveZones(
  windZones: readonly ClothWindZone[],
  scene: Scene,
  writeSlot: WindZoneSlotWriter
): number {
  let count = 0;
  for (let i = 0, n = windZones.length; i < n; i++) {
    const zone = windZones[i];
    if (isActiveInScene(zone, scene)) writeSlot(count++, zone);
  }
  return count;
}

export function writeTopologyBuffers(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  isProxy: boolean
): void {
  const { words, addresses, floats } = views;
  const { renderMap, stretch, bend } = topology;
  const { normalGroups, triangles, uv, tangents } = render;
  if (isProxy) {
    const simTris = topology.triangles;
    const dst = addresses[ClothSlot.SimTriangles] >>> 2;
    for (let i = 0, n = simTris.length; i < n; i++) words[dst + i] = renderMap[simTris[i]];
  } else {
    words.set(renderMap, addresses[ClothSlot.RenderMap] >>> 2);
  }
  words.set(normalGroups, addresses[ClothSlot.NormalGroups] >>> 2);
  words.set(triangles, addresses[ClothSlot.Triangles] >>> 2);
  words.set(stretch, addresses[ClothSlot.StretchEdges] >>> 2);
  words.set(bend, addresses[ClothSlot.BendEdges] >>> 2);
  if (uv && tangents) floats.set(uv, addresses[ClothSlot.Uv] >>> 2);
}

/**
 * Populate WASM buffers so a coarse proxy topology is solved with itself as the
 * proxy surface (`simVertices == simParticles`, 6 floats/vertex, batch4 compatible).
 */
export function writeSimIdentityProxyBuffers(views: ClothMemoryViews, sim: ClothTopology): boolean {
  const particleCount = sim.localPositions.length / 3;
  const simTris = sim.triangles;
  const simMap = sim.renderMap;
  const simTriDst = views.addresses[ClothSlot.SimTriangles] >>> 2;
  const triDst = views.addresses[ClothSlot.Triangles] >>> 2;
  const groupDst = views.addresses[ClothSlot.NormalGroups] >>> 2;
  const bindDst = views.addresses[ClothSlot.RenderMap] >>> 2;

  const words = views.words;
  const floats = views.floats;
  words.fill(0xffffffff, bindDst, bindDst + particleCount * 4);

  for (let i = 0, n = simTris.length; i < n; i += 3) {
    const face = i / 3;
    const pa = simMap[simTris[i]];
    const pb = simMap[simTris[i + 1]];
    const pc = simMap[simTris[i + 2]];
    words[simTriDst + i] = pa;
    words[simTriDst + i + 1] = pb;
    words[simTriDst + i + 2] = pc;
    words[triDst + i] = pa;
    words[triDst + i + 1] = pb;
    words[triDst + i + 2] = pc;

    const oa = bindDst + pa * 4;
    if (words[oa] === 0xffffffff) {
      words[oa] = face;
      floats[oa + 1] = 0;
      floats[oa + 2] = 0;
      floats[oa + 3] = 0;
    }
    const ob = bindDst + pb * 4;
    if (words[ob] === 0xffffffff) {
      words[ob] = face;
      floats[ob + 1] = 1;
      floats[ob + 2] = 0;
      floats[ob + 3] = 0;
    }
    const oc = bindDst + pc * 4;
    if (words[oc] === 0xffffffff) {
      words[oc] = face;
      floats[oc + 1] = 0;
      floats[oc + 2] = 1;
      floats[oc + 3] = 0;
    }
  }

  for (let i = 0; i < particleCount; i++) {
    if (words[bindDst + i * 4] === 0xffffffff) return false;
    words[groupDst + i] = i;
  }

  words.set(sim.stretch, views.addresses[ClothSlot.StretchEdges] >>> 2);
  words.set(sim.bend, views.addresses[ClothSlot.BendEdges] >>> 2);
  return true;
}

export function updateSkinMatrices(matrices: Matrix[], skin: NonNullable<SkinnedMeshRenderer["skin"]>): Matrix[] {
  for (let j = 0, n = skin.bones.length; j < n; j++) {
    const bone = skin.bones[j],
      bind = skin.inverseBindMatrices[j],
      out = (matrices[j] ||= new Matrix());
    if (bone) Matrix.multiply(bone.transform.worldMatrix, bind, out);
    else out.copyFrom(bind);
  }
  return matrices;
}

function resolveSkinMatrix(
  matrices: Matrix[],
  joints: Float32Array,
  weights: Float32Array,
  vertex: number
): Matrix | null {
  const base = 4 * vertex;
  const w0 = weights[base];
  const w1 = weights[base + 1];
  const w2 = weights[base + 2];
  const w3 = weights[base + 3];
  if (w0 === 1 && w1 === 0 && w2 === 0 && w3 === 0) {
    return matrices[joints[base]];
  }
  const elements = _blend.elements;
  elements.fill(0);
  let weighted = false;
  for (let k = base; k < base + 4; k++) {
    const weight = weights[k];
    if (!weight) continue;
    weighted = true;
    const m = matrices[joints[k]].elements;
    for (let j = 0; j < 16; j++) elements[j] += weight * m[j];
  }
  return weighted ? _blend : null;
}

/** Evaluate world-space particle rest positions into `out` starting at `start` (float index). */
export function computeRestWorldPositions(
  topology: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
  skinMatrices: Matrix[],
  restWorld: Matrix,
  out: Float32Array,
  start = 0
): void {
  const { localPositions, renderMap, joints, weights } = topology;
  const count = localPositions.length / 3;
  const point = _point;
  if (skin && joints && weights) {
    const matrices = updateSkinMatrices(skinMatrices, skin);
    const first = new Int32Array(count).fill(-1);
    for (let v = 0, n = renderMap.length; v < n; v++) {
      const p = renderMap[v];
      if (first[p] === -1) first[p] = v;
    }
    for (let p = 0; p < count; p++) {
      point.copyFromArray(localPositions, p * 3);
      const v = first[p];
      const m = v !== -1 ? resolveSkinMatrix(matrices, joints, weights, v) : null;
      if (m) {
        Vector3.transformToVec3(point, m, point);
      } else {
        Vector3.transformCoordinate(point, restWorld, point);
      }
      point.copyToArray(out, start + p * 3);
    }
  } else {
    for (let i = 0, n = localPositions.length; i < n; i += 3) {
      point.copyFromArray(localPositions, i);
      Vector3.transformCoordinate(point, restWorld, point);
      point.copyToArray(out, start + i);
    }
  }
}

export function writeRestPose(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
  skinMatrices: Matrix[],
  restWorld: Matrix,
  winding: number,
  isProxy: boolean
): void {
  const { words, floats, addresses } = views;
  const localTangents = render.tangents;
  if (isProxy) bindProxy(render, topology, restWorld, winding, words, floats, addresses[ClothSlot.RenderMap] >>> 2);

  computeRestWorldPositions(topology, skin, skinMatrices, restWorld, floats, addresses[ClothSlot.Rest] >>> 2);

  const tanByteAddr = addresses[ClothSlot.RestTangents];
  if (localTangents && tanByteAddr) {
    const point = _point;
    const tanStart = tanByteAddr >>> 2;
    for (let i = 0, n = localTangents.length; i < n; i += 4) {
      point.copyFromArray(localTangents, i);
      Vector3.transformNormal(point, restWorld, point);
      point.normalize().copyToArray(floats, tanStart + i);
      floats[tanStart + i + 3] = localTangents[i + 3] * winding;
    }
  }
}

export function writeTargetConfigs(
  views: ClothMemoryViews,
  targets: number[],
  renderMap: Uint32Array,
  config: ClothTargetSamples
): void {
  const { words, floats, addresses } = views;
  for (let i = 0, p = addresses[ClothSlot.Targets] >>> 2; i < targets.length; i++, p += ClothStride.Target) {
    const v = targets[i];
    words[p] = renderMap[v];
    floats[p + 1] = config.maxDistances?.[v] ?? Infinity;
    floats[p + 2] = config.backstopDistances?.[v] ?? 0;
    floats[p + 3] = config.backstopRadii?.[v] ?? 0;
  }
}

export function samplePins(views: ClothMemoryViews, pins: BoundPin[], snap: boolean): boolean {
  const { words, floats, addresses } = views;
  const point = _point;
  let moved = false;
  for (let i = 0, n = pins.length, offset = addresses[ClothSlot.Pins] >>> 2; i < n; i++, offset += ClothStride.Pin) {
    const pin = pins[i];
    if (snap) {
      words[offset] = pin.particle;
      floats[offset + 1] = pin.weight;
    }
    if (!pin.target.destroyed) {
      Vector3.transformCoordinate(pin.local, pin.target.transform.worldMatrix, point);
      point.copyToArray(floats, offset + 5);
    } else if (snap) {
      const rest = (addresses[ClothSlot.Rest] >>> 2) + pin.particle * 3;
      floats.copyWithin(offset + 5, rest, rest + 3);
    }
    if (snap) floats.copyWithin(offset + 2, offset + 5, offset + 8);
    else if (
      floats[offset + 2] !== floats[offset + 5] ||
      floats[offset + 3] !== floats[offset + 6] ||
      floats[offset + 4] !== floats[offset + 7]
    ) {
      moved = true;
    }
  }
  return moved;
}

export function sampleTargets(
  views: ClothMemoryViews,
  targets: number[],
  topology: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  skinMatrices: Matrix[],
  snap: boolean
): boolean {
  const { joints, weights, normals, renderMap, localPositions } = topology;
  const matrices = updateSkinMatrices(skinMatrices, skin);
  const { floats, addresses } = views;
  const blend = _blend;
  let moved = false;
  for (let i = 0, p = addresses[ClothSlot.Targets] >>> 2; i < targets.length; i++, p += ClothStride.Target) {
    const v = targets[i];
    const me = (resolveSkinMatrix(matrices, joints!, weights!, v) ?? blend).elements;
    const e0 = me[0],
      e1 = me[1],
      e2 = me[2];
    const e4 = me[4],
      e5 = me[5],
      e6 = me[6];
    const e8 = me[8],
      e9 = me[9],
      e10 = me[10];
    const li = 3 * renderMap[v];
    const lx = localPositions[li],
      ly = localPositions[li + 1],
      lz = localPositions[li + 2];
    floats[p + 7] = lx * e0 + ly * e4 + lz * e8 + me[12];
    floats[p + 8] = lx * e1 + ly * e5 + lz * e9 + me[13];
    floats[p + 9] = lx * e2 + ly * e6 + lz * e10 + me[14];
    const backstop = floats[p + 3] > 0;
    if (backstop) {
      const c00 = e5 * e10 - e6 * e9;
      const c10 = e6 * e8 - e4 * e10;
      const c20 = e4 * e9 - e5 * e8;
      const det3 = e0 * c00 + e1 * c10 + e2 * c20;
      const ni = 3 * v;
      const nx = normals![ni],
        ny = normals![ni + 1],
        nz = normals![ni + 2];
      let rx: number, ry: number, rz: number;
      if (det3 !== 0) {
        const c01 = e9 * e2 - e10 * e1;
        const c11 = e10 * e0 - e8 * e2;
        const c21 = e8 * e1 - e9 * e0;
        const c02 = e1 * e6 - e2 * e5;
        const c12 = e2 * e4 - e0 * e6;
        const c22 = e0 * e5 - e1 * e4;
        const sign = det3 < 0 ? -1 : 1;
        rx = (c00 * nx + c01 * ny + c02 * nz) * sign;
        ry = (c10 * nx + c11 * ny + c12 * nz) * sign;
        rz = (c20 * nx + c21 * ny + c22 * nz) * sign;
      } else {
        rx = nx * e0 + ny * e4 + nz * e8;
        ry = nx * e1 + ny * e5 + nz * e9;
        rz = nx * e2 + ny * e6 + nz * e10;
      }
      const len = Math.hypot(rx, ry, rz);
      if (len > 0) {
        const inv = 1 / len;
        floats[p + 13] = rx * inv;
        floats[p + 14] = ry * inv;
        floats[p + 15] = rz * inv;
      } else {
        floats[p + 13] = 0;
        floats[p + 14] = 0;
        floats[p + 15] = 0;
      }
    }
    if (snap) {
      floats[p + 4] = floats[p + 7];
      floats[p + 5] = floats[p + 8];
      floats[p + 6] = floats[p + 9];
      if (backstop) {
        floats[p + 10] = floats[p + 13];
        floats[p + 11] = floats[p + 14];
        floats[p + 12] = floats[p + 15];
      }
    } else if (
      floats[p + 4] !== floats[p + 7] ||
      floats[p + 5] !== floats[p + 8] ||
      floats[p + 6] !== floats[p + 9] ||
      (backstop &&
        (floats[p + 10] !== floats[p + 13] || floats[p + 11] !== floats[p + 14] || floats[p + 12] !== floats[p + 15]))
    ) {
      moved = true;
    }
  }
  return moved;
}

export function sampleReferencePose(views: ClothMemoryViews, ref: Entity, sameReference: boolean): boolean {
  const { floats, addresses } = views;
  const p = (addresses[ClothSlot.Params] >>> 2) + ClothStride.ParamsRefOffset;
  ref.transform.worldPosition.copyToArray(floats, p + 7);
  ref.transform.worldRotationQuaternion.copyToArray(floats, p + 10);
  if (!sameReference) {
    floats.copyWithin(p, p + 7, p + 14);
    return false;
  }
  for (let i = 0; i < 7; i++) if (floats[p + i] !== floats[p + 7 + i]) return true;
  return false;
}

let _wasmViews: ClothMemoryViews | null = null;

function writeWasmColliderSlot(
  index: number,
  kind: number,
  friction: number,
  snapped: boolean,
  shape: ColliderShape | null,
  collider: ClothCollider | null
): void {
  const { words, floats, addresses } = _wasmViews!;
  const p = (addresses[ClothSlot.Colliders] >>> 2) + index * ClothStride.Collider;
  if (shape) {
    words[p] = writePhysicsShape(shape, floats, p + 12);
    floats[p + 1] = friction;
  } else {
    words[p] = kind;
    floats[p + 1] = friction;
    collider!._writePose(floats, p + 12);
  }
  if (snapped) floats.copyWithin(p + 2, p + 12, p + 22);
}

function writeWasmZoneSlot(index: number, zone: ClothWindZone): void {
  const { addresses, floats, words } = _wasmViews!;
  const p = (addresses[ClothSlot.Zones] >>> 2) + ClothStride.Zone * index;
  words[p] = zone.mode;
  zone._write(floats, p);
}

export function writeColliders(
  views: ClothMemoryViews,
  owners: readonly SceneCollider[],
  scene: Scene,
  colliderOwners: SceneCollider[],
  colliderShapes: (ColliderShape | null)[]
): number {
  _wasmViews = views;
  try {
    return collectActiveColliders(owners, scene, colliderOwners, colliderShapes, writeWasmColliderSlot);
  } finally {
    _wasmViews = null;
  }
}

export function writeZones(views: ClothMemoryViews, windZones: readonly ClothWindZone[], scene: Scene): number {
  _wasmViews = views;
  try {
    return collectActiveZones(windZones, scene, writeWasmZoneSlot);
  } finally {
    _wasmViews = null;
  }
}

export function writeParams(views: ClothMemoryViews, params: ClothParamsSource, hasReference: boolean): void {
  if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const { floats, addresses } = views;
  const base = addresses[ClothSlot.Params] >>> 2;
  params.gravity.copyToArray(floats, base);
  params.windVelocity.copyToArray(floats, base + 3);
  floats[base + 6] = params.turbulence;
  floats[base + 7] = params.drag;
  floats[base + 8] = params.lift;
  floats[base + 9] = params.damping;
  floats[base + 10] = params.surfaceDensity;
  floats[base + 11] = params.stretchCompliance;
  floats[base + 12] = params.bendCompliance;
  floats[base + 13] = params.tetherSlack;
  floats[base + 14] = params.collisionMargin;
  floats[base + 15] = params.solverFrequency;
  floats[base + 16] = hasReference ? params.inertiaScale : 1;
}

export function advanceHistory(
  views: ClothMemoryViews,
  hasReference: boolean,
  pinCount: number,
  targetCount: number,
  colliderCount: number,
  t: number
): void {
  const { floats, addresses } = views;
  if (t === 1) {
    if (hasReference) {
      const p = (addresses[ClothSlot.Params] >>> 2) + ClothStride.ParamsRefOffset;
      for (let j = 0; j < 7; j++) floats[p + j] = floats[p + 7 + j];
    }
    for (let i = 0, p = (addresses[ClothSlot.Pins] >>> 2) + 2; i < pinCount; i++, p += ClothStride.Pin) {
      floats[p] = floats[p + 3];
      floats[p + 1] = floats[p + 4];
      floats[p + 2] = floats[p + 5];
    }
    for (let i = 0, p = (addresses[ClothSlot.Targets] >>> 2) + 4; i < targetCount; i++, p += ClothStride.Target) {
      floats[p] = floats[p + 3];
      floats[p + 1] = floats[p + 4];
      floats[p + 2] = floats[p + 5];
      floats[p + 6] = floats[p + 9];
      floats[p + 7] = floats[p + 10];
      floats[p + 8] = floats[p + 11];
    }
    for (let i = 0, p = (addresses[ClothSlot.Colliders] >>> 2) + 2; i < colliderCount; i++, p += ClothStride.Collider) {
      for (let j = 0; j < 10; j++) floats[p + j] = floats[p + 10 + j];
    }
    return;
  }
  const q0 = _q0;
  const q1 = _q1;
  if (hasReference) {
    const p = (addresses[ClothSlot.Params] >>> 2) + ClothStride.ParamsRefOffset;
    for (let j = 0; j < 3; j++) floats[p + j] += (floats[p + 7 + j] - floats[p + j]) * t;
    q0.copyFromArray(floats, p + 3);
    q1.copyFromArray(floats, p + 10);
    Quaternion.slerp(q0, q1, t, q0);
    q0.copyToArray(floats, p + 3);
  }
  for (let i = 0, p = (addresses[ClothSlot.Pins] >>> 2) + 2; i < pinCount; i++, p += ClothStride.Pin) {
    for (let j = 0; j < 3; j++) floats[p + j] += (floats[p + 3 + j] - floats[p + j]) * t;
  }
  for (let i = 0, p = (addresses[ClothSlot.Targets] >>> 2) + 4; i < targetCount; i++, p += ClothStride.Target) {
    for (let j = 0; j < 3; j++) {
      floats[p + j] += (floats[p + 3 + j] - floats[p + j]) * t;
      floats[p + 6 + j] += (floats[p + 9 + j] - floats[p + 6 + j]) * t;
    }
  }
  for (let i = 0, p = (addresses[ClothSlot.Colliders] >>> 2) + 2; i < colliderCount; i++, p += ClothStride.Collider) {
    for (let j = 0; j < 3; j++) {
      floats[p + j] += (floats[p + 10 + j] - floats[p + j]) * t;
      floats[p + 7 + j] += (floats[p + 17 + j] - floats[p + 7 + j]) * t;
    }
    q0.copyFromArray(floats, p + 3);
    q1.copyFromArray(floats, p + 13);
    Quaternion.slerp(q0, q1, t, q0);
    q0.copyToArray(floats, p + 3);
  }
}
