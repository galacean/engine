import {
  BoundingBox,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  ColliderShape,
  ContentRestorer,
  DynamicCollider,
  Engine,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Quaternion,
  Scene,
  SetDataOptions,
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
  ClothParamsOffset,
  ClothParamsSource,
  ClothSlot,
  ClothStateOffset,
  ClothStride,
  ClothTargetSamples,
  SceneCollider,
  advanceHistory,
  applyCouplingFeedback,
  measureColliderAux,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeColliders,
  writeParams,
  writeRestPose,
  writeSimFrame,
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
  lerpSimFrame,
  sampleSimFrame,
  simFramesEqual,
  worldDirToSim,
  worldMatrix64ToSimMatrix,
  worldPointToSim
} from "./ClothFrame";
import { ClothKernel, ClothMemory, ClothRuntime } from "./ClothRuntime";
import type { ClothStepOwner } from "./ClothScheduler";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bakeTethers } from "./TopologyBaker";

export interface ClothPinInput {
  vertex: number;
  weight?: number;
  target?: Entity;
  localPosition?: Vector3;
}

export type ClothSamples = readonly number[] | Float32Array;
export type ClothSkinnedConstraints = ClothTargetSamples;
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

export interface ClothSessionCreateOptions {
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
const _auxCaps = new Int32Array(ClothSlot.Count);
const _tpPos = new Vector3();
const _tpRot = new Quaternion();
const _tpDelta = new Quaternion();
const _cmdVec = new Vector3();
const _cmdDir = new Float32Array(3);

function f32Bits(value: number): number {
  _f32[0] = value;
  return _u32[0];
}

function getMeshId(mesh: ModelMesh): number {
  let id = meshIds.get(mesh);
  if (id === undefined) {
    id = nextMeshId++;
    meshIds.set(mesh, id);
  }
  return id;
}

function getFabricCache(kernel: ClothKernel): Map<string, SharedFabricEntry> {
  let cache = fabricCaches.get(kernel.memory);
  if (!cache) {
    cache = new Map();
    fabricCaches.set(kernel.memory, cache);
  }
  return cache;
}

function retainFabric(entry: SharedFabricEntry): SharedFabricEntry {
  entry.refCount++;
  return entry;
}

function releaseFabric(entry: SharedFabricEntry): void {
  if (--entry.refCount > 0) return;
  const cache = fabricCaches.get(entry.kernel.memory);
  if (cache?.get(entry.key) === entry) cache.delete(entry.key);
  entry.kernel.cloth_fabric_destroy(entry.handle);
}

export function computeActiveRestArea(topology: ClothTopology, renderer: MeshRenderer | null): number {
  const pos = topology.localPositions;
  const tris = topology.triangles;
  const m = renderer?.entity.transform.worldMatrix.elements;
  const ax = m ? Math.hypot(m[0], m[1], m[2]) : 1;
  const ay = m ? Math.hypot(m[4], m[5], m[6]) : 1;
  const az = m ? Math.hypot(m[8], m[9], m[10]) : 1;
  let total = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const i0 = tris[t] * 3;
    const i1 = tris[t + 1] * 3;
    const i2 = tris[t + 2] * 3;
    const e1x = (pos[i1] - pos[i0]) * ax;
    const e1y = (pos[i1 + 1] - pos[i0 + 1]) * ay;
    const e1z = (pos[i1 + 2] - pos[i0 + 2]) * az;
    const e2x = (pos[i2] - pos[i0]) * ax;
    const e2y = (pos[i2 + 1] - pos[i0 + 1]) * ay;
    const e2z = (pos[i2 + 2] - pos[i0 + 2]) * az;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    total += 0.5 * Math.hypot(cx, cy, cz);
  }
  return total;
}

export function sortedRigidPinIds(pins: readonly BoundPin[]): number[] {
  const sources: number[] = [];
  for (let i = 0; i < pins.length; i++) {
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
  if (hasTangents && (Math.abs(qx) >= 1e-6 || Math.abs(qy) >= 1e-6 || Math.abs(qz) >= 1e-6)) return null;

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

function decomposeSurfaceRest(renderer: MeshRenderer, frame: ClothSimFrame | null, hasTangents: boolean) {
  if (frame) {
    worldMatrix64ToSimMatrix(renderer.entity, frame, _inverse);
    return decomposeRestTransform(_inverse, hasTangents);
  }
  return decomposeRestTransform(renderer.entity.transform.worldMatrix, hasTangents);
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
    for (let i = 0, n = Math.min(count, mask.length); i < n; i++) packed[i] = mask[i] ? 1 : 0;
  }
  return packed;
}

export function resolveFrameEntity(renderer: MeshRenderer, inertiaReference: Entity | null): Entity {
  const ref =
    inertiaReference ?? ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
  return ref.destroyed ? renderer.entity : ref;
}

function hasCustomInertia(params: ClothParamsSource): boolean {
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
  pins: readonly ClothPinInput[],
  weights: ClothWeights,
  hasProxy: boolean
): BoundPin[] {
  const rest = binding.topology;
  const map = rest.renderMap;
  const count = map.length;
  const owner = binding.renderer.entity;
  const vertices = binding instanceof ClothSession && !hasProxy ? binding.memory.views.vertices : null;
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

/** Owns the live WASM cloth handle, shared-fabric lease, GPU output stream, and per-step host state sync. */
export class ClothSession extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderOwners: SceneCollider[] = [];
  restArea = 0;
  wakeRemaining: number | null = 0;

  private readonly _slotCapacities = new Int32Array(ClothSlot.Count);
  private readonly _colliderSources: (ColliderShape | Entity | null)[] = [];
  private readonly _colliderBodies: (DynamicCollider | null)[] = [];
  private readonly _skinMatrices: Matrix[] = [];
  private _targets: number[] = [];
  private _reference: Entity | null = null;
  private _inertiaActive = false;
  private _hasSelfMask = false;
  private _hasDynamicCoupling = false;
  private _cullObservedFrame = -1;
  private _winding = 1;
  private _simFrame: ClothSimFrame | null = null;
  private _prevSimFrame: ClothSimFrame | null = null;

  private constructor(
    buffer: Buffer,
    readonly owner: ClothStepOwner,
    readonly primitive: Primitive,
    readonly memory: ClothMemory,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
    readonly proxyMesh: ModelMesh | null,
    readonly topology: ClothTopology,
    readonly render: ClothTopology,
    readonly localSpace: boolean,
    readonly sharedFabric: SharedFabricEntry | null,
    readonly pinCapacity: number,
    readonly tetherKey: string
  ) {
    super(buffer);
  }

  static create(options: ClothSessionCreateOptions): ClothSession {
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
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const { localPositions, stretch, bend } = topology;
    const { triangles, tangents } = render;
    const stride = tangents ? 10 : 6;
    const flags = (tangents ? ClothFlags.Tangents : 0) | (proxyMesh ? ClothFlags.Proxy : 0);
    const localSpace = simulationSpace === ClothSimulationSpace.Local;
    let localFrame: ClothSimFrame | null = null;
    if (localSpace) {
      localFrame = createSimFrame();
      sampleSimFrame(resolveFrameEntity(renderer, inertiaReference), localFrame);
    }
    const decomp = !skin ? decomposeSurfaceRest(renderer, localFrame, !!tangents) : null;
    const pinCapacity = pins.length > 0 ? localPositions.length / 3 : 0;
    const customShear = params.shearCompliance >= 0 && topology.shearStart < stretch.length / 2;

    let sharedFabric: SharedFabricEntry | null = null;
    let tetherKey = "";
    let handle = 0;
    let primitive: Primitive | undefined;
    let buffer: Buffer | undefined;
    try {
      if (decomp) {
        const sources = sortedRigidPinIds(pins);
        tetherKey = sources.join(",");
        const simMesh = proxyMesh ?? mesh;
        const key = `${getMeshId(simMesh)}:${getMeshId(mesh)}:${weldVertices ? 1 : 0}:${subMeshIndex}:${customShear ? topology.shearStart : -1}:${mesh.vertexCount}:${localPositions.length}:${triangles.length}:${flags}:${decomp.scaleKey}:${tetherKey}`;
        const cache = getFabricCache(api);
        const existing = cache.get(key);
        if (existing) {
          sharedFabric = retainFabric(existing);
        } else {
          const fabricHandle = api.cloth_fabric_create(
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
            if (customShear && addresses[ClothSlot.State]) {
              words[(addresses[ClothSlot.State] >>> 2) + ClothStateOffset.ShearSplit] = topology.shearStart;
            }
            api.cloth_fabric_cook(fabricHandle, decomp.winding);
          } catch (error) {
            api.cloth_fabric_destroy(fabricHandle);
            throw error;
          }
          sharedFabric = {
            kernel: api,
            key,
            handle: fabricHandle,
            winding: decomp.winding,
            scaleKey: decomp.scaleKey,
            refCount: 1
          };
          cache.set(key, sharedFabric);
        }
        handle = api.cloth_create_from_fabric(sharedFabric.handle, pinCapacity);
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
      }

      const memory = new ClothMemory(handle, mesh.vertexCount * stride);
      if (!sharedFabric) {
        writeTopologyBuffers(memory.views, topology, render, !!proxyMesh);
        if (customShear && memory.views.addresses[ClothSlot.State]) {
          memory.views.words[(memory.views.addresses[ClothSlot.State] >>> 2) + ClothStateOffset.ShearSplit] =
            topology.shearStart;
        }
      }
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
        ) {
          primitive.addVertexElement(element);
        }
      }
      primitive.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
      primitive.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
      if (tangents) {
        primitive.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));
      }

      const session = new ClothSession(
        buffer,
        owner,
        primitive,
        memory,
        renderer,
        mesh,
        proxyMesh,
        topology,
        render,
        localSpace,
        sharedFabric,
        pinCapacity,
        tetherKey
      );
      session.restArea = computeActiveRestArea(topology, renderer);
      session.pins = pins;
      if (localFrame) {
        session._simFrame = localFrame;
        session._prevSimFrame = createSimFrame();
        copySimFrame(session._prevSimFrame, localFrame);
        writeSimFrame(memory.views, localFrame, session._prevSimFrame, true);
        if (sharedFabric) api.cloth_transport(handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1);
      }
      session._configureTargets(constraints);
      if (sharedFabric && decomp) {
        session._winding = decomp.winding;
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
            decomp.rot.w,
            1
          );
        }
        session._finishReset(params, inertiaReference);
      } else {
        session._resetRest(params, inertiaReference, !!proxyMesh);
        session._updateTethers();
      }
      samplePins(session.memory.views, session.pins, true, params.rigidBodyCoupling, session._simFrame);
      if (selfMask && selfMask.length === localPositions.length / 3) {
        session.setSelfCollisionMask(selfMask);
      }
      engine.resourceManager.addContentRestorer(session);
      addResourceRef(primitive, 1);
      return session;
    } catch (error) {
      primitive?.destroy();
      buffer?.destroy();
      if (handle) api.cloth_destroy(handle);
      if (sharedFabric) releaseFabric(sharedFabric);
      throw error;
    }
  }

  override restoreContent(): void {
    this.resource.setData(this.memory.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
  }

  publish(): void {
    this.restoreContent();
    const bounds = this.memory.views.bounds;
    this.bounds.min.copyFromArray(bounds);
    this.bounds.max.copyFromArray(bounds, 3);
    this.renderer._setRenderOverride(this.primitive, this.bounds, this._winding < 0);
    this.renderer._markOverrideBoundsDirty();
  }

  isSleeping(): boolean {
    return this.wakeRemaining === null || this._isKernelSleeping();
  }

  wakeUp(frequency: number): void {
    if (this._isKernelSleeping()) {
      ClothRuntime._api.cloth_transport(this.memory.handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0);
    }
    this.wakeRemaining = Math.max(this.wakeRemaining ?? 0, 1 / frequency);
  }

  setShearSplit(customShear: boolean): boolean {
    if (this.sharedFabric) return false;
    const { addresses, words } = this.memory.views;
    const stateAddr = addresses[ClothSlot.State];
    if (stateAddr) {
      words[(stateAddr >>> 2) + ClothStateOffset.ShearSplit] = customShear
        ? this.topology.shearStart
        : this.topology.stretch.length / 2;
    }
    return true;
  }

  applyImpulse(
    impulse: Readonly<Vector3>,
    position: Readonly<Vector3> | undefined,
    radius: number,
    frequency: number
  ): void {
    let ix = impulse.x,
      iy = impulse.y,
      iz = impulse.z;
    let px = position?.x ?? 0,
      py = position?.y ?? 0,
      pz = position?.z ?? 0;
    if (this.localSpace) {
      const frame = this._prevSimFrame ?? this._simFrame;
      if (frame) {
        worldDirToSim(ix, iy, iz, frame, _cmdDir, 0);
        ix = _cmdDir[0];
        iy = _cmdDir[1];
        iz = _cmdDir[2];
        if (position !== undefined && radius >= 0) {
          worldPointToSim(px, py, pz, frame, _cmdVec);
          px = _cmdVec.x;
          py = _cmdVec.y;
          pz = _cmdVec.z;
        }
      }
    }
    ClothRuntime._api.cloth_apply_impulse(this.memory.handle, ix, iy, iz, px, py, pz, radius);
    this.wakeUp(frequency);
  }

  setVertexPosition(index: number, position: Readonly<Vector3>, resetVelocity: boolean, frequency: number): boolean {
    const renderMap = this.topology.renderMap;
    if (!Number.isInteger(index) || index < 0 || index >= renderMap.length) return false;
    let px = position.x,
      py = position.y,
      pz = position.z;
    if (this.localSpace) {
      const frame = this._prevSimFrame ?? this._simFrame;
      if (frame) {
        worldPointToSim(px, py, pz, frame, _cmdVec);
        px = _cmdVec.x;
        py = _cmdVec.y;
        pz = _cmdVec.z;
      }
    }
    const ok = ClothRuntime._api.cloth_set_particle(
      this.memory.handle,
      renderMap[index],
      px,
      py,
      pz,
      resetVelocity ? 1 : 0
    );
    if (!ok) return false;
    this.wakeUp(frequency);
    return true;
  }

  setSelfCollisionMask(mask: Uint8Array | null): void {
    if (mask === null) {
      if (!this._hasSelfMask) return;
      const { addresses, bytes } = this.memory.views;
      const addr = addresses[ClothSlot.SelfMask];
      const count = this.topology.localPositions.length / 3;
      if (addr) bytes.fill(1, addr, addr + count);
      this._hasSelfMask = false;
      return;
    }
    this._reserveSlot(ClothSlot.SelfMask, mask.length);
    const { addresses, bytes } = this.memory.views;
    bytes.set(mask, addresses[ClothSlot.SelfMask]);
    this._hasSelfMask = true;
  }

  configureSkinnedTargets(constraints: ClothSkinnedConstraints | null, coupling: number, frequency: number): void {
    this._configureTargets(constraints);
    this._updateTethers();
    this._sampleTargets(true);
    samplePins(this.memory.views, this.pins, true, coupling, this._simFrame);
    this.wakeRemaining = 1 / frequency;
  }

  updatePins(
    resolved: BoundPin[],
    constraints: ClothSkinnedConstraints | null,
    coupling: number,
    frequency: number
  ): boolean {
    if (this.sharedFabric) {
      const nextTetherKey = sortedRigidPinIds(resolved).join(",");
      if (resolved.length > this.pinCapacity || nextTetherKey !== this.tetherKey) return false;
    }
    this._configureTargets(constraints, resolved);
    this.pins = resolved;
    this._sampleTargets(true);
    if (!this.sharedFabric) this._updateTethers();
    samplePins(this.memory.views, this.pins, true, coupling, this._simFrame);
    this.wakeRemaining = 1 / frequency;
    return true;
  }

  reset(params: ClothParamsSource, inertiaReference: Entity | null, isProxy: boolean): boolean {
    if (this._simFrame && this._prevSimFrame) {
      sampleSimFrame(resolveFrameEntity(this.renderer, inertiaReference), this._simFrame);
      copySimFrame(this._prevSimFrame, this._simFrame);
      writeSimFrame(this.memory.views, this._simFrame, this._prevSimFrame, true);
    }
    if (this.sharedFabric) {
      const skin = this.renderer instanceof SkinnedMeshRenderer ? this.renderer.skin : null;
      const decomp = !skin ? decomposeSurfaceRest(this.renderer, this._simFrame, !!this.render.tangents) : null;
      if (!decomp || decomp.scaleKey !== this.sharedFabric.scaleKey) return false;
      const api = ClothRuntime._api;
      api.cloth_reset(this.memory.handle, this._winding);
      if (!decomp.isZeroPos || !decomp.isIdentityRot) {
        api.cloth_transport(
          this.memory.handle,
          0,
          0,
          0,
          decomp.pos.x,
          decomp.pos.y,
          decomp.pos.z,
          decomp.rot.x,
          decomp.rot.y,
          decomp.rot.z,
          decomp.rot.w,
          0
        );
      }
      this._finishReset(params, inertiaReference);
    } else {
      this._resetRest(params, inertiaReference, isProxy);
      this._updateTethers();
    }
    samplePins(this.memory.views, this.pins, true, params.rigidBodyCoupling, this._simFrame);
    this.wakeRemaining = 1 / params.solverFrequency;
    this.publish();
    return true;
  }

  clearInertia(params: ClothParamsSource, inertiaReference: Entity | null): void {
    ClothRuntime._api.cloth_transport(this.memory.handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0);
    this._reference = null;
    if (this.localSpace && this._simFrame && this._prevSimFrame) {
      sampleSimFrame(resolveFrameEntity(this.renderer, inertiaReference), this._simFrame);
      copySimFrame(this._prevSimFrame, this._simFrame);
      writeSimFrame(this.memory.views, this._simFrame, this._prevSimFrame, true);
      this._inertiaActive = hasCustomInertia(params);
    } else {
      this._sampleReference(params, inertiaReference);
    }
    this._snapMotionSamples(params.rigidBodyCoupling, params.solverFrequency);
  }

  teleport(params: ClothParamsSource, inertiaReference: Entity | null): void {
    if (this.mesh !== this.renderer.mesh) return;
    const api = ClothRuntime._api;
    const handle = this.memory.handle;
    if (this.localSpace && this._simFrame && this._prevSimFrame) {
      sampleSimFrame(resolveFrameEntity(this.renderer, inertiaReference), this._simFrame);
      copySimFrame(this._prevSimFrame, this._simFrame);
      writeSimFrame(this.memory.views, this._simFrame, this._prevSimFrame, true);
      api.cloth_transport(handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1);
      this._inertiaActive = hasCustomInertia(params);
    } else {
      const ref = this._resolveReference(inertiaReference);
      if (ref && this._reference === ref) {
        const views = this.memory.views;
        const { floats, addresses } = views;
        const p = (addresses[ClothSlot.Params] >>> 2) + ClothParamsOffset.CurrentPivot;
        const x = floats[p],
          y = floats[p + 1],
          z = floats[p + 2];
        const dq = _tpDelta.copyFromArray(floats, p + 3).conjugate();
        // Sample at the same precision as the previous pose so an unchanged pose yields identity.
        sampleReferencePose(views, ref, false);
        const position = _tpPos.copyFromArray(floats, p);
        const rotation = _tpRot.copyFromArray(floats, p + 3);
        Quaternion.multiply(rotation, dq, dq);
        if (dq.w < 0) Quaternion.scale(dq, -1, dq);
        dq.normalize();
        api.cloth_transport(handle, x, y, z, position.x - x, position.y - y, position.z - z, dq.x, dq.y, dq.z, dq.w, 1);
        this._inertiaActive = hasCustomInertia(params);
      } else {
        api.cloth_transport(handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0);
        this._reference = null;
        this._sampleReference(params, inertiaReference);
      }
    }
    this._snapMotionSamples(params.rigidBodyCoupling, params.solverFrequency);
    this.publish();
  }

  readVertex(index: number, outPosition: Vector3, outNormal?: Vector3): boolean {
    if (this.mesh !== this.renderer.mesh || !Number.isInteger(index) || index < 0 || index >= this.mesh.vertexCount) {
      return false;
    }
    const vertices = this.memory.views.vertices;
    const offset = index * (this.render.tangents ? 10 : 6);
    outPosition.copyFromArray(vertices, offset);
    outNormal?.copyFromArray(vertices, offset + 3);
    return true;
  }

  readVertices(outPositions: Float32Array, outNormals?: Float32Array): number {
    if (this.mesh !== this.renderer.mesh) return 0;
    const count = this.mesh.vertexCount;
    const needed = count * 3;
    if (outPositions.length < needed || (outNormals !== undefined && outNormals.length < needed)) {
      throw new RangeError("Cloth vertex readback requires three floats per render vertex.");
    }
    const vertices = this.memory.views.vertices;
    const stride = this.render.tangents ? 10 : 6;
    if (outNormals) {
      for (let i = 0, src = 0, dst = 0; i < count; i++, src += stride, dst += 3) {
        outPositions[dst] = vertices[src];
        outPositions[dst + 1] = vertices[src + 1];
        outPositions[dst + 2] = vertices[src + 2];
        outNormals[dst] = vertices[src + 3];
        outNormals[dst + 1] = vertices[src + 4];
        outNormals[dst + 2] = vertices[src + 5];
      }
    } else {
      for (let i = 0, src = 0, dst = 0; i < count; i++, src += stride, dst += 3) {
        outPositions[dst] = vertices[src];
        outPositions[dst + 1] = vertices[src + 1];
        outPositions[dst + 2] = vertices[src + 2];
      }
    }
    return count;
  }

  step(
    params: ClothParamsSource,
    colliders: readonly SceneCollider[],
    windZones: readonly ClothWindZone[],
    scene: Scene,
    frameCount: number,
    deltaTime: number,
    canRender: boolean,
    sleepWhenCulled: boolean,
    created: boolean,
    inertiaReference: Entity | null
  ): void {
    const r = this.renderer;
    if (!canRender) this._cullObservedFrame = -1;
    const neverRenderedCulled =
      r._renderFrameCount === undefined &&
      canRender &&
      this._cullObservedFrame !== -1 &&
      this._cullObservedFrame < frameCount;
    const culled = sleepWhenCulled && (r.isCulled || neverRenderedCulled);
    if (canRender && this._cullObservedFrame === -1) this._cullObservedFrame = frameCount;

    const simFrame = this._syncSimulationFrame(params, inertiaReference);
    const pinsMoved = samplePins(this.memory.views, this.pins, false, params.rigidBodyCoupling, simFrame);
    const targetsMoved = this._sampleTargets(false);
    const referenceMoved = this.localSpace
      ? !simFramesEqual(this._prevSimFrame!, simFrame!)
      : this._sampleReference(params, inertiaReference);
    const ext = params.externalForce;
    const anchorsMoved = pinsMoved || targetsMoved || referenceMoved || ext.x !== 0 || ext.y !== 0 || ext.z !== 0;

    if (culled && !created && !anchorsMoved && !this.wakeRemaining) {
      if (this.wakeRemaining !== null) {
        ClothRuntime._api.cloth_transport(this.memory.handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0);
        this.wakeRemaining = null;
        this.colliderOwners.length = this._colliderSources.length = this._colliderBodies.length = 0;
      }
      return;
    }

    const colliderCount = this._sampleColliders(colliders, scene, params.rigidBodyCoupling);
    const zoneCount = this._sampleZones(windZones, scene);
    this.wakeRemaining = Math.max(
      0,
      (anchorsMoved ? 1 / params.solverFrequency : (this.wakeRemaining ?? 0)) - deltaTime
    );
    writeParams(this.memory.views, params, this._inertiaActive, simFrame);
    const consumed = ClothRuntime._api.cloth_step(
      this.memory.handle,
      deltaTime,
      this.pins.length,
      colliderCount,
      this._targets.length,
      zoneCount
    );
    if (consumed > 0) {
      if (this._hasDynamicCoupling) {
        applyCouplingFeedback(
          this.memory.views,
          deltaTime,
          colliderCount,
          this._colliderBodies,
          this.pins,
          this.restArea * params.surfaceDensity,
          this._simFrame
        );
      }
      advanceHistory(
        this.memory.views,
        this._inertiaActive,
        this.pins.length,
        this._targets.length,
        colliderCount,
        consumed
      );
      this.publish();
    } else if (created) {
      this.publish();
    }
    if (this.localSpace && this._simFrame && this._prevSimFrame) {
      if (consumed >= 1 || created) copySimFrame(this._prevSimFrame, this._simFrame);
      else if (consumed > 0) lerpSimFrame(this._prevSimFrame, this._simFrame, consumed, this._prevSimFrame);
    }
  }

  release(addResourceRef: (primitive: Primitive, delta: number) => void): void {
    this.renderer._setRenderOverride(null, null);
    addResourceRef(this.primitive, -1);
    this.primitive.destroy();
    this.resource.destroy();
    ClothRuntime._api.cloth_destroy(this.memory.handle);
    if (this.sharedFabric) releaseFabric(this.sharedFabric);
  }

  private _isKernelSleeping(): boolean {
    const { addresses, words } = this.memory.views;
    const stateAddr = addresses[ClothSlot.State];
    return stateAddr ? words[(stateAddr >>> 2) + ClothStateOffset.Sleeping] !== 0 : false;
  }

  private _reserveSlot(slot: number, count: number): void {
    if (count <= this._slotCapacities[slot]) return;
    ClothRuntime._api.cloth_reserve_slot(this.memory.handle, slot, count);
    this._slotCapacities[slot] = count;
  }

  private _resolveReference(inertiaReference: Entity | null): Entity | null {
    const r = this.renderer;
    const ref = inertiaReference ?? ((r instanceof SkinnedMeshRenderer && r.skin?.rootBone) || r.entity);
    return ref.destroyed ? null : ref;
  }

  private _sampleReference(params: ClothParamsSource, inertiaReference: Entity | null): boolean {
    const ref = this._resolveReference(inertiaReference);
    if (!ref) {
      this._reference = null;
      this._inertiaActive = false;
      return false;
    }
    const active = hasCustomInertia(params);
    const continuous = this._reference === ref && this._inertiaActive && active;
    this._reference = ref;
    this._inertiaActive = active;
    return sampleReferencePose(this.memory.views, ref, continuous);
  }

  private _syncSimulationFrame(params: ClothParamsSource, inertiaReference: Entity | null): ClothSimFrame | null {
    if (!this.localSpace) return null;
    const frame = (this._simFrame ||= createSimFrame());
    const prev = (this._prevSimFrame ||= createSimFrame());
    sampleSimFrame(resolveFrameEntity(this.renderer, inertiaReference), frame);
    this._inertiaActive = hasCustomInertia(params);
    writeSimFrame(this.memory.views, frame, prev, true);
    return frame;
  }

  private _sampleTargets(snap: boolean): boolean {
    if (!this._targets.length) return false;
    const skin = (this.renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    return sampleTargets(
      this.memory.views,
      this._targets,
      this.topology,
      skin,
      this._skinMatrices,
      snap,
      this._simFrame
    );
  }

  private _snapMotionSamples(coupling: number, solverFrequency: number): void {
    this.colliderOwners.length = this._colliderSources.length = this._colliderBodies.length = 0;
    this._sampleTargets(true);
    samplePins(this.memory.views, this.pins, true, coupling, this._simFrame);
    this.wakeRemaining = 1 / solverFrequency;
  }

  private _updateTethers(): void {
    const { words, floats, addresses } = this.memory.views;
    const count = this.topology.localPositions.length / 3;
    const start = addresses[ClothSlot.StretchEdges] >>> 2;
    const edges = words.subarray(start, start + this.topology.stretch.length);
    const sources: number[] = [];
    for (let i = 0, n = this.pins.length; i < n; i++) {
      if (this.pins[i].weight === 1) sources.push(this.pins[i].particle);
    }
    for (let i = 0; i < this._targets.length; i++) {
      const offset = (addresses[ClothSlot.Targets] >>> 2) + ClothStride.Target * i;
      if (floats[offset + 1] === 0) sources.push(words[offset]);
    }
    const restStart = addresses[ClothSlot.Rest] >>> 2;
    bakeTethers(
      floats.subarray(restStart, restStart + count * 3),
      edges,
      sources,
      words.subarray(addresses[ClothSlot.Anchors] >>> 2, (addresses[ClothSlot.Anchors] >>> 2) + count),
      floats.subarray(addresses[ClothSlot.TetherLengths] >>> 2, (addresses[ClothSlot.TetherLengths] >>> 2) + count)
    );
  }

  private _configureTargets(config: ClothSkinnedConstraints | null, pins: BoundPin[] = this.pins): void {
    const isSkinned = this.renderer instanceof SkinnedMeshRenderer && !!this.renderer.skin;
    const inactiveSet = isSkinned && this.topology.inactiveParticles ? new Set(this.topology.inactiveParticles) : null;
    if (!config && !inactiveSet) {
      this._targets.length = 0;
      return;
    }
    const targets: number[] = [];
    const { renderMap, joints, weights, normals } = this.topology;
    for (const values of [config?.maxDistances, config?.backstopDistances, config?.backstopRadii]) {
      if (values && values.length !== renderMap.length) {
        throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
      }
    }
    const first = new Int32Array(this.topology.localPositions.length / 3).fill(-1);
    const pinned = new Set(pins.map((pin) => pin.particle));
    for (let i = 0; i < renderMap.length; i++) {
      const id = renderMap[i];
      const previous = first[id];
      const isInactive = inactiveSet?.has(id) ?? false;
      const max = isInactive ? 0 : (config?.maxDistances?.[i] ?? Infinity);
      const distance = isInactive ? 0 : (config?.backstopDistances?.[i] ?? 0);
      const radius = isInactive ? 0 : (config?.backstopRadii?.[i] ?? 0);
      if (!(max >= 0) || !Number.isFinite(distance) || !Number.isFinite(radius)) {
        throw new Error(`Invalid cloth constraint at vertex ${i}.`);
      }
      if (previous !== -1) {
        if (
          !isInactive &&
          ((config?.maxDistances?.[previous] ?? Infinity) !== max ||
            (config?.backstopDistances?.[previous] ?? 0) !== distance ||
            (config?.backstopRadii?.[previous] ?? 0) !== radius)
        ) {
          throw new Error(`Conflicting cloth constraints on welded vertices ${previous} and ${i}.`);
        }
      } else {
        first[id] = i;
        if (!pinned.has(id) && (max !== Infinity || radius > 0)) targets.push(i);
      }
    }
    if (!targets.length) {
      this._targets.length = 0;
      return;
    }
    if (!(this.renderer instanceof SkinnedMeshRenderer) || !this.renderer.skin || !weights || !joints) {
      throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
    }
    if (config?.backstopRadii?.some((r) => r > 0) && !normals) throw new Error("Cloth backstops require NORMAL.");
    this._targets = targets;
    this._reserveSlot(ClothSlot.Targets, targets.length);
    writeTargetConfigs(this.memory.views, targets, renderMap, config, inactiveSet);
  }

  private _finishReset(params: ClothParamsSource, inertiaReference: Entity | null): void {
    this._reference = null;
    if (this.localSpace) this._inertiaActive = hasCustomInertia(params);
    else this._sampleReference(params, inertiaReference);
    writeParams(this.memory.views, params, this._inertiaActive, this._simFrame);
    this.colliderOwners.length = this._colliderSources.length = 0;
    this._sampleTargets(true);
  }

  private _resetRest(params: ClothParamsSource, inertiaReference: Entity | null, isProxy: boolean): void {
    const skin = this.renderer instanceof SkinnedMeshRenderer ? this.renderer.skin : null;
    const restEntity = skin?.rootBone ?? this.renderer.entity;
    const restWorld = this._simFrame
      ? (worldMatrix64ToSimMatrix(restEntity, this._simFrame, _inverse), _inverse)
      : restEntity.transform.worldMatrix;
    this._winding = restWorld.determinant() < 0 ? -1 : 1;
    this.restArea = computeActiveRestArea(this.topology, this.renderer);
    writeRestPose(
      this.memory.views,
      this.topology,
      this.render,
      skin,
      this._skinMatrices,
      restWorld,
      this._winding,
      isProxy,
      this._simFrame
    );
    ClothRuntime._api.cloth_reset(this.memory.handle, this._winding);
    this._finishReset(params, inertiaReference);
  }

  private _sampleColliders(owners: readonly SceneCollider[], scene: Scene, coupling: number): number {
    const { colliderCount, hasDynamicCollider } = measureColliderAux(owners, _auxCaps);
    this._reserveSlot(ClothSlot.Colliders, colliderCount);
    this._reserveSlot(ClothSlot.ConvexPlanes, _auxCaps[ClothSlot.ConvexPlanes]);
    let hasDynPin = false;
    for (let i = 0, n = this.pins.length; i < n; i++) {
      const b = this.pins[i].dynamicBody;
      if (b && !b.destroyed && !b.isKinematic) {
        hasDynPin = true;
        break;
      }
    }
    const dynActive = coupling > 0 && (hasDynamicCollider || hasDynPin);
    if (dynActive) {
      this._reserveSlot(ClothSlot.ColliderImpulses, colliderCount);
      this._reserveSlot(ClothSlot.PinImpulses, this.pins.length);
    }
    this._hasDynamicCoupling = dynActive;
    return writeColliders(
      this.memory.views,
      owners,
      scene,
      this.colliderOwners,
      this._colliderSources,
      this._colliderBodies,
      coupling,
      this._simFrame
    );
  }

  private _sampleZones(windZones: readonly ClothWindZone[], scene: Scene): number {
    if (!windZones.length) return 0;
    this._reserveSlot(ClothSlot.Zones, windZones.length);
    return writeZones(this.memory.views, windZones, scene, this._simFrame);
  }
}
