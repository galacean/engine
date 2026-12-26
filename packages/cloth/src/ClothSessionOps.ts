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
  clearVelocity,
  configureTargets,
  publishSession,
  resolveRef,
  sampleAnchors,
  sampleRef,
  syncLocalFrame,
  wakeSession
} from "./ClothSession";

const _vec = new Vector3();
const _tpRot = new Quaternion();
const _tpDelta = new Quaternion();
const _cmdDir = new Float32Array(3);

function snapMotion(session: ClothSession): void {
  clearColliderHistory(session);
  sampleAnchors(session, "snap");
  session.wakeRemaining = 1 / session.owner.solverFrequency;
}

function clearReferenceMotion(session: ClothSession): void {
  clearVelocity(session);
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

export function configureSessionTargets(
  session: ClothSession,
  constraints: ClothTargetSamples | null,
  pins = session.pins
): void {
  configureTargets(session, constraints, pins);
  if (pins !== session.pins) {
    session.pins = pins;
    if (pins.length) session.instance.reserve("pins", pins.length);
  }
  // A binding can change between updates. Keep prevFrame at the last consumed substep.
  if (session.simFrame)
    sampleSimFrame(resolveFrameEntity(session.renderer, session.owner.inertiaReference), session.simFrame);
  const topo = session.instance.acquireTopology();
  if (topo) updateSlotTethers(topo, session.instance.acquireViews(), session.pins, session.targets.length);
  snapMotion(session);
}

function samePins(a: BoundPin[], b: BoundPin[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.particle !== y.particle || x.target !== y.target || x.weight !== y.weight) return false;
    if (x.local.x !== y.local.x || x.local.y !== y.local.y || x.local.z !== y.local.z) return false;
  }
  return true;
}

export function updateSessionPins(session: ClothSession, resolved: BoundPin[]): boolean {
  if (samePins(session.pins, resolved)) return true;
  if (session.sharedFabric && sortedRigidPinIds(resolved).join(",") !== session.tetherKey) return false;
  configureSessionTargets(session, session.targetConfig, resolved);
  return true;
}

export function resetSession(session: ClothSession): boolean {
  if (session.simFrame) syncLocalFrame(session);
  let decomp: DecomposedRest | null = null;
  if (session.sharedFabric) {
    const skin = session.renderer instanceof SkinnedMeshRenderer ? session.renderer.skin : null;
    decomp = !skin ? decomposeSurfaceRest(session.renderer, session.simFrame, !!session.render.tangents) : null;
    const { scale } = session.sharedFabric;
    if (!decomp || decomp.scale.x !== scale.x || decomp.scale.y !== scale.y || decomp.scale.z !== scale.z) return false;
  }
  applyPoseInit(session, decomp, true);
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
      worldPointToSim(prevFrame[0], prevFrame[1], prevFrame[2], simFrame, _vec);
      _tpRot.copyFromArray(prevFrame, 3);
      const dq = _tpDelta.copyFromArray(simFrame, 3).conjugate();
      Quaternion.multiply(dq, _tpRot, dq);
      if (dq.w < 0) Quaternion.scale(dq, -1, dq);
      dq.normalize();
      prevFrame.set(simFrame);
      writeSimFrame(session.instance.acquireViews(), simFrame, prevFrame);
      session.instance.transport(0, 0, 0, _vec.x, _vec.y, _vec.z, dq.x, dq.y, dq.z, dq.w, false);
    } else clearVelocity(session);
  } else clearReferenceMotion(session);
  snapMotion(session);
}

export function teleportSession(session: ClothSession): void {
  if (session.simFrame) {
    syncLocalFrame(session);
    clearVelocity(session, true);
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
      session.instance.transport(x, y, z, pos.x - x, pos.y - y, pos.z - z, dq.x, dq.y, dq.z, dq.w, true);
      session.inertia = hasCustomInertia(session.owner);
    } else clearReferenceMotion(session);
  }
  snapMotion(session);
  publishSession(session);
}

export function readSessionVertex(session: ClothSession, index: number, outPos: Vector3, outNorm?: Vector3): boolean {
  if (!Number.isInteger(index) || index < 0 || index >= session.render.renderMap.length) return false;
  const v = session.instance.acquireViews().vertices;
  const off = index * (session.render.tangents ? 10 : 6);
  outPos.copyFromArray(v, off);
  outNorm?.copyFromArray(v, off + 3);
  return true;
}

export function readSessionVertices(session: ClothSession, outPos: Float32Array, outNorm?: Float32Array): number {
  const count = session.render.renderMap.length;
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
