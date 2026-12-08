import {
  BoundingBox,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  ColliderShape,
  ContentRestorer,
  DynamicCollider,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  SetDataOptions,
  SkinnedMeshRenderer
} from "@galacean/engine";
import type { Cloth } from "./Cloth";
import {
  BoundPin,
  ClothTargetSamples,
  advanceHistory,
  isActiveDynamicBody,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeParams,
  writeRestPose,
  writeShearSplit,
  writeSimFrame,
  writeTargetConfigs,
  writeTopologyBuffers
} from "./ClothAbi";
import * as AbiLayout from "./ClothAbiLayout";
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
  buildOutputPrimitive,
  buildTargetList,
  computeActiveRestArea,
  decomposeSurfaceRest,
  hasCustomInertia,
  pickInertiaReference,
  releaseFabric,
  resolveFrameEntity,
  updateSlotTethers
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
import { ClothKernel, ClothMemory, ClothRuntime } from "./ClothRuntime";
import type { ClothTopology } from "./TopologyBaker";

export type ClothSkinnedConstraints = ClothTargetSamples;

const _inverse = new Matrix();
const _auxCaps = new Int32Array(AbiLayout.SLOT_COUNT);
const liveSessions = new Set<ClothSession>();

ClothRuntime._onDispose((kernel) => {
  liveSessions.forEach((s) => {
    if (s.memory.memory === kernel.memory) s.owner._invalidateSession(kernel);
  });
});

/** Owns the live WASM cloth handle, shared-fabric lease, GPU output stream, and per-step host state sync. */
export class ClothSession extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderOwners: SceneCollider[] = [];
  restArea = 0;
  wakeRemaining: number | null = 0;
  readonly slotCaps = new Int32Array(AbiLayout.SLOT_COUNT);
  readonly colSources: (ColliderShape | Entity | null)[] = [];
  readonly colBodies: (DynamicCollider | null)[] = [];
  readonly skinMats: Matrix[] = [];
  targets: number[] = [];
  ref: Entity | null = null;
  inertia = false;
  selfMask = false;
  cullFrame = -1;
  winding = 1;
  released = false;
  readonly prevFrame: ClothSimFrame | null;
  readonly renderer: MeshRenderer;
  readonly mesh: ModelMesh;
  readonly topology: ClothTopology;
  readonly render: ClothTopology;
  constructor(
    buffer: Buffer,
    readonly owner: Cloth,
    readonly primitive: Primitive,
    readonly memory: ClothMemory,
    prepared: PreparedSurface,
    readonly simFrame: ClothSimFrame | null,
    readonly sharedFabric: SharedFabricEntry | null,
    readonly pinCapacity: number,
    readonly tetherKey: string
  ) {
    super(buffer);
    this.renderer = prepared.renderer;
    this.mesh = prepared.mesh;
    this.topology = prepared.topology;
    this.render = prepared.render;
    this.prevFrame = simFrame ? createSimFrame() : null;
  }
  override restoreContent(): void {
    uploadSessionVertices(this);
  }
}

function uploadSessionVertices(session: ClothSession): void {
  session.resource.setData(session.memory.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
}

export function clearColliderHistory(session: ClothSession): void {
  session.colliderOwners.length = session.colSources.length = session.colBodies.length = 0;
}

function reserveSlot(session: ClothSession, slot: number, count: number): void {
  if (count <= session.slotCaps[slot]) return;
  ClothRuntime._api.cloth_reserve_slot(session.memory.handle, slot, count);
  session.slotCaps[slot] = count;
}

export function transport(
  session: ClothSession,
  republish: 0 | 1,
  cx = 0,
  cy = 0,
  cz = 0,
  dx = 0,
  dy = 0,
  dz = 0,
  qx = 0,
  qy = 0,
  qz = 0,
  qw = 1
): void {
  ClothRuntime._api.cloth_transport(session.memory.handle, cx, cy, cz, dx, dy, dz, qx, qy, qz, qw, republish);
}

export function resolveRef(session: ClothSession): Entity | null {
  const ref = pickInertiaReference(session.renderer, session.owner.inertiaReference);
  return ref.destroyed ? null : ref;
}

export function sampleRef(session: ClothSession): boolean {
  const ref = resolveRef(session);
  if (!ref) {
    session.ref = null;
    session.inertia = false;
    return false;
  }
  const active = hasCustomInertia(session.owner);
  const continuous = session.ref === ref && session.inertia && active;
  session.ref = ref;
  session.inertia = active;
  return sampleReferencePose(session.memory.views, ref, continuous);
}

export function syncLocalFrame(session: ClothSession): void {
  sampleSimFrame(resolveFrameEntity(session.renderer, session.owner.inertiaReference), session.simFrame!);
  session.prevFrame!.set(session.simFrame!);
  writeSimFrame(session.memory.views, session.simFrame!, session.prevFrame!);
}

export function sampleSessionPins(session: ClothSession, snap: boolean): boolean {
  return samplePins(
    session.memory.views,
    session.pins,
    snap,
    session.owner.rigidBodyCoupling,
    session.simFrame,
    session.renderer.entity,
    session.topology.localPositions
  );
}

export function sampleSessionTargets(session: ClothSession, snap: boolean): boolean {
  if (!session.targets.length) return false;
  const skin = (session.renderer as SkinnedMeshRenderer).skin;
  if (!skin) throw new Error("Cloth skinned targets require a skin.");
  return sampleTargets(
    session.memory.views,
    session.targets,
    session.topology,
    skin,
    session.skinMats,
    snap,
    session.simFrame
  );
}

export function configureTargets(
  session: ClothSession,
  config: ClothTargetSamples | null,
  pins: BoundPin[] = session.pins
): void {
  const { targets, inactiveSet } = buildTargetList(session.renderer, session.topology, config, pins);
  session.targets = targets;
  if (!targets.length) return;
  reserveSlot(session, AbiLayout.SLOT_TARGETS, targets.length);
  writeTargetConfigs(session.memory.views, targets, session.topology.renderMap, config, inactiveSet);
}

export function applyPoseInit(
  session: ClothSession,
  decomp: DecomposedRest | null,
  republish: 0 | 1,
  resetShared: boolean
): void {
  const owner = session.owner;
  if (session.sharedFabric && decomp) {
    session.winding = decomp.winding;
    if (resetShared) ClothRuntime._api.cloth_reset(session.memory.handle, session.winding);
    if (!decomp.isZeroPos || !decomp.isIdentityRot) {
      const { pos, rot } = decomp;
      transport(session, republish, 0, 0, 0, pos.x, pos.y, pos.z, rot.x, rot.y, rot.z, rot.w);
    }
  } else {
    const skin = session.renderer instanceof SkinnedMeshRenderer ? session.renderer.skin : null;
    const restEntity = skin?.rootBone ?? session.renderer.entity;
    let restWorld: Matrix;
    if (session.simFrame) {
      entityToSimMatrix64(restEntity, session.simFrame, _inverse.elements);
      restWorld = _inverse;
    } else restWorld = restEntity.transform.worldMatrix;
    session.winding = restWorld.determinant() < 0 ? -1 : 1;
    session.restArea = computeActiveRestArea(session.topology, session.renderer);
    writeRestPose(
      session.memory.views,
      session.topology,
      session.render,
      skin,
      session.skinMats,
      restWorld,
      session.winding,
      !!owner.proxyMesh,
      session.simFrame
    );
    ClothRuntime._api.cloth_reset(session.memory.handle, session.winding);
  }
  session.ref = null;
  if (session.simFrame) session.inertia = hasCustomInertia(owner);
  else sampleRef(session);
  writeParams(session.memory.views, owner, session.inertia, session.simFrame);
  clearColliderHistory(session);
  sampleSessionTargets(session, true);
  if (!session.sharedFabric)
    updateSlotTethers(session.memory.views, session.topology, session.pins, session.targets.length);
  sampleSessionPins(session, true);
}

export function isSessionSleeping(session: ClothSession): boolean {
  const addr = session.memory.views.addresses[AbiLayout.SLOT_STATE];
  return (
    session.wakeRemaining === null ||
    (addr ? session.memory.views.words[(addr >>> 2) + AbiLayout.STATE_SLEEPING] !== 0 : false)
  );
}

export function wakeSession(session: ClothSession): void {
  if (isSessionSleeping(session) && session.wakeRemaining !== null) transport(session, 0);
  session.wakeRemaining = Math.max(session.wakeRemaining ?? 0, 1 / session.owner.solverFrequency);
}

export function setSessionSelfMask(session: ClothSession, mask: Uint8Array | null): void {
  if (mask === null) {
    if (!session.selfMask) return;
    const addr = session.memory.views.addresses[AbiLayout.SLOT_SELF_MASK];
    if (addr) session.memory.views.bytes.fill(1, addr, addr + session.topology.localPositions.length / 3);
    session.selfMask = false;
    return;
  }
  reserveSlot(session, AbiLayout.SLOT_SELF_MASK, mask.length);
  session.memory.views.bytes.set(mask, session.memory.views.addresses[AbiLayout.SLOT_SELF_MASK]);
  session.selfMask = true;
}

export function setSessionShearSplit(session: ClothSession, customShear: boolean): boolean {
  if (session.sharedFabric) return false;
  writeShearSplit(session.memory.views, session.topology, customShear);
  return true;
}

export function createSession(
  owner: Cloth,
  prepared: PreparedSurface,
  pins: BoundPin[],
  constraints: ClothTargetSamples | null,
  selfMask: Uint8Array | null
): ClothSession {
  const { renderer, mesh, topology, render } = prepared;
  const api = ClothRuntime._api;
  const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
  const pCount = topology.localPositions.length / 3;
  const flags = (render.tangents ? AbiLayout.FLAG_TANGENTS : 0) | (owner.proxyMesh ? AbiLayout.FLAG_PROXY : 0);
  const simFrame = owner.simulationSpace === ClothSimulationSpace.Local ? createSimFrame() : null;
  if (simFrame) sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), simFrame);
  const decomp = !skin ? decomposeSurfaceRest(renderer, simFrame, !!render.tangents) : null;
  const pinCapacity = pins.length > 0 ? pCount : 0;
  const customShear = owner.shearCompliance >= 0 && topology.shearStart < topology.stretch.length / 2;

  let sharedFabric: SharedFabricEntry | null = null;
  let tetherKey = "";
  let handle = 0;
  let primitive: Primitive | undefined;
  let buffer: Buffer | undefined;
  try {
    if (decomp) {
      ({ sharedFabric, tetherKey } = acquireSharedFabric(api, owner, prepared, pins, decomp, customShear, flags));
      handle = api.cloth_create_from_fabric(sharedFabric.handle, pinCapacity);
      if (!handle) throw new Error("Failed to create cloth from cooked fabric.");
    } else {
      handle = api.cloth_create_v2(
        pCount,
        mesh.vertexCount,
        topology.triangles.length / 3,
        render.triangles.length / 3,
        topology.stretch.length / 2,
        topology.bend.length / 2,
        flags
      );
      if (!handle) throw new RangeError("Cloth mesh exceeds WASM solver capacity.");
    }
    const stride = render.tangents ? 10 : 6;
    const memory = new ClothMemory(handle, mesh.vertexCount * stride);
    if (!sharedFabric) {
      writeTopologyBuffers(memory.views, topology, render, !!owner.proxyMesh);
      if (customShear) writeShearSplit(memory.views, topology, true);
    }
    buffer = new Buffer(owner.engine, BufferBindFlag.VertexBuffer, mesh.vertexCount * stride * 4, BufferUsage.Dynamic);
    primitive = buildOutputPrimitive(owner.engine, mesh, buffer, stride, !!render.tangents);
    const session = new ClothSession(
      buffer,
      owner,
      primitive,
      memory,
      prepared,
      simFrame,
      sharedFabric,
      pinCapacity,
      tetherKey
    );
    session.restArea = computeActiveRestArea(topology, renderer);
    session.pins = pins;
    if (simFrame) {
      session.prevFrame!.set(simFrame);
      writeSimFrame(memory.views, simFrame, session.prevFrame!);
      if (sharedFabric) transport(session, 1);
    }
    configureTargets(session, constraints);
    applyPoseInit(session, decomp, 1, false);
    if (selfMask && selfMask.length === pCount) setSessionSelfMask(session, selfMask);
    owner.engine.resourceManager.addContentRestorer(session);
    liveSessions.add(session);
    return session;
  } catch (e) {
    primitive?.destroy();
    buffer?.destroy();
    if (handle) api.cloth_destroy(handle);
    if (sharedFabric) releaseFabric(sharedFabric);
    throw e;
  }
}

export function publishSession(session: ClothSession): void {
  uploadSessionVertices(session);
  const b = session.memory.views.bounds;
  session.bounds.min.copyFromArray(b);
  session.bounds.max.copyFromArray(b, 3);
  session.renderer._setRenderOverride(session.primitive, session.bounds, session.winding < 0);
  session.renderer._markOverrideBoundsDirty();
}

export function stepSession(session: ClothSession, dt: number, canRender: boolean, created: boolean): boolean {
  const owner = session.owner;
  const renderer = session.renderer;
  const scene = owner.scene!;
  const frameCount = owner.engine.time.frameCount;
  const coupling = owner.rigidBodyCoupling;
  if (!canRender) session.cullFrame = -1;
  const culled =
    owner.sleepWhenCulled &&
    (renderer.isCulled ||
      (renderer._renderFrameCount === undefined &&
        canRender &&
        session.cullFrame !== -1 &&
        session.cullFrame < frameCount));
  if (canRender && session.cullFrame === -1) session.cullFrame = frameCount;
  const simFrame = session.simFrame;
  if (simFrame) {
    sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), simFrame);
    session.inertia = hasCustomInertia(owner);
    writeSimFrame(session.memory.views, simFrame, session.prevFrame!);
  }
  const pinsMoved = sampleSessionPins(session, false);
  const targetsMoved = sampleSessionTargets(session, false);
  const refMoved = simFrame ? !simFramesEqual(session.prevFrame!, simFrame) : sampleRef(session);
  const ext = owner.externalForce;
  const anchorsMoved = pinsMoved || targetsMoved || refMoved || ext.x !== 0 || ext.y !== 0 || ext.z !== 0;
  if (culled && !created && !anchorsMoved && !session.wakeRemaining) {
    if (session.wakeRemaining !== null) {
      transport(session, 0);
      session.wakeRemaining = null;
      clearColliderHistory(session);
    }
    return false;
  }

  let dynCoupling = measureColliderAux(owner.colliders, scene, _auxCaps) && coupling > 0;
  const colliderCount = _auxCaps[AbiLayout.SLOT_COLLIDERS];
  reserveSlot(session, AbiLayout.SLOT_COLLIDERS, colliderCount);
  reserveSlot(session, AbiLayout.SLOT_CONVEX_PLANES, _auxCaps[AbiLayout.SLOT_CONVEX_PLANES]);
  if (!dynCoupling && coupling > 0) {
    for (let i = 0; i < session.pins.length; i++) {
      if (isActiveDynamicBody(session.pins[i].dynamicBody)) {
        dynCoupling = true;
        break;
      }
    }
  }
  if (dynCoupling) {
    reserveSlot(session, AbiLayout.SLOT_COLLIDER_IMPULSES, colliderCount);
    reserveSlot(session, AbiLayout.SLOT_PIN_IMPULSES, session.pins.length);
  }
  const activeCols = writeColliders(
    session.memory.views,
    owner.colliders,
    scene,
    session.colliderOwners,
    session.colSources,
    session.colBodies,
    coupling,
    simFrame
  );
  let zoneCount = 0;
  if (owner.windZones.length) {
    reserveSlot(session, AbiLayout.SLOT_ZONES, owner.windZones.length);
    zoneCount = writeZones(session.memory.views, owner.windZones, scene, simFrame);
  }
  session.wakeRemaining = Math.max(0, (anchorsMoved ? 1 / owner.solverFrequency : (session.wakeRemaining ?? 0)) - dt);
  writeParams(session.memory.views, owner, session.inertia, simFrame);
  const consumed = ClothRuntime._api.cloth_step(
    session.memory.handle,
    dt,
    session.pins.length,
    activeCols,
    session.targets.length,
    zoneCount
  );
  if (consumed > 0) {
    const views = session.memory.views;
    if (dynCoupling)
      applyCouplingFeedback(
        views,
        dt,
        activeCols,
        session.colBodies,
        session.pins,
        session.restArea * owner.surfaceDensity,
        simFrame
      );
    advanceHistory(views, session.inertia, session.pins.length, session.targets.length, activeCols, consumed);
    publishSession(session);
  } else if (created) publishSession(session);
  if (simFrame && session.prevFrame) {
    if (consumed >= 1 || created) session.prevFrame.set(simFrame);
    else if (consumed > 0) lerpSimFrame(session.prevFrame, simFrame, consumed, session.prevFrame);
  }
  return consumed > 0;
}

export function releaseSession(session: ClothSession, kernel: ClothKernel | null = ClothRuntime._currentApi): void {
  if (session.released) return;
  session.released = true;
  liveSessions.delete(session);
  session.renderer._setRenderOverride(null, null);
  session.primitive.destroy();
  session.resource.destroy();
  if (kernel && kernel.memory === session.memory.memory) kernel.cloth_destroy(session.memory.handle);
  if (session.sharedFabric) releaseFabric(session.sharedFabric, kernel);
}
