import {
  Buffer,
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
import { BoundPin, ClothTargetSamples, writeRestPose, writeTopologyBuffers } from "./ClothAbi";
import * as AbiLayout from "./ClothAbiLayout";
import type {
  ClothFabricDescriptor,
  ClothStepViews,
  ClothTopologyBuffers,
  IClothBackend,
  IClothFabric,
  IClothInstance
} from "./ClothBackend";
import { bakeTethers } from "./ClothBaking";
import { ClothSimFrame, entityPointToOtherLocal64, entityToSimMatrix64 } from "./ClothFrame";
import { ClothRuntime } from "./ClothRuntime";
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
  readonly backend: IClothBackend;
  readonly fabric: IClothFabric;
  readonly key: string;
  readonly scaleKey: string;
  refCount: number;
  destroyed?: boolean;
}

const fabricCaches = new WeakMap<IClothBackend, Map<string, SharedFabricEntry>>();
const meshIds = new WeakMap<ModelMesh, number>();
let nextMeshId = 1;

ClothRuntime._onDispose((backend) => {
  const cache = fabricCaches.get(backend);
  if (!cache) return;
  cache.forEach((e) => {
    e.destroyed = true;
    e.fabric.destroy();
  });
  cache.clear();
  fabricCaches.delete(backend);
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

export function buildFabricDescriptor(prepared: PreparedSurface, hasProxy: boolean): ClothFabricDescriptor {
  const { mesh, topology, render } = prepared;
  return {
    particleCount: topology.localPositions.length / 3,
    vertexCount: mesh.vertexCount,
    simTriangleCount: topology.triangles.length / 3,
    renderTriangleCount: render.triangles.length / 3,
    stretchEdgeCount: topology.stretch.length / 2,
    bendEdgeCount: topology.bend.length / 2,
    hasTangents: !!render.tangents,
    hasProxy
  };
}

export function updateSlotTethers(
  topo: ClothTopologyBuffers,
  views: ClothStepViews,
  pins: readonly BoundPin[],
  targetCount: number
): void {
  const sources: number[] = [];
  for (const pin of pins) if (pin.weight === 1) sources.push(pin.particle);
  for (let i = 0, off = 0; i < targetCount; i++, off += AbiLayout.STRIDE_TARGET) {
    if (views.targets[off + AbiLayout.TARGET_MAX_DISTANCE] === 0)
      sources.push(views.targetsU32[off + AbiLayout.TARGET_PARTICLE]);
  }
  bakeTethers(topo.rest, topo.stretchEdges, sources, topo.anchors, topo.tetherLengths);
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

export function releaseFabric(entry: SharedFabricEntry, activeBackend = ClothRuntime.backend): void {
  if (--entry.refCount > 0 || entry.destroyed) return;
  entry.destroyed = true;
  const cache = fabricCaches.get(entry.backend);
  if (cache?.get(entry.key) === entry) cache.delete(entry.key);
  if (activeBackend === entry.backend) entry.fabric.destroy();
}

export function acquireSharedFabric(
  backend: IClothBackend,
  owner: Cloth,
  prepared: PreparedSurface,
  desc: ClothFabricDescriptor,
  pins: BoundPin[],
  decomp: DecomposedRest,
  customShear: boolean
): { sharedFabric: SharedFabricEntry; tetherKey: string } {
  const { mesh, topology, render } = prepared;
  const proxyMesh = owner.proxyMesh;
  const sources = sortedRigidPinIds(pins);
  const tetherKey = sources.join(",");
  const { localPositions } = topology;
  const flagBits = (desc.hasTangents ? 1 : 0) | (desc.hasProxy ? 2 : 0);
  const key = `${getMeshId(proxyMesh ?? mesh)}:${getMeshId(mesh)}:${hashPositions(localPositions)}:${owner.weldVertices ? 1 : 0}:${owner.subMeshIndex}:${customShear ? topology.shearStart : -1}:${mesh.vertexCount}:${localPositions.length}:${render.triangles.length}:${flagBits}:${decomp.scaleKey}:${tetherKey}`;
  const cache = fabricCaches.get(backend) ?? fabricCaches.set(backend, new Map()).get(backend)!;
  const existing = cache.get(key);
  if (existing) {
    existing.refCount++;
    return { sharedFabric: existing, tetherKey };
  }
  const fabric = backend.createFabric(desc);
  try {
    const topo = fabric.acquireTopology();
    writeTopologyBuffers(topo, topology, render, desc.hasProxy);
    writeRestPose(topo, topology, render, null, [], decomp.scaleMatrix, decomp.winding, desc.hasProxy);
    bakeTethers(topo.rest, topo.stretchEdges, sources, topo.anchors, topo.tetherLengths);
    fabric.cook(decomp.winding, customShear ? topology.shearStart : undefined);
  } catch (e) {
    fabric.destroy();
    throw e;
  }
  const sharedFabric: SharedFabricEntry = {
    backend,
    fabric,
    key,
    scaleKey: decomp.scaleKey,
    refCount: 1
  };
  cache.set(key, sharedFabric);
  return { sharedFabric, tetherKey };
}

export function computeActiveRestArea({ topology, renderer }: PreparedSurface): number {
  const { localPositions: p, triangles, renderMap, activeTriangleStart, activeTriangleEnd } = topology;
  const m = renderer.entity.transform.worldMatrix;
  let total = 0;
  for (let t = activeTriangleStart * 3, end = activeTriangleEnd * 3; t < end; t += 3) {
    const a = renderMap[triangles[t]] * 3;
    const b = renderMap[triangles[t + 1]] * 3;
    const c = renderMap[triangles[t + 2]] * 3;
    _v0.set(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    _v1.set(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    Vector3.transformNormal(_v0, m, _v0);
    Vector3.transformNormal(_v1, m, _v1);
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
  binding: PreparedSurface & { instance?: IClothInstance },
  pins: readonly { vertex: number; weight?: number; target?: Entity; localPosition?: Vector3 }[],
  weights: ClothWeights,
  hasProxy: boolean
): BoundPin[] {
  const rest = binding.topology;
  const map = rest.renderMap;
  const count = map.length;
  const owner = binding.renderer.entity;
  const vertices = binding.instance && !hasProxy ? binding.instance.acquireViews().vertices : null;
  const painted = weights === "colorRed" ? rest.red : weights;
  if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
  if (painted && painted.length !== count)
    throw new Error("Cloth weights must match the simulation mesh vertex count.");
  const byParticle = new Map<number, BoundPin>();
  const upsert = (particle: number, weight: number, target: Entity, local: Vector3) => {
    if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
    const cur = byParticle.get(particle);
    if (!cur) byParticle.set(particle, { particle, weight, target, local });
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
    upsert(particle, pin.weight ?? painted?.[v] ?? 1, target, local);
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
      upsert(particle, weight, owner, new Vector3().copyFromArray(rest.localPositions, 3 * particle));
    }
  }
  const isSkinned = binding.renderer instanceof SkinnedMeshRenderer && !!binding.renderer.skin;
  if (rest.inactiveParticles && !isSkinned)
    for (const p of rest.inactiveParticles)
      if (!byParticle.has(p)) upsert(p, 1, owner, new Vector3().copyFromArray(rest.localPositions, 3 * p));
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
  pins: readonly BoundPin[],
  includeUnconstrained = false
): { targets: number[]; constrainedCount: number; inactiveSet: Set<number> | null } {
  const isSkinned = renderer instanceof SkinnedMeshRenderer && !!renderer.skin;
  const inactiveSet = isSkinned && top.inactiveParticles ? new Set(top.inactiveParticles) : null;
  const fillAll = includeUnconstrained && isSkinned && !!top.joints && !!top.weights;
  if (!cfg && !inactiveSet && !fillAll) return { targets: [], constrainedCount: 0, inactiveSet: null };
  checkTargetLengths(cfg, top.renderMap.length);
  const first = new Int32Array(top.localPositions.length / 3).fill(-1);
  const pinned = new Set<number>();
  const hardPinned = new Set<number>();
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i];
    pinned.add(pin.particle);
    if (pin.weight >= 1) hardPinned.add(pin.particle);
  }
  const targets: number[] = [];
  const freeTargets: number[] = [];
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
      else if (fillAll && !hardPinned.has(id)) freeTargets.push(i);
    }
  }
  const constrainedCount = targets.length;
  for (let i = 0; i < freeTargets.length; i++) targets.push(freeTargets[i]);
  if (!targets.length) return { targets: [], constrainedCount: 0, inactiveSet };
  if (!(renderer instanceof SkinnedMeshRenderer) || !renderer.skin || !top.weights || !top.joints)
    throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
  if (cfg?.backstopRadii?.some((r) => r > 0) && !top.normals) throw new Error("Cloth backstops require NORMAL.");
  return { targets, constrainedCount, inactiveSet };
}
