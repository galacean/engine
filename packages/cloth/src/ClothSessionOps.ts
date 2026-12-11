import { Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import { BoundPin, ClothTargetSamples, sampleReferencePose, writeSimFrame } from "./ClothAbi";
import * as AbiLayout from "./ClothAbiLayout";
import {
  DecomposedRest,
  decomposeSurfaceRest,
  hasCustomInertia,
  resolveFrameEntity,
  sortedRigidPinIds,
  updateSlotTethers
} from "./ClothFabric";
import { sampleSimFrame, simFramesEqual, worldDirToSim, worldPointToSim } from "./ClothFrame";
import {
  ClothSession,
  applyPoseInit,
  clearColliderHistory,
  configureTargets,
  publishSession,
  resolveRef,
  sampleRef,
  sampleSessionPins,
  sampleSessionTargets,
  syncBlendTargets,
  syncLocalFrame,
  transport,
  wakeSession
} from "./ClothSession";

const _vec = new Vector3();
const _tpRot = new Quaternion();
const _tpDelta = new Quaternion();
const _cmdDir = new Float32Array(3);

function snapMotion(session: ClothSession): void {
  clearColliderHistory(session);
  syncBlendTargets(session);
  sampleSessionTargets(session, true);
  sampleSessionPins(session, true);
  session.wakeRemaining = 1 / session.owner.solverFrequency;
}

function resetRefTracking(session: ClothSession): void {
  session.ref = null;
  sampleRef(session);
}

export function applySessionImpulse(
  session: ClothSession,
  impulse: Readonly<Vector3>,
  position: Readonly<Vector3> | undefined,
  radius: number
): void {
  const owner = session.owner;
  if (!(owner.solverFrequency > 0 && Number.isFinite(owner.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const params = session.instance.acquireViews().params;
  params[AbiLayout.PARAM_DENSITY] = owner.surfaceDensity;
  params[AbiLayout.PARAM_FREQUENCY] = owner.solverFrequency;
  let { x: ix, y: iy, z: iz } = impulse;
  let px = position?.x ?? 0;
  let py = position?.y ?? 0;
  let pz = position?.z ?? 0;
  const frame = session.prevFrame;
  if (frame) {
    worldDirToSim(ix, iy, iz, frame, _cmdDir, 0);
    ix = _cmdDir[0];
    iy = _cmdDir[1];
    iz = _cmdDir[2];
    if (position !== undefined && radius >= 0) {
      worldPointToSim(px, py, pz, frame, _vec);
      ({ x: px, y: py, z: pz } = _vec);
    }
  }
  session.instance.applyImpulse(ix, iy, iz, px, py, pz, radius, session.pins.length, session.targets.length);
  wakeSession(session);
}

export function setSessionVertex(
  session: ClothSession,
  index: number,
  position: Readonly<Vector3>,
  resetVelocity: boolean
): boolean {
  const rm = session.topology.renderMap;
  if (!Number.isInteger(index) || index < 0 || index >= rm.length) return false;
  let { x: px, y: py, z: pz } = position;
  const frame = session.prevFrame;
  if (frame) {
    worldPointToSim(px, py, pz, frame, _vec);
    ({ x: px, y: py, z: pz } = _vec);
  }
  if (!session.instance.setParticle(rm[index], px, py, pz, resetVelocity)) return false;
  wakeSession(session);
  return true;
}

export function configureSessionTargets(session: ClothSession, constraints: ClothTargetSamples | null): void {
  configureTargets(session, constraints);
  const topo = session.instance.acquireTopology();
  if (topo) updateSlotTethers(topo, session.instance.acquireViews(), session.pins, session.targets.length);
  snapMotion(session);
}

export function updateSessionPins(
  session: ClothSession,
  resolved: BoundPin[],
  constraints: ClothTargetSamples | null
): boolean {
  if (session.sharedFabric && sortedRigidPinIds(resolved).join(",") !== session.tetherKey) return false;
  configureTargets(session, constraints, resolved);
  session.pins = resolved;
  if (resolved.length) session.instance.reserve("pins", resolved.length);
  const topo = session.instance.acquireTopology();
  if (topo) updateSlotTethers(topo, session.instance.acquireViews(), resolved, session.targets.length);
  snapMotion(session);
  return true;
}

export function resetSession(session: ClothSession): boolean {
  if (session.simFrame) syncLocalFrame(session);
  let decomp: DecomposedRest | null = null;
  if (session.sharedFabric) {
    const skin = session.renderer instanceof SkinnedMeshRenderer ? session.renderer.skin : null;
    decomp = !skin ? decomposeSurfaceRest(session.renderer, session.simFrame, !!session.render.tangents) : null;
    if (!decomp || decomp.scaleKey !== session.sharedFabric.scaleKey) return false;
  }
  applyPoseInit(session, decomp, true, true);
  session.wakeRemaining = 1 / session.owner.solverFrequency;
  publishSession(session);
  return true;
}

export function clearSessionInertia(session: ClothSession): void {
  const simFrame = session.simFrame;
  if (simFrame) {
    const prevFrame = session.prevFrame!;
    sampleSimFrame(resolveFrameEntity(session.renderer, session.owner.inertiaReference), simFrame);
    if (!simFramesEqual(prevFrame, simFrame)) {
      worldDirToSim(
        prevFrame[0] - simFrame[0],
        prevFrame[1] - simFrame[1],
        prevFrame[2] - simFrame[2],
        simFrame,
        _cmdDir,
        0
      );
      _tpRot.set(prevFrame[3], prevFrame[4], prevFrame[5], prevFrame[6]);
      _tpDelta.set(simFrame[3], simFrame[4], simFrame[5], simFrame[6]).conjugate();
      Quaternion.multiply(_tpDelta, _tpRot, _tpDelta);
      if (_tpDelta.w < 0) Quaternion.scale(_tpDelta, -1, _tpDelta);
      _tpDelta.normalize();
      prevFrame.set(simFrame);
      writeSimFrame(session.instance.acquireViews(), simFrame, prevFrame);
      transport(
        session,
        false,
        0,
        0,
        0,
        _cmdDir[0],
        _cmdDir[1],
        _cmdDir[2],
        _tpDelta.x,
        _tpDelta.y,
        _tpDelta.z,
        _tpDelta.w
      );
    } else transport(session, false);
    session.ref = null;
    session.inertia = hasCustomInertia(session.owner);
  } else {
    transport(session, false);
    resetRefTracking(session);
  }
  snapMotion(session);
}

export function teleportSession(session: ClothSession): void {
  if (session.mesh !== session.renderer.mesh) return;
  if (session.simFrame) {
    syncLocalFrame(session);
    transport(session, true);
    session.inertia = hasCustomInertia(session.owner);
  } else {
    const ref = resolveRef(session);
    if (ref && session.ref === ref) {
      const views = session.instance.acquireViews();
      const params = views.params;
      const x = params[AbiLayout.PARAM_CURRENT_PIVOT];
      const y = params[AbiLayout.PARAM_CURRENT_PIVOT + 1];
      const z = params[AbiLayout.PARAM_CURRENT_PIVOT + 2];
      const dq = _tpDelta.copyFromArray(params, AbiLayout.PARAM_CURRENT_ROTATION).conjugate();
      sampleReferencePose(views, ref, false);
      const pos = _vec.copyFromArray(params, AbiLayout.PARAM_CURRENT_PIVOT);
      Quaternion.multiply(_tpRot.copyFromArray(params, AbiLayout.PARAM_CURRENT_ROTATION), dq, dq);
      if (dq.w < 0) Quaternion.scale(dq, -1, dq);
      dq.normalize();
      transport(session, true, x, y, z, pos.x - x, pos.y - y, pos.z - z, dq.x, dq.y, dq.z, dq.w);
      session.inertia = hasCustomInertia(session.owner);
    } else {
      transport(session, false);
      resetRefTracking(session);
    }
  }
  snapMotion(session);
  publishSession(session);
}

export function readSessionVertex(session: ClothSession, index: number, outPos: Vector3, outNorm?: Vector3): boolean {
  if (
    session.mesh !== session.renderer.mesh ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= session.mesh.vertexCount
  )
    return false;
  const v = session.instance.acquireViews().vertices;
  const off = index * (session.render.tangents ? 10 : 6);
  outPos.copyFromArray(v, off);
  outNorm?.copyFromArray(v, off + 3);
  return true;
}

export function readSessionVertices(session: ClothSession, outPos: Float32Array, outNorm?: Float32Array): number {
  if (session.mesh !== session.renderer.mesh) return 0;
  const count = session.mesh.vertexCount;
  const needed = count * 3;
  if (outPos.length < needed || (outNorm !== undefined && outNorm.length < needed))
    throw new RangeError("Cloth vertex readback requires three floats per render vertex.");
  const v = session.instance.acquireViews().vertices;
  const stride = session.render.tangents ? 10 : 6;
  for (let i = 0, src = 0, dst = 0; i < count; i++, src += stride, dst += 3) {
    outPos[dst] = v[src];
    outPos[dst + 1] = v[src + 1];
    outPos[dst + 2] = v[src + 2];
    if (outNorm) {
      outNorm[dst] = v[src + 3];
      outNorm[dst + 1] = v[src + 4];
      outNorm[dst + 2] = v[src + 5];
    }
  }
  return count;
}
