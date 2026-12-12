import {
  BoundingBox,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  ColliderShape,
  ContentRestorer,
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
import type { IClothBackend, IClothInstance } from "./ClothBackend";
import { SceneCollider, countColliders, writeColliders } from "./ClothColliderSync";
import {
  DecomposedRest,
  PreparedSurface,
  SharedFabricEntry,
  acquireSharedFabric,
  buildFabricDescriptor,
  buildOutputPrimitive,
  buildTargetList,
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
  sampleSimFrame,
  simFramesEqual
} from "./ClothFrame";
import { ClothRuntime } from "./ClothRuntime";
import type { ClothTopology } from "./TopologyBaker";

export type ClothSkinnedConstraints = ClothTargetSamples;

const _inverse = new Matrix();
const liveSessions = new Set<ClothSession>();

ClothRuntime._onDispose((backend) => {
  liveSessions.forEach((s) => {
    if (s.backend === backend) s.owner._invalidateSession(backend);
  });
});

/** Owns the live backend cloth instance, shared-fabric lease, GPU output stream, and per-step host state sync. */
export class ClothSession extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderOwners: SceneCollider[] = [];
  wakeRemaining: number | null = 0;
  readonly colSources: (ColliderShape | Entity | null)[] = [];
  readonly skinMats: Matrix[] = [];
  targets: number[] = [];
  constrainedTargetCount = 0;
  fullBlendTargets = false;
  targetConfig: ClothTargetSamples | null = null;
  ref: Entity | null = null;
  inertia = false;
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
    readonly ownsBuffer: boolean,
    readonly owner: Cloth,
    readonly primitive: Primitive,
    readonly backend: IClothBackend,
    readonly instance: IClothInstance,
    prepared: PreparedSurface,
    readonly simFrame: ClothSimFrame | null,
    readonly sharedFabric: SharedFabricEntry | null,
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
  if (!session.ownsBuffer) return;
  session.resource.setData(session.instance.acquireViews().vertices, 0, 0, undefined, SetDataOptions.Discard);
}

export function clearColliderHistory(session: ClothSession): void {
  session.colliderOwners.length = session.colSources.length = 0;
}

export function transport(
  session: ClothSession,
  republish: boolean,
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
  session.instance.transport(cx, cy, cz, dx, dy, dz, qx, qy, qz, qw, republish);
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
  return sampleReferencePose(session.instance.acquireViews(), ref, continuous);
}

export function syncLocalFrame(session: ClothSession): void {
  sampleSimFrame(resolveFrameEntity(session.renderer, session.owner.inertiaReference), session.simFrame!);
  session.prevFrame!.set(session.simFrame!);
  writeSimFrame(session.instance.acquireViews(), session.simFrame!, session.prevFrame!);
}

export function sampleSessionPins(session: ClothSession, snap: boolean): boolean {
  return samplePins(
    session.instance.acquireViews(),
    session.pins,
    snap,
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
    session.instance.acquireViews(),
    session.targets,
    session.topology,
    skin,
    session.skinMats,
    snap,
    session.simFrame
  );
}

function wantsFullBlendTargets(session: ClothSession): boolean {
  return (
    session.owner.blendWeight < 1 &&
    session.renderer instanceof SkinnedMeshRenderer &&
    !!session.renderer.skin &&
    !!session.topology.joints &&
    !!session.topology.weights
  );
}

export function configureTargets(
  session: ClothSession,
  config: ClothTargetSamples | null,
  pins: BoundPin[] = session.pins,
  writeFrom = 0
): void {
  session.targetConfig = config;
  const wantFull = wantsFullBlendTargets(session);
  const { targets, constrainedCount, inactiveSet } = buildTargetList(
    session.renderer,
    session.topology,
    config,
    pins,
    wantFull
  );
  session.targets = targets;
  session.constrainedTargetCount = constrainedCount;
  session.fullBlendTargets = wantFull;
  if (!targets.length) return;
  session.instance.reserve("targets", targets.length);
  writeTargetConfigs(
    session.instance.acquireViews(),
    targets,
    session.topology.renderMap,
    config,
    inactiveSet,
    writeFrom,
    constrainedCount
  );
}

export function syncBlendTargets(session: ClothSession): boolean {
  const wantFull = wantsFullBlendTargets(session);
  if (wantFull === session.fullBlendTargets) return false;
  if (wantFull) {
    const prevLen = session.targets.length;
    configureTargets(session, session.targetConfig, session.pins, prevLen);
    return session.targets.length > prevLen;
  }
  session.targets.length = session.constrainedTargetCount;
  session.fullBlendTargets = false;
  return false;
}

export function applyPoseInit(
  session: ClothSession,
  decomp: DecomposedRest | null,
  republish: boolean,
  resetShared: boolean
): void {
  const owner = session.owner;
  if (session.sharedFabric && decomp) {
    session.winding = decomp.winding;
    if (resetShared) session.instance.reset(session.winding);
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
    writeRestPose(
      session.instance.acquireTopology()!,
      session.topology,
      session.render,
      skin,
      session.skinMats,
      restWorld,
      session.winding,
      !!owner.proxyMesh,
      session.simFrame
    );
    session.instance.reset(session.winding);
  }
  session.ref = null;
  if (session.simFrame) session.inertia = hasCustomInertia(owner);
  else sampleRef(session);
  writeParams(session.instance.acquireViews(), owner, session.inertia, session.simFrame);
  clearColliderHistory(session);
  sampleSessionTargets(session, true);
  if (!session.sharedFabric)
    updateSlotTethers(
      session.instance.acquireTopology()!,
      session.instance.acquireViews(),
      session.pins,
      session.targets.length
    );
  sampleSessionPins(session, true);
}

export function isSessionSleeping(session: ClothSession): boolean {
  const state = session.instance.acquireViews().stateU32;
  return session.wakeRemaining === null || (state.length ? state[AbiLayout.STATE_SLEEPING] !== 0 : false);
}

export function wakeSession(session: ClothSession): void {
  if (isSessionSleeping(session) && session.wakeRemaining !== null) transport(session, false);
  session.wakeRemaining = Math.max(session.wakeRemaining ?? 0, 1 / session.owner.solverFrequency);
}

export function setSessionShearSplit(session: ClothSession, customShear: boolean): boolean {
  if (session.sharedFabric) return false;
  writeShearSplit(session.instance.acquireViews(), session.topology, customShear);
  return true;
}

export function createSession(
  owner: Cloth,
  prepared: PreparedSurface,
  pins: BoundPin[],
  constraints: ClothTargetSamples | null
): ClothSession {
  const { renderer, mesh, topology, render } = prepared;
  const backend = ClothRuntime._requireBackend;
  const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
  const desc = buildFabricDescriptor(prepared, !!owner.proxyMesh);
  const simFrame = owner.simulationSpace === ClothSimulationSpace.Local ? createSimFrame() : null;
  if (simFrame) sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), simFrame);
  const decomp = !skin ? decomposeSurfaceRest(renderer, simFrame, desc.hasTangents) : null;
  const customShear = owner.shearCompliance >= 0 && topology.shearStart < topology.stretch.length / 2;

  let sharedFabric: SharedFabricEntry | null = null;
  let tetherKey = "";
  let instance: IClothInstance | undefined;
  let primitive: Primitive | undefined;
  let buffer: Buffer | undefined;
  let ownsBuffer = false;
  try {
    if (decomp) {
      ({ sharedFabric, tetherKey } = acquireSharedFabric(backend, owner, prepared, desc, pins, decomp, customShear));
      instance = backend.createInstanceFromFabric(sharedFabric.fabric, pins.length);
    } else {
      instance = backend.createInstance(desc);
      if (pins.length) instance.reserve("pins", pins.length);
      writeTopologyBuffers(instance.acquireTopology()!, topology, render, desc.hasProxy);
      if (customShear) writeShearSplit(instance.acquireViews(), topology, true);
    }
    const stride = desc.hasTangents ? 10 : 6;
    if (instance.gpuVertexBuffer) {
      buffer = instance.gpuVertexBuffer;
    } else {
      buffer = new Buffer(
        owner.engine,
        BufferBindFlag.VertexBuffer,
        mesh.vertexCount * stride * 4,
        BufferUsage.Dynamic
      );
      ownsBuffer = true;
    }
    primitive = buildOutputPrimitive(owner.engine, mesh, buffer, stride, desc.hasTangents);
    const session = new ClothSession(
      buffer,
      ownsBuffer,
      owner,
      primitive,
      backend,
      instance,
      prepared,
      simFrame,
      sharedFabric,
      tetherKey
    );
    session.pins = pins;
    if (simFrame) {
      session.prevFrame!.set(simFrame);
      writeSimFrame(instance.acquireViews(), simFrame, session.prevFrame!);
      if (sharedFabric) transport(session, true);
    }
    configureTargets(session, constraints);
    applyPoseInit(session, decomp, true, false);
    if (ownsBuffer) owner.engine.resourceManager.addContentRestorer(session);
    liveSessions.add(session);
    return session;
  } catch (e) {
    primitive?.destroy();
    if (ownsBuffer) buffer?.destroy();
    instance?.destroy();
    if (sharedFabric) releaseFabric(sharedFabric);
    throw e;
  }
}

export function publishSession(session: ClothSession): void {
  uploadSessionVertices(session);
  const b = session.instance.acquireViews().bounds;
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
    writeSimFrame(session.instance.acquireViews(), simFrame, session.prevFrame!);
  }
  const expandedTargets = syncBlendTargets(session);
  const pinsMoved = sampleSessionPins(session, expandedTargets) || expandedTargets;
  const targetsMoved = sampleSessionTargets(session, expandedTargets) || expandedTargets;
  const refMoved = simFrame ? !simFramesEqual(session.prevFrame!, simFrame) : sampleRef(session);
  const ext = owner.externalForce;
  const anchorsMoved = pinsMoved || targetsMoved || refMoved || ext.x !== 0 || ext.y !== 0 || ext.z !== 0;
  if (culled && !created && !anchorsMoved && !session.wakeRemaining) {
    if (session.wakeRemaining !== null) {
      transport(session, false);
      session.wakeRemaining = null;
      clearColliderHistory(session);
    }
    return false;
  }

  const colliderCount = countColliders(owner.colliders, scene);
  session.instance.reserve("colliders", colliderCount);
  const preViews = session.instance.acquireViews();
  const activeCols = writeColliders(
    preViews,
    owner.colliders,
    scene,
    session.colliderOwners,
    session.colSources,
    simFrame,
    refMoved ? session.prevFrame : null
  );
  session.wakeRemaining = Math.max(0, (anchorsMoved ? 1 / owner.solverFrequency : (session.wakeRemaining ?? 0)) - dt);
  writeParams(preViews, owner, session.inertia, simFrame);
  const consumed = session.instance.step(dt, session.pins.length, activeCols, session.targets.length);
  if (consumed > 0) {
    const postViews = session.instance.acquireViews();
    advanceHistory(
      postViews,
      session.inertia,
      session.pins.length,
      session.targets.length,
      activeCols,
      consumed,
      session.prevFrame,
      simFrame
    );
    publishSession(session);
  } else if (created) {
    if (simFrame) session.prevFrame!.set(simFrame);
    publishSession(session);
  }
  return consumed > 0;
}

export function releaseSession(
  session: ClothSession,
  activeBackend: IClothBackend | null = ClothRuntime.backend
): void {
  if (session.released) return;
  session.released = true;
  liveSessions.delete(session);
  session.renderer._setRenderOverride(null, null);
  session.primitive.destroy();
  if (session.ownsBuffer) session.resource.destroy();
  if (activeBackend === session.backend) session.instance.destroy();
  if (session.sharedFabric) releaseFabric(session.sharedFabric, activeBackend);
}
