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
  SetDataOptions,
  SkinnedMeshRenderer,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine";
import type { Cloth } from "./Cloth";
import {
  BoundPin,
  ClothTargetSamples,
  advanceHistory,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeParams,
  writeRestPose,
  writeSimFrame,
  writeTargetConfigs,
  writeTopologyBuffers
} from "./ClothAbi";
import * as A from "./ClothAbiLayout";
import {
  SceneCollider,
  applyCouplingFeedback,
  measureColliderAux,
  writeColliders,
  writeZones
} from "./ClothColliderSync";
import {
  DecomposedRest,
  PreparedSurface,
  SharedFabricEntry,
  acquireSharedFabric,
  bakeSlotTethers,
  buildTargetList,
  computeActiveRestArea,
  decomposeSurfaceRest,
  hasCustomInertia,
  releaseFabric,
  resolveFrameEntity
} from "./ClothFabric";
import {
  ClothSimFrame,
  ClothSimulationSpace,
  createSimFrame,
  entityToSimMatrix64,
  lerpSimFrame,
  sampleSimFrame,
  simFramesEqual
} from "./ClothFrame";
import { ClothMemory, ClothRuntime } from "./ClothRuntime";
import { ClothTopology } from "./TopologyBaker";

export type ClothSkinnedConstraints = ClothTargetSamples;

const _inverse = new Matrix();
const _auxCaps = new Int32Array(A.SLOT_COUNT);

function buildOutputPrimitive(
  engine: Engine,
  mesh: ModelMesh,
  buffer: Buffer,
  stride: number,
  hasTangents: boolean
): Primitive {
  const primitive = new Primitive(engine);
  primitive.setVertexBufferBindings(mesh._primitive.vertexBufferBindings);
  primitive.setIndexBufferBinding(mesh._primitive.indexBufferBinding);
  const stream = primitive.vertexBufferBindings.length;
  primitive.setVertexBufferBinding(stream, new VertexBufferBinding(buffer, stride * 4));
  for (let i = 0, els = mesh.vertexElements, n = els.length; i < n; i++) {
    const el = els[i];
    if (
      el.attribute !== VertexAttribute.Position &&
      el.attribute !== VertexAttribute.Normal &&
      el.attribute !== VertexAttribute.Tangent
    ) {
      primitive.addVertexElement(el);
    }
  }
  primitive.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
  primitive.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
  if (hasTangents)
    primitive.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));
  return primitive;
}

/** Owns the live WASM cloth handle, shared-fabric lease, GPU output stream, and per-step host state sync. */
export class ClothSession extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderOwners: SceneCollider[] = [];
  restArea = 0;
  wakeRemaining: number | null = 0;
  readonly slotCaps = new Int32Array(A.SLOT_COUNT);
  readonly colSources: (ColliderShape | Entity | null)[] = [];
  readonly colBodies: (DynamicCollider | null)[] = [];
  readonly skinMats: Matrix[] = [];
  targets: number[] = [];
  ref: Entity | null = null;
  inertia = false;
  selfMask = false;
  dynCoupling = false;
  cullFrame = -1;
  winding = 1;
  simFrame: ClothSimFrame | null = null;
  prevFrame: ClothSimFrame | null = null;

  constructor(
    buffer: Buffer,
    readonly owner: Cloth,
    readonly primitive: Primitive,
    readonly memory: ClothMemory,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
    readonly topology: ClothTopology,
    readonly render: ClothTopology,
    readonly localSpace: boolean,
    readonly sharedFabric: SharedFabricEntry | null,
    readonly pinCapacity: number,
    readonly tetherKey: string
  ) {
    super(buffer);
  }

  override restoreContent(): void {
    this.resource.setData(this.memory.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
  }
}

function reserveSlot(s: ClothSession, slot: number, count: number): void {
  if (count <= s.slotCaps[slot]) return;
  ClothRuntime._api.cloth_reserve_slot(s.memory.handle, slot, count);
  s.slotCaps[slot] = count;
}

export function transportIdentity(s: ClothSession, republish: 0 | 1): void {
  ClothRuntime._api.cloth_transport(s.memory.handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, republish);
}

export function resolveRef(s: ClothSession): Entity | null {
  const r = s.renderer,
    ref = s.owner.inertiaReference ?? ((r instanceof SkinnedMeshRenderer && r.skin?.rootBone) || r.entity);
  return ref.destroyed ? null : ref;
}

export function sampleRef(s: ClothSession): boolean {
  const ref = resolveRef(s);
  if (!ref) {
    s.ref = null;
    s.inertia = false;
    return false;
  }
  const active = hasCustomInertia(s.owner),
    continuous = s.ref === ref && s.inertia && active;
  s.ref = ref;
  s.inertia = active;
  return sampleReferencePose(s.memory.views, ref, continuous);
}

export function syncLocalFrame(s: ClothSession): void {
  sampleSimFrame(resolveFrameEntity(s.renderer, s.owner.inertiaReference), s.simFrame!);
  s.prevFrame!.set(s.simFrame!);
  writeSimFrame(s.memory.views, s.simFrame!, s.prevFrame!, true);
}

export function sampleSessionTargets(s: ClothSession, snap: boolean): boolean {
  if (!s.targets.length) return false;
  const skin = (s.renderer as SkinnedMeshRenderer).skin;
  if (!skin) throw new Error("Cloth skinned targets require a skin.");
  return sampleTargets(s.memory.views, s.targets, s.topology, skin, s.skinMats, snap, s.simFrame);
}

export function updateTethers(s: ClothSession): void {
  const { words, floats, addresses } = s.memory.views,
    sources: number[] = [];
  for (let i = 0; i < s.pins.length; i++) if (s.pins[i].weight === 1) sources.push(s.pins[i].particle);
  for (let i = 0; i < s.targets.length; i++) {
    const offset = (addresses[A.SLOT_TARGETS] >>> 2) + A.STRIDE_TARGET * i;
    if (floats[offset + 1] === 0) sources.push(words[offset]);
  }
  bakeSlotTethers(s.memory.views, s.topology, sources);
}

export function configureTargets(s: ClothSession, config: ClothTargetSamples | null, pins: BoundPin[] = s.pins): void {
  const { targets, inactiveSet } = buildTargetList(s.renderer, s.topology, config, pins);
  s.targets = targets;
  if (!targets.length) return;
  reserveSlot(s, A.SLOT_TARGETS, targets.length);
  writeTargetConfigs(s.memory.views, targets, s.topology.renderMap, config, inactiveSet);
}

export function applyPoseInit(
  s: ClothSession,
  decomp: DecomposedRest | null,
  republish: 0 | 1,
  resetShared: boolean
): void {
  const o = s.owner;
  if (s.sharedFabric && decomp) {
    s.winding = decomp.winding;
    if (resetShared) ClothRuntime._api.cloth_reset(s.memory.handle, s.winding);
    if (!decomp.isZeroPos || !decomp.isIdentityRot) {
      const { pos, rot } = decomp;
      ClothRuntime._api.cloth_transport(
        s.memory.handle,
        0,
        0,
        0,
        pos.x,
        pos.y,
        pos.z,
        rot.x,
        rot.y,
        rot.z,
        rot.w,
        republish
      );
    }
  } else {
    const skin = s.renderer instanceof SkinnedMeshRenderer ? s.renderer.skin : null,
      restEntity = skin?.rootBone ?? s.renderer.entity;
    const restWorld = s.simFrame
      ? (entityToSimMatrix64(restEntity, s.simFrame, _inverse.elements), _inverse)
      : restEntity.transform.worldMatrix;
    s.winding = restWorld.determinant() < 0 ? -1 : 1;
    s.restArea = computeActiveRestArea(s.topology, s.renderer);
    writeRestPose(
      s.memory.views,
      s.topology,
      s.render,
      skin,
      s.skinMats,
      restWorld,
      s.winding,
      !!o.proxyMesh,
      s.simFrame
    );
    ClothRuntime._api.cloth_reset(s.memory.handle, s.winding);
  }
  s.ref = null;
  if (s.localSpace) s.inertia = hasCustomInertia(o);
  else sampleRef(s);
  writeParams(s.memory.views, o, s.inertia, s.simFrame);
  s.colliderOwners.length = s.colSources.length = 0;
  sampleSessionTargets(s, true);
  if (!s.sharedFabric) updateTethers(s);
  samplePins(s.memory.views, s.pins, true, o.rigidBodyCoupling, s.simFrame);
}

export function setSessionSelfMask(s: ClothSession, mask: Uint8Array | null): void {
  if (mask === null) {
    if (!s.selfMask) return;
    const addr = s.memory.views.addresses[A.SLOT_SELF_MASK];
    if (addr) s.memory.views.bytes.fill(1, addr, addr + s.topology.localPositions.length / 3);
    s.selfMask = false;
    return;
  }
  reserveSlot(s, A.SLOT_SELF_MASK, mask.length);
  s.memory.views.bytes.set(mask, s.memory.views.addresses[A.SLOT_SELF_MASK]);
  s.selfMask = true;
}

export function createSession(
  owner: Cloth,
  prepared: PreparedSurface,
  pins: BoundPin[],
  constraints: ClothTargetSamples | null,
  selfMask: Uint8Array | null,
  addRef: (p: Primitive, d: number) => void
): ClothSession {
  const { renderer, mesh, topology, render } = prepared,
    api = ClothRuntime._api,
    skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null,
    { localPositions, stretch, bend } = topology,
    { triangles, tangents } = render,
    stride = tangents ? 10 : 6,
    proxyMesh = owner.proxyMesh,
    flags = (tangents ? A.FLAG_TANGENTS : 0) | (proxyMesh ? A.FLAG_PROXY : 0),
    localSpace = owner.simulationSpace === ClothSimulationSpace.Local;
  let localFrame: ClothSimFrame | null = null;
  if (localSpace) sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), (localFrame = createSimFrame()));
  const decomp = !skin ? decomposeSurfaceRest(renderer, localFrame, !!tangents) : null,
    pinCapacity = pins.length > 0 ? localPositions.length / 3 : 0,
    customShear = owner.shearCompliance >= 0 && topology.shearStart < stretch.length / 2;

  let sharedFabric: SharedFabricEntry | null = null,
    tetherKey = "",
    handle = 0,
    primitive: Primitive | undefined,
    buffer: Buffer | undefined;
  try {
    if (decomp) {
      ({ sharedFabric, tetherKey } = acquireSharedFabric(
        api,
        mesh,
        proxyMesh,
        topology,
        render,
        pins,
        decomp,
        owner.weldVertices,
        owner.subMeshIndex,
        customShear,
        flags
      ));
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
      if (customShear && memory.views.addresses[A.SLOT_STATE])
        memory.views.words[(memory.views.addresses[A.SLOT_STATE] >>> 2) + A.STATE_SHEAR_SPLIT] = topology.shearStart;
    }
    buffer = new Buffer(owner.engine, BufferBindFlag.VertexBuffer, mesh.vertexCount * stride * 4, BufferUsage.Dynamic);
    primitive = buildOutputPrimitive(owner.engine, mesh, buffer, stride, !!tangents);
    const s = new ClothSession(
      buffer,
      owner,
      primitive,
      memory,
      renderer,
      mesh,
      topology,
      render,
      localSpace,
      sharedFabric,
      pinCapacity,
      tetherKey
    );
    s.restArea = computeActiveRestArea(topology, renderer);
    s.pins = pins;
    if (localFrame) {
      s.simFrame = localFrame;
      (s.prevFrame = createSimFrame()).set(localFrame);
      writeSimFrame(memory.views, localFrame, s.prevFrame, true);
      if (sharedFabric) transportIdentity(s, 1);
    }
    configureTargets(s, constraints);
    applyPoseInit(s, decomp, 1, false);
    if (selfMask && selfMask.length === localPositions.length / 3) setSessionSelfMask(s, selfMask);
    owner.engine.resourceManager.addContentRestorer(s);
    addRef(primitive, 1);
    return s;
  } catch (error) {
    primitive?.destroy();
    buffer?.destroy();
    if (handle) api.cloth_destroy(handle);
    if (sharedFabric) releaseFabric(sharedFabric);
    throw error;
  }
}

export function publishSession(s: ClothSession): void {
  s.restoreContent();
  const b = s.memory.views.bounds;
  s.bounds.min.copyFromArray(b);
  s.bounds.max.copyFromArray(b, 3);
  s.renderer._setRenderOverride(s.primitive, s.bounds, s.winding < 0);
  s.renderer._markOverrideBoundsDirty();
}

export function stepSession(s: ClothSession, deltaTime: number, canRender: boolean, created: boolean): void {
  const o = s.owner,
    r = s.renderer,
    scene = o.scene!,
    frameCount = o.engine.time.frameCount,
    coupling = o.rigidBodyCoupling;
  if (!canRender) s.cullFrame = -1;
  const culled =
    o.sleepWhenCulled &&
    (r.isCulled || (r._renderFrameCount === undefined && canRender && s.cullFrame !== -1 && s.cullFrame < frameCount));
  if (canRender && s.cullFrame === -1) s.cullFrame = frameCount;

  let simFrame: ClothSimFrame | null = null;
  if (s.localSpace) {
    const frame = (s.simFrame ||= createSimFrame()),
      prev = (s.prevFrame ||= createSimFrame());
    sampleSimFrame(resolveFrameEntity(r, o.inertiaReference), frame);
    s.inertia = hasCustomInertia(o);
    writeSimFrame(s.memory.views, frame, prev, true);
    simFrame = frame;
  }
  const pinsMoved = samplePins(s.memory.views, s.pins, false, coupling, simFrame);
  const targetsMoved = sampleSessionTargets(s, false);
  const refMoved = s.localSpace ? !simFramesEqual(s.prevFrame!, simFrame!) : sampleRef(s);
  const ext = o.externalForce,
    anchorsMoved = pinsMoved || targetsMoved || refMoved || ext.x !== 0 || ext.y !== 0 || ext.z !== 0;

  if (culled && !created && !anchorsMoved && !s.wakeRemaining) {
    if (s.wakeRemaining !== null) {
      transportIdentity(s, 0);
      s.wakeRemaining = null;
      s.colliderOwners.length = s.colSources.length = s.colBodies.length = 0;
    }
    return;
  }

  const { colliderCount, hasDynamicCollider } = measureColliderAux(o.colliders, _auxCaps);
  reserveSlot(s, A.SLOT_COLLIDERS, colliderCount);
  reserveSlot(s, A.SLOT_CONVEX_PLANES, _auxCaps[A.SLOT_CONVEX_PLANES]);
  let hasDynPin = false;
  for (let i = 0; i < s.pins.length; i++) {
    const b = s.pins[i].dynamicBody;
    if (b && !b.destroyed && !b.isKinematic) {
      hasDynPin = true;
      break;
    }
  }
  s.dynCoupling = coupling > 0 && (hasDynamicCollider || hasDynPin);
  if (s.dynCoupling) {
    reserveSlot(s, A.SLOT_COLLIDER_IMPULSES, colliderCount);
    reserveSlot(s, A.SLOT_PIN_IMPULSES, s.pins.length);
  }
  const activeCols = writeColliders(
    s.memory.views,
    o.colliders,
    scene,
    s.colliderOwners,
    s.colSources,
    s.colBodies,
    coupling,
    s.simFrame
  );
  const windZones = o.windZones,
    zoneCount = windZones.length
      ? (reserveSlot(s, A.SLOT_ZONES, windZones.length), writeZones(s.memory.views, windZones, scene, simFrame))
      : 0;
  s.wakeRemaining = Math.max(0, (anchorsMoved ? 1 / o.solverFrequency : (s.wakeRemaining ?? 0)) - deltaTime);
  writeParams(s.memory.views, o, s.inertia, simFrame);
  const consumed = ClothRuntime._api.cloth_step(
    s.memory.handle,
    deltaTime,
    s.pins.length,
    activeCols,
    s.targets.length,
    zoneCount
  );
  if (consumed > 0) {
    if (s.dynCoupling) {
      applyCouplingFeedback(
        s.memory.views,
        deltaTime,
        activeCols,
        s.colBodies,
        s.pins,
        s.restArea * o.surfaceDensity,
        s.simFrame
      );
    }
    advanceHistory(s.memory.views, s.inertia, s.pins.length, s.targets.length, activeCols, consumed);
    publishSession(s);
  } else if (created) publishSession(s);
  if (s.localSpace && s.simFrame && s.prevFrame) {
    if (consumed >= 1 || created) s.prevFrame.set(s.simFrame);
    else if (consumed > 0) lerpSimFrame(s.prevFrame, s.simFrame, consumed, s.prevFrame);
  }
}

export function releaseSession(s: ClothSession, addRef: (p: Primitive, d: number) => void): void {
  s.renderer._setRenderOverride(null, null);
  addRef(s.primitive, -1);
  s.primitive.destroy();
  s.resource.destroy();
  ClothRuntime._api.cloth_destroy(s.memory.handle);
  if (s.sharedFabric) releaseFabric(s.sharedFabric);
}
