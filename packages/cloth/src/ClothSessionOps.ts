import { Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import { BoundPin, ClothTargetSamples, sampleReferencePose } from "./ClothAbi";
import * as AbiLayout from "./ClothAbiLayout";
import {
  DecomposedRest,
  decomposeSurfaceRest,
  hasCustomInertia,
  sortedRigidPinIds,
  updateSlotTethers
} from "./ClothFabric";
import { worldDirToSim, worldPointToSim } from "./ClothFrame";
import { ClothRuntime } from "./ClothRuntime";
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
  sampleSessionTargets(session, true);
  sampleSessionPins(session, true);
  session.wakeRemaining = 1 / session.owner.solverFrequency;
}

function resetRefTracking(session: ClothSession): void {
  session.ref = null;
  if (session.simFrame) {
    syncLocalFrame(session);
    session.inertia = hasCustomInertia(session.owner);
  } else sampleRef(session);
}

export function applySessionImpulse(
  session: ClothSession,
  impulse: Readonly<Vector3>,
  position: Readonly<Vector3> | undefined,
  radius: number
): void {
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
  ClothRuntime._api.cloth_apply_impulse(session.memory.handle, ix, iy, iz, px, py, pz, radius);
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
  if (!ClothRuntime._api.cloth_set_particle(session.memory.handle, rm[index], px, py, pz, resetVelocity ? 1 : 0))
    return false;
  wakeSession(session);
  return true;
}

export function configureSessionTargets(session: ClothSession, constraints: ClothTargetSamples | null): void {
  configureTargets(session, constraints);
  updateSlotTethers(session.memory.views, session.topology, session.pins, session.targets.length);
  snapMotion(session);
}

export function updateSessionPins(
  session: ClothSession,
  resolved: BoundPin[],
  constraints: ClothTargetSamples | null
): boolean {
  if (
    session.sharedFabric &&
    (resolved.length > session.pinCapacity || sortedRigidPinIds(resolved).join(",") !== session.tetherKey)
  )
    return false;
  configureTargets(session, constraints, resolved);
  session.pins = resolved;
  if (!session.sharedFabric)
    updateSlotTethers(session.memory.views, session.topology, resolved, session.targets.length);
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
  applyPoseInit(session, decomp, 1, true);
  session.wakeRemaining = 1 / session.owner.solverFrequency;
  publishSession(session);
  return true;
}

export function clearSessionInertia(session: ClothSession): void {
  transport(session, 0);
  resetRefTracking(session);
  snapMotion(session);
}

export function teleportSession(session: ClothSession): void {
  if (session.mesh !== session.renderer.mesh) return;
  if (session.simFrame) {
    syncLocalFrame(session);
    transport(session, 1);
    session.inertia = hasCustomInertia(session.owner);
  } else {
    const ref = resolveRef(session);
    if (ref && session.ref === ref) {
      const views = session.memory.views;
      const base = views.addresses[AbiLayout.SLOT_PARAMS] >>> 2;
      const pivotOff = base + AbiLayout.PARAM_CURRENT_PIVOT;
      const rotOff = base + AbiLayout.PARAM_CURRENT_ROTATION;
      const x = views.floats[pivotOff];
      const y = views.floats[pivotOff + 1];
      const z = views.floats[pivotOff + 2];
      const dq = _tpDelta.copyFromArray(views.floats, rotOff).conjugate();
      sampleReferencePose(views, ref, false);
      const pos = _vec.copyFromArray(views.floats, pivotOff);
      Quaternion.multiply(_tpRot.copyFromArray(views.floats, rotOff), dq, dq);
      if (dq.w < 0) Quaternion.scale(dq, -1, dq);
      dq.normalize();
      transport(session, 1, x, y, z, pos.x - x, pos.y - y, pos.z - z, dq.x, dq.y, dq.z, dq.w);
      session.inertia = hasCustomInertia(session.owner);
    } else {
      transport(session, 0);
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
  const v = session.memory.views.vertices;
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
  const v = session.memory.views.vertices;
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
