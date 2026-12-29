import {
  BoundingBox,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  ColliderShape,
  ContentRestorer,
  Entity,
  Matrix,
  MeshModifyFlags,
  MeshRenderer,
  ModelMesh,
  Primitive,
  SetDataOptions,
  SkinnedMeshRenderer
} from "@galacean/engine";
import type { Cloth, ClothSkinnedConstraints } from "./Cloth";
import {
  type BoundPin,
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
import { bakeTethers } from "./ClothBaking";
import { SceneCollider, countColliders, writeColliders } from "./ClothColliderSync";
import {
  type DecomposedRest,
  type PreparedSurface,
  type SharedFabricEntry,
  acquireSharedFabric,
  buildFabricDescriptor,
  buildOutputPrimitive,
  buildTargetList,
  decomposeSurfaceRest,
  hasCustomInertia,
  pickInertiaReference,
  releaseFabric,
  resolveFrameEntity,
  restMatrix,
  rigidPinIds
} from "./ClothFabric";
import { ClothSimFrame, ClothSimulationSpace, createSimFrame, sampleSimFrame, simFramesEqual } from "./ClothFrame";
import { ClothRuntime, liveSessions } from "./ClothRuntime";
import type { ClothSurface, ClothTopology } from "./TopologyBaker";

/** Owns one renderer's simulation, fabric reference and output stream. */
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
  targetConfig: ClothSkinnedConstraints | null = null;
  ref: Entity | null = null;
  inertia = false;
  cullFrame = -1;
  winding = 1;
  readonly prevFrame: ClothSimFrame | null;
  readonly renderer: MeshRenderer;
  readonly mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothSurface;

  readonly onMeshChanged = (type?: number, buffer?: unknown): void => {
    if (type !== MeshModifyFlags.BufferReleased) return;
    const { primitive, renderer } = this;
    if (renderer._hasRenderOverride(primitive)) renderer._setRenderOverride(null, null);
    if (primitive.indexBufferBinding?.buffer === buffer) primitive.setIndexBufferBinding(null);
    else {
      const bindings = primitive.vertexBufferBindings;
      for (let i = 0; i < bindings.length; i++)
        if (bindings[i]?.buffer === buffer) primitive.setVertexBufferBinding(i, null);
    }
  };

  constructor(
    buffer: Buffer,
    readonly ownsBuffer: boolean,
    readonly owner: Cloth,
    readonly primitive: Primitive,
    readonly backend: IClothBackend,
    readonly instance: IClothInstance,
    prepared: PreparedSurface,
    readonly simFrame: ClothSimFrame | null,
    public sharedFabric: SharedFabricEntry | null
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

export function createSession(
  owner: Cloth,
  prepared: PreparedSurface,
  pins: BoundPin[],
  constraints: ClothSkinnedConstraints | null
): ClothSession {
  const { renderer, mesh, topology, render } = prepared;
  const previous = liveSessions.get(renderer);
  if (previous) {
    if (previous.owner.scene === renderer.scene)
      throw new Error("A MeshRenderer can only be driven by one active Cloth.");
    previous.owner._invalidateSession();
  }
  const backend = ClothRuntime._requireBackend;
  const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
  const hasTangents = !!render.tangents;
  const simFrame = owner.simulationSpace === ClothSimulationSpace.Local ? createSimFrame() : null;
  if (simFrame) sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), simFrame);
  const decomp = !skin ? decomposeSurfaceRest(renderer, simFrame) : null;
  const customShear = owner.shearCompliance >= 0;

  let sharedFabric: SharedFabricEntry | null = null;
  let instance: IClothInstance | undefined;
  let primitive: Primitive | undefined;
  let buffer: Buffer | undefined;
  let ownsBuffer = false;
  try {
    if (decomp) {
      sharedFabric = acquireSharedFabric(backend, owner, prepared, pins, decomp.scale, customShear);
      instance = backend.createInstanceFromFabric(sharedFabric.fabric, pins.length);
    } else {
      const desc = buildFabricDescriptor(prepared, !!owner.proxyMesh);
      instance = backend.createInstance(desc);
      if (pins.length) instance.reserve("pins", pins.length);
      writeTopologyBuffers(instance.acquireTopology()!, topology, render, desc.hasProxy);
      if (customShear) writeShearSplit(instance.acquireViews(), topology, true);
    }
    const stride = hasTangents ? 10 : 6;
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
    primitive = buildOutputPrimitive(owner.engine, mesh, buffer, stride, hasTangents);
    const session = new ClothSession(
      buffer,
      ownsBuffer,
      owner,
      primitive,
      backend,
      instance,
      prepared,
      simFrame,
      sharedFabric
    );
    session.pins = pins;
    if (simFrame) {
      session.prevFrame!.set(simFrame);
      writeSimFrame(instance.acquireViews(), simFrame, session.prevFrame!);
    }
    configureTargets(session, constraints);
    applyPoseInit(session, decomp, false);
    if (ownsBuffer) owner.engine.resourceManager.addContentRestorer(session);
    mesh._updateFlagManager.addListener(session.onMeshChanged);
    return session;
  } catch (e) {
    primitive?.destroy();
    if (ownsBuffer) buffer?.destroy();
    instance?.destroy();
    if (sharedFabric) releaseFabric(sharedFabric);
    throw e;
  }
}

// Constrained vertices come first. Blending only needs new settings for the free vertices appended after them.
export function configureTargets(
  session: ClothSession,
  constraints: ClothSkinnedConstraints | null,
  pins: BoundPin[] = session.pins,
  writeFrom = 0,
  topology = session.topology
): void {
  const { renderer, instance } = session;
  const wantFull = wantsFullBlendTargets(session);
  const { targets, constrainedCount } = buildTargetList(renderer, topology, constraints, pins, wantFull);
  if (targets.length) instance.reserve("targets", targets.length);
  if (pins !== session.pins) {
    if (pins.length) instance.reserve("pins", pins.length);
    if (session.sharedFabric) updateSessionFabric(session, pins, session.owner.shearCompliance >= 0);
    session.pins = pins;
  }
  session.targetConfig = constraints;
  session.targets = targets;
  session.constrainedTargetCount = constrainedCount;
  session.fullBlendTargets = wantFull;
  if (targets.length)
    writeTargetConfigs(instance.acquireViews(), targets, topology, constraints, writeFrom, constrainedCount);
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

function syncBlendTargets(session: ClothSession): boolean {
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

/** Changing baked constraints must not reset the instance's position or velocity. */
export function updateSessionFabric(session: ClothSession, pins: BoundPin[], customShear: boolean): void {
  const current = session.sharedFabric;
  if (!current) {
    writeShearSplit(session.instance.acquireViews(), session.topology, customShear);
    return;
  }
  const next = acquireSharedFabric(session.backend, session.owner, session, pins, current.scale, customShear, current);
  if (next === current) return;
  try {
    session.instance.setFabric(next.fabric);
  } catch (error) {
    releaseFabric(next);
    throw error;
  }
  session.sharedFabric = next;
  releaseFabric(current);
}

export function applyPoseInit(session: ClothSession, decomp: DecomposedRest | null, resetShared: boolean): void {
  const owner = session.owner;
  if (session.sharedFabric && decomp) {
    session.winding = decomp.winding;
    if (resetShared) session.instance.reset(session.winding);
    const { pos, rot } = decomp;
    if (pos.x || pos.y || pos.z || rot.x || rot.y || rot.z) {
      session.instance.transport(0, 0, 0, pos.x, pos.y, pos.z, rot.x, rot.y, rot.z, rot.w, true);
    } else if (session.simFrame && !resetShared) clearVelocity(session, true);
  } else {
    const skin = session.renderer instanceof SkinnedMeshRenderer ? session.renderer.skin : null;
    const topology = session.instance.acquireTopology()!;
    const restWorld = restMatrix(skin?.rootBone ?? session.renderer.entity, session.simFrame);
    session.winding = restWorld.determinant() < 0 ? -1 : 1;
    writeRestPose(
      topology,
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
  if (!session.simFrame) {
    session.ref = null;
    sampleRef(session);
  }
  writeParams(session.instance.acquireViews(), owner, session.inertia, session.simFrame);
  clearColliderHistory(session);
  sampleAnchors(session, "init");
  if (!session.sharedFabric) bakeTethers(session.instance.acquireTopology()!, tetherSources(session));
}

export function tetherSources(session: ClothSession): number[] {
  const sources = rigidPinIds(session.pins);
  const { targets, targetsU32 } = session.instance.acquireViews();
  for (let i = 0, p = 0; i < session.constrainedTargetCount; i++, p += AbiLayout.STRIDE_TARGET) {
    if (targets[p + AbiLayout.TARGET_MAX_DISTANCE] === 0) sources.push(targetsU32[p + AbiLayout.TARGET_PARTICLE]);
  }
  return sources;
}

export function clearColliderHistory(session: ClothSession): void {
  session.colliderOwners.length = session.colSources.length = 0;
}

export function clearVelocity(session: ClothSession, republish = false): void {
  session.instance.transport(0, 0, 0, 0, 0, 0, 0, 0, 0, 1, republish);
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

export function sampleAnchors(session: ClothSession, mode: "init" | "snap" | "step"): boolean {
  const expanded = mode !== "init" && syncBlendTargets(session);
  if (mode !== "step") return samplePose(session, true);
  // Expansion resets the whole pose. Mixing old and new samples stretches vertices on the same bone.
  if (expanded) {
    samplePose(session, true);
    if (!session.simFrame || simFramesEqual(session.prevFrame!, session.simFrame)) return true;
  }
  return samplePose(session, false) || expanded;
}

function samplePose(session: ClothSession, snap: boolean): boolean {
  const { pins, targets, renderer, topology, simFrame, prevFrame, skinMats } = session;
  if (!pins.length && !targets.length) return false;
  const views = session.instance.acquireViews();
  const frame = snap ? prevFrame : simFrame;
  const reference =
    snap && simFrame && !simFramesEqual(prevFrame!, simFrame)
      ? { entity: resolveFrameEntity(renderer, session.owner.inertiaReference), current: simFrame }
      : undefined;
  const moved =
    pins.length > 0 &&
    samplePins(
      views,
      pins,
      snap,
      frame,
      renderer.entity,
      topology.localPositions,
      reference,
      session.sharedFabric?.grid?.renderMap
    );
  if (!targets.length) return moved;
  const skin = (renderer as SkinnedMeshRenderer).skin;
  if (!skin) throw new Error("Cloth skinned targets require a skin.");
  return sampleTargets(views, targets, topology, skin, skinMats, snap, frame, reference) || moved;
}

export function isSessionSleeping(session: ClothSession): boolean {
  return session.wakeRemaining === null || !!session.instance.acquireViews().stateU32[AbiLayout.STATE_SLEEPING];
}

export function wakeSession(session: ClothSession): void {
  if (session.wakeRemaining !== null && isSessionSleeping(session)) clearVelocity(session);
  session.wakeRemaining = Math.max(session.wakeRemaining ?? 0, 1 / session.owner.solverFrequency);
}

export function stepSession(session: ClothSession, dt: number, canRender: boolean): boolean {
  const owner = session.owner;
  const renderer = session.renderer;
  // Swapping away from the source mesh and back clears the override even while asleep.
  const bound = renderer._hasRenderOverride(session.primitive);
  const scene = owner.scene!;
  const frameCount = owner.engine.time.frameCount;
  if (!canRender) session.cullFrame = -1;
  else if (session.cullFrame === -1) session.cullFrame = frameCount;
  const culled =
    owner.sleepWhenCulled &&
    session.cullFrame !== -1 &&
    session.cullFrame < frameCount &&
    (renderer.isCulled || renderer._renderFrameCount === undefined);
  const simFrame = session.simFrame;
  if (simFrame) {
    sampleSimFrame(resolveFrameEntity(renderer, owner.inertiaReference), simFrame);
    writeSimFrame(session.instance.acquireViews(), simFrame, session.prevFrame!);
  }
  const refMoved = simFrame ? !simFramesEqual(session.prevFrame!, simFrame) : sampleRef(session);
  const ext = owner.externalForce;
  const anchorsMoved = sampleAnchors(session, "step") || refMoved || ext.x !== 0 || ext.y !== 0 || ext.z !== 0;
  if (culled && bound && !anchorsMoved && !session.wakeRemaining) {
    if (session.wakeRemaining !== null) {
      clearVelocity(session);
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
  }
  if (consumed > 0 || !bound) publishSession(session);
  return consumed > 0;
}

export function publishSession(session: ClothSession): void {
  uploadSessionVertices(session);
  const bounds = session.instance.acquireViews().bounds;
  session.bounds.min.copyFromArray(bounds);
  session.bounds.max.copyFromArray(bounds, 3);
  session.renderer._setRenderOverride(session.primitive, session.bounds, session.winding < 0);
}

function uploadSessionVertices(session: ClothSession): void {
  if (!session.ownsBuffer) return;
  session.resource.setData(session.instance.acquireViews().vertices, 0, 0, undefined, SetDataOptions.Discard);
}

export function releaseSession(session: ClothSession): void {
  if (liveSessions.get(session.renderer) === session) {
    liveSessions.delete(session.renderer);
    session.renderer._setRenderOverride(null, null);
  }
  session.mesh._updateFlagManager.removeListener(session.onMeshChanged);
  session.primitive.destroy();
  if (session.ownsBuffer) session.resource.destroy();
  session.instance.destroy();
  if (session.sharedFabric) releaseFabric(session.sharedFabric);
}
