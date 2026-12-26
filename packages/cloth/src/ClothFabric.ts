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
import { BoundPin, ClothTargetSamples, writeRestPositions, writeRestPose, writeTopologyBuffers } from "./ClothAbi";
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
import {
  ClothSimFrame,
  ClothSimulationSpace,
  createSimFrame,
  entityPointToOtherLocal64,
  entityToSimMatrix64,
  sampleSimFrame
} from "./ClothFrame";
import { ClothSurface, ClothTopology, readMeshAttribute } from "./TopologyBaker";

export type ClothSamples = readonly number[] | Float32Array;
export type ClothWeights = ClothSamples | "colorRed" | null;

export interface DecomposedRest {
  winding: number;
  scale: Vector3;
  pos: Vector3;
  rot: Quaternion;
  isZeroPos: boolean;
  isIdentityRot: boolean;
}

export interface PreparedSurface {
  renderer: MeshRenderer;
  mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothSurface;
  pins?: BoundPin[];
}

export interface SharedFabricEntry {
  readonly backend: IClothBackend;
  readonly fabric: IClothFabric;
  readonly key: string;
  readonly scale: Vector3;
  refCount: number;
  readonly topology: ClothSurface;
  readonly render: ClothSurface;
}

const fabricCaches = new WeakMap<IClothBackend, Map<string, SharedFabricEntry>>();

const _inverse = new Matrix();
const _scaleMatrix = new Matrix();
const _decompPos = new Vector3();
const _decompRot = new Quaternion();
const _decompScale = new Vector3();
const _v0 = new Vector3();
const _v1 = new Vector3();
const _v2 = new Vector3();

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
  const sources = rigidPinIds(pins);
  for (let i = 0, off = 0; i < targetCount; i++, off += AbiLayout.STRIDE_TARGET) {
    if (views.targets[off + AbiLayout.TARGET_MAX_DISTANCE] === 0)
      sources.push(views.targetsU32[off + AbiLayout.TARGET_PARTICLE]);
  }
  bakeTethers(topo.rest, topo.stretchEdges, sources, topo.anchors, topo.tetherLengths);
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
  const elements = mesh.vertexElements;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (
      el.attribute !== VertexAttribute.Position &&
      el.attribute !== VertexAttribute.Normal &&
      el.attribute !== VertexAttribute.Tangent
    )
      prim.addVertexElement(el);
  }
  prim.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
  prim.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
  if (hasTan)
    prim.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));
  return prim;
}

export function releaseFabric(entry: SharedFabricEntry): void {
  if (--entry.refCount > 0) return;
  const cache = fabricCaches.get(entry.backend);
  if (cache?.get(entry.key) === entry) cache.delete(entry.key);
  entry.fabric.destroy();
}

// Buffer versions miss layout changes and GPU copies. Compare the decoded inputs only on a cache hit.
function sameSurface(a: ClothSurface, b: ClothSurface): boolean {
  return (
    a.activeTriangleStart === b.activeTriangleStart &&
    a.activeTriangleEnd === b.activeTriangleEnd &&
    sameValues(a.localPositions, b.localPositions) &&
    sameValues(a.triangles, b.triangles) &&
    sameValues(a.renderMap, b.renderMap) &&
    ((a.normalGroups === a.renderMap && b.normalGroups === b.renderMap) ||
      sameValues(a.normalGroups, b.normalGroups)) &&
    sameValues(a.uv, b.uv) &&
    sameValues(a.tangents, b.tangents)
  );
}

function sameValues(a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function acquireSharedFabric(
  backend: IClothBackend,
  owner: Cloth,
  prepared: PreparedSurface,
  pins: BoundPin[],
  scale: Vector3,
  customShear: boolean,
  current?: SharedFabricEntry
): SharedFabricEntry {
  const { topology, render } = prepared;
  const sources = rigidPinIds(pins).sort((a, b) => a - b);
  const { x, y, z } = scale;
  const split = customShear ? topology.shearStart : topology.stretch.length / 2;
  const key = `${prepared.mesh.instanceId}:${owner.proxyMesh?.instanceId}:${owner.subMeshIndex}:${owner.weldVertices}|${split}:${x},${y},${z}:${sources}`;
  if (current?.key === key) return current;
  const hasProxy = !!owner.proxyMesh;
  const cache = fabricCaches.get(backend) ?? fabricCaches.set(backend, new Map()).get(backend)!;
  const existing = cache.get(key);
  if (existing && sameSurface(topology, existing.topology) && (!hasProxy || sameSurface(render, existing.render))) {
    existing.refCount++;
    return existing;
  }
  const winding = x < 0 ? -1 : 1;
  const fabric = backend.createFabric(buildFabricDescriptor(prepared, hasProxy));
  try {
    const topo = fabric.acquireTopology();
    writeTopologyBuffers(topo, topology, render, hasProxy);
    Matrix.scaling(scale, _scaleMatrix);
    writeRestPose(topo, topology, render, null, [], _scaleMatrix, winding, hasProxy);
    bakeTethers(topo.rest, topo.stretchEdges, sources, topo.anchors, topo.tetherLengths);
    fabric.cook(winding, split);
  } catch (e) {
    fabric.destroy();
    throw e;
  }
  const sharedFabric: SharedFabricEntry = {
    backend,
    fabric,
    key,
    topology,
    render,
    scale,
    refCount: 1
  };
  cache.set(key, sharedFabric);
  return sharedFabric;
}

/** A live cloth keeps its cooked rest pose until reset, even while the skeleton animates. */
export function computeActiveRestArea(
  owner: Cloth,
  {
    topology,
    renderer,
    instance,
    sharedFabric
  }: PreparedSurface & { instance?: IClothInstance; sharedFabric?: SharedFabricEntry | null }
): number {
  const { triangles, renderMap, activeTriangleStart, activeTriangleEnd } = topology;
  let p: number[] | Float32Array = topology.localPositions;
  let m: Matrix | null = null;
  if (sharedFabric) {
    Matrix.scaling(sharedFabric.scale, _scaleMatrix);
    m = _scaleMatrix;
  } else if (instance) {
    p = instance.acquireTopology()!.rest;
  } else if (renderer instanceof SkinnedMeshRenderer && renderer.skin) {
    const skin = renderer.skin;
    const root = skin.rootBone ?? renderer.entity;
    const frame = owner.simulationSpace === ClothSimulationSpace.Local ? createSimFrame() : null;
    if (frame) sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), frame);
    p = new Float32Array(p.length);
    writeRestPositions(p, topology, skin, [], restMatrix(root, frame), frame);
  } else m = renderer.entity.transform.worldMatrix;
  let total = 0;
  for (let t = activeTriangleStart * 3, end = activeTriangleEnd * 3; t < end; t += 3) {
    const a = renderMap[triangles[t]] * 3;
    const b = renderMap[triangles[t + 1]] * 3;
    const c = renderMap[triangles[t + 2]] * 3;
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

function rigidPinIds(pins: readonly BoundPin[]): number[] {
  const sources: number[] = [];
  for (let i = 0; i < pins.length; i++) if (pins[i].weight === 1) sources.push(pins[i].particle);
  return sources;
}

/** Borrowed until the next rest or pin calculation. */
export function restMatrix(entity: Entity, frame: ClothSimFrame | null): Matrix {
  if (!frame) return entity.transform.worldMatrix;
  entityToSimMatrix64(entity, frame, _inverse.elements);
  return _inverse;
}

/** Factors shear-free world matrix into `T * R * diag(sx, sy, sz)` with `det(R) = +1`. */
export function decomposeSurfaceRest(
  renderer: MeshRenderer,
  frame: ClothSimFrame | null,
  hasTan: boolean
): DecomposedRest | null {
  const world = restMatrix(renderer.entity, frame);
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
  return {
    winding,
    scale: new Vector3(Math.fround(sx), Math.fround(ly), Math.fround(lz)),
    pos: _decompPos,
    rot: _decompRot,
    isZeroPos: e[12] === 0 && e[13] === 0 && e[14] === 0,
    isIdentityRot: _decompRot.x === 0 && _decompRot.y === 0 && _decompRot.z === 0
  };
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
  if (!cfg) return;
  const { maxDistances, backstopDistances, backstopRadii } = cfg;
  if (
    (maxDistances && maxDistances.length !== count) ||
    (backstopDistances && backstopDistances.length !== count) ||
    (backstopRadii && backstopRadii.length !== count)
  )
    throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
}

export function resolveClothPins(
  binding: PreparedSurface & { instance?: IClothInstance },
  pins: readonly { vertex: number; weight?: number; target?: Entity; localPosition?: Vector3 }[],
  weights: ClothWeights,
  proxy: ModelMesh | null,
  cache?: Map<Buffer, Uint8Array>
): BoundPin[] {
  const rest = binding.topology;
  const map = rest.renderMap;
  const count = map.length;
  const owner = binding.renderer.entity;
  const vertices = binding.instance && !proxy ? binding.instance.acquireViews().vertices : null;
  const painted =
    weights === "colorRed" ? readMeshAttribute(proxy ?? binding.mesh, VertexAttribute.Color, 1, cache) : weights;
  if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
  if (painted && painted.length !== count)
    throw new Error("Cloth weights must match the simulation mesh vertex count.");
  const active = rest.activeMask;
  const acceptsPin = (particle: number, weight: number) => {
    if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
    return active?.[particle] !== 0;
  };
  const byParticle = new Map<number, BoundPin>();
  const upsert = (particle: number, weight: number, target: Entity, local: Vector3) => {
    const cur = byParticle.get(particle);
    if (!cur) byParticle.set(particle, { particle, weight, target, local });
    else {
      if (cur.target !== target || !Vector3.equals(cur.local, local))
        throw new Error("Conflicting cloth pin targets on the same welded particle.");
      cur.weight = Math.max(weight, cur.weight);
    }
  };
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i];
    const v = pin.vertex;
    if (!Number.isInteger(v) || v < 0 || v >= count) throw new Error("Cloth pin vertex is outside the mesh.");
    const particle = map[v];
    const weight = pin.weight ?? painted?.[v] ?? 1;
    if (!acceptsPin(particle, weight)) continue;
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
    upsert(particle, weight, target, local);
  }
  if (painted) {
    const explicit = new Set(byParticle.keys());
    for (let i = 0; i < count; i++) {
      const weight = painted[i];
      const particle = map[i];
      if (!acceptsPin(particle, weight) || !weight || explicit.has(particle)) continue;
      upsert(particle, weight, owner, new Vector3().copyFromArray(rest.localPositions, 3 * particle));
    }
  }
  const resolved: BoundPin[] = [];
  byParticle.forEach((pin) => {
    if (pin.weight > 0) resolved.push(pin);
  });
  // Inactive particles follow the skin via buildTargetList or the mesh via rigid pins.
  if (active && !(binding.renderer instanceof SkinnedMeshRenderer && binding.renderer.skin)) {
    for (let p = 0; p < active.length; p++) {
      if (active[p]) continue;
      const local = new Vector3().copyFromArray(rest.localPositions, 3 * p);
      resolved.push({ particle: p, weight: 1, target: owner, local });
    }
  }
  return resolved;
}

export function buildTargetList(
  renderer: MeshRenderer,
  top: ClothTopology,
  cfg: ClothTargetSamples | null,
  pins: readonly BoundPin[],
  fillAll: boolean
): { targets: number[]; constrainedCount: number } {
  const isSkinned = renderer instanceof SkinnedMeshRenderer && !!renderer.skin;
  const activeMask = isSkinned ? top.activeMask : null;
  if (!cfg && !activeMask && !fillAll) return { targets: [], constrainedCount: 0 };
  checkTargetLengths(cfg, top.renderMap.length);
  const first = new Int32Array(top.localPositions.length / 3).fill(-1);
  const pinWeights = new Map<number, number>();
  for (let i = 0; i < pins.length; i++) pinWeights.set(pins[i].particle, pins[i].weight);
  const targets: number[] = [];
  const freeTargets: number[] = [];
  for (let i = 0; i < top.renderMap.length; i++) {
    const id = top.renderMap[i];
    const prev = first[id];
    const isInact = activeMask?.[id] === 0;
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
      const weight = pinWeights.get(id);
      if (weight === undefined && (max !== Infinity || rad > 0)) targets.push(i);
      else if (fillAll && weight !== 1) freeTargets.push(i);
    }
  }
  const constrainedCount = targets.length;
  for (let i = 0; i < freeTargets.length; i++) targets.push(freeTargets[i]);
  if (targets.length) {
    if (!isSkinned || !top.weights || !top.joints)
      throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
    if (cfg?.backstopRadii?.some((r) => r > 0) && !top.normals) throw new Error("Cloth backstops require NORMAL.");
  }
  return { targets, constrainedCount };
}
