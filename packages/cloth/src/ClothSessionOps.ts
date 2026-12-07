import { Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import { BoundPin, ClothTargetSamples, samplePins, sampleReferencePose } from "./ClothAbi";
import * as A from "./ClothAbiLayout";
import { DecomposedRest, decomposeSurfaceRest, hasCustomInertia, sortedRigidPinIds } from "./ClothFabric";
import { worldDirToSim, worldPointToSim } from "./ClothFrame";
import { ClothRuntime } from "./ClothRuntime";
import {
  ClothSession,
  applyPoseInit,
  configureTargets,
  publishSession,
  resolveRef,
  sampleRef,
  sampleSessionTargets,
  syncLocalFrame,
  transportIdentity,
  updateTethers
} from "./ClothSession";

const _tpPos = new Vector3();
const _tpRot = new Quaternion();
const _tpDelta = new Quaternion();
const _cmdVec = new Vector3();
const _cmdDir = new Float32Array(3);

function snapMotionSamples(s: ClothSession): void {
  s.colliderOwners.length = s.colSources.length = s.colBodies.length = 0;
  sampleSessionTargets(s, true);
  samplePins(s.memory.views, s.pins, true, s.owner.rigidBodyCoupling, s.simFrame);
  s.wakeRemaining = 1 / s.owner.solverFrequency;
}

function resetRefTracking(s: ClothSession): void {
  s.ref = null;
  if (s.localSpace && s.simFrame && s.prevFrame) {
    syncLocalFrame(s);
    s.inertia = hasCustomInertia(s.owner);
  } else sampleRef(s);
}

export function isSessionSleeping(s: ClothSession): boolean {
  const addr = s.memory.views.addresses[A.SLOT_STATE];
  return s.wakeRemaining === null || (addr ? s.memory.views.words[(addr >>> 2) + A.STATE_SLEEPING] !== 0 : false);
}

export function wakeSession(s: ClothSession): void {
  if (isSessionSleeping(s) && s.wakeRemaining !== null) transportIdentity(s, 0);
  s.wakeRemaining = Math.max(s.wakeRemaining ?? 0, 1 / s.owner.solverFrequency);
}

export function setSessionShearSplit(s: ClothSession, customShear: boolean): boolean {
  if (s.sharedFabric) return false;
  const { addresses, words } = s.memory.views,
    addr = addresses[A.SLOT_STATE];
  if (addr)
    words[(addr >>> 2) + A.STATE_SHEAR_SPLIT] = customShear ? s.topology.shearStart : s.topology.stretch.length / 2;
  return true;
}

export function applySessionImpulse(
  s: ClothSession,
  impulse: Readonly<Vector3>,
  position: Readonly<Vector3> | undefined,
  radius: number
): void {
  let { x: ix, y: iy, z: iz } = impulse,
    px = position?.x ?? 0,
    py = position?.y ?? 0,
    pz = position?.z ?? 0;
  const frame = s.localSpace ? (s.prevFrame ?? s.simFrame) : null;
  if (frame) {
    worldDirToSim(ix, iy, iz, frame, _cmdDir, 0);
    [ix, iy, iz] = _cmdDir;
    if (position !== undefined && radius >= 0) {
      worldPointToSim(px, py, pz, frame, _cmdVec);
      ({ x: px, y: py, z: pz } = _cmdVec);
    }
  }
  ClothRuntime._api.cloth_apply_impulse(s.memory.handle, ix, iy, iz, px, py, pz, radius);
  wakeSession(s);
}

export function setSessionVertex(
  s: ClothSession,
  index: number,
  position: Readonly<Vector3>,
  resetVelocity: boolean
): boolean {
  const renderMap = s.topology.renderMap;
  if (!Number.isInteger(index) || index < 0 || index >= renderMap.length) return false;
  let { x: px, y: py, z: pz } = position;
  const frame = s.localSpace ? (s.prevFrame ?? s.simFrame) : null;
  if (frame) {
    worldPointToSim(px, py, pz, frame, _cmdVec);
    ({ x: px, y: py, z: pz } = _cmdVec);
  }
  if (!ClothRuntime._api.cloth_set_particle(s.memory.handle, renderMap[index], px, py, pz, resetVelocity ? 1 : 0))
    return false;
  wakeSession(s);
  return true;
}

export function configureSessionTargets(s: ClothSession, constraints: ClothTargetSamples | null): void {
  configureTargets(s, constraints);
  sampleSessionTargets(s, true);
  samplePins(s.memory.views, s.pins, true, s.owner.rigidBodyCoupling, s.simFrame);
  s.wakeRemaining = 1 / s.owner.solverFrequency;
}

export function updateSessionPins(
  s: ClothSession,
  resolved: BoundPin[],
  constraints: ClothTargetSamples | null
): boolean {
  if (s.sharedFabric && (resolved.length > s.pinCapacity || sortedRigidPinIds(resolved).join(",") !== s.tetherKey))
    return false;
  configureTargets(s, constraints, resolved);
  s.pins = resolved;
  if (!s.sharedFabric) updateTethers(s);
  sampleSessionTargets(s, true);
  samplePins(s.memory.views, s.pins, true, s.owner.rigidBodyCoupling, s.simFrame);
  s.wakeRemaining = 1 / s.owner.solverFrequency;
  return true;
}

export function resetSession(s: ClothSession): boolean {
  if (s.simFrame && s.prevFrame) syncLocalFrame(s);
  let decomp: DecomposedRest | null = null;
  if (s.sharedFabric) {
    const skin = s.renderer instanceof SkinnedMeshRenderer ? s.renderer.skin : null;
    decomp = !skin ? decomposeSurfaceRest(s.renderer, s.simFrame, !!s.render.tangents) : null;
    if (!decomp || decomp.scaleKey !== s.sharedFabric.scaleKey) return false;
  }
  applyPoseInit(s, decomp, 0, true);
  s.wakeRemaining = 1 / s.owner.solverFrequency;
  publishSession(s);
  return true;
}

export function clearSessionInertia(s: ClothSession): void {
  transportIdentity(s, 0);
  resetRefTracking(s);
  snapMotionSamples(s);
}

export function teleportSession(s: ClothSession): void {
  if (s.mesh !== s.renderer.mesh) return;
  if (s.localSpace && s.simFrame && s.prevFrame) {
    syncLocalFrame(s);
    transportIdentity(s, 1);
    s.inertia = hasCustomInertia(s.owner);
  } else {
    const ref = resolveRef(s);
    if (ref && s.ref === ref) {
      const views = s.memory.views,
        { floats, addresses } = views,
        p = (addresses[A.SLOT_PARAMS] >>> 2) + A.PARAM_CURRENT_PIVOT;
      const x = floats[p],
        y = floats[p + 1],
        z = floats[p + 2],
        dq = _tpDelta.copyFromArray(floats, p + 3).conjugate();
      sampleReferencePose(views, ref, false);
      const pos = _tpPos.copyFromArray(floats, p);
      Quaternion.multiply(_tpRot.copyFromArray(floats, p + 3), dq, dq);
      if (dq.w < 0) Quaternion.scale(dq, -1, dq);
      dq.normalize();
      ClothRuntime._api.cloth_transport(
        s.memory.handle,
        x,
        y,
        z,
        pos.x - x,
        pos.y - y,
        pos.z - z,
        dq.x,
        dq.y,
        dq.z,
        dq.w,
        1
      );
      s.inertia = hasCustomInertia(s.owner);
    } else {
      transportIdentity(s, 0);
      resetRefTracking(s);
    }
  }
  snapMotionSamples(s);
  publishSession(s);
}

export function readSessionVertex(s: ClothSession, i: number, outPos: Vector3, outNorm?: Vector3): boolean {
  if (s.mesh !== s.renderer.mesh || !Number.isInteger(i) || i < 0 || i >= s.mesh.vertexCount) return false;
  const v = s.memory.views.vertices,
    off = i * (s.render.tangents ? 10 : 6);
  outPos.copyFromArray(v, off);
  outNorm?.copyFromArray(v, off + 3);
  return true;
}

export function readSessionVertices(s: ClothSession, outPos: Float32Array, outNorm?: Float32Array): number {
  if (s.mesh !== s.renderer.mesh) return 0;
  const count = s.mesh.vertexCount,
    needed = count * 3;
  if (outPos.length < needed || (outNorm !== undefined && outNorm.length < needed))
    throw new RangeError("Cloth vertex readback requires three floats per render vertex.");
  const v = s.memory.views.vertices,
    stride = s.render.tangents ? 10 : 6;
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
