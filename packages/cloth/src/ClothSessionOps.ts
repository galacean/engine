import { Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import { BoundPin, ClothTargetSamples, sampleReferencePose } from "./ClothAbi";
import * as A from "./ClothAbiLayout";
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

function snapMotion(s: ClothSession): void {
  s.colliderOwners.length = s.colSources.length = s.colBodies.length = 0;
  sampleSessionTargets(s, true);
  sampleSessionPins(s, true);
  s.wakeRemaining = 1 / s.owner.solverFrequency;
}

function resetRefTracking(s: ClothSession): void {
  s.ref = null;
  if (s.simFrame) {
    syncLocalFrame(s);
    s.inertia = hasCustomInertia(s.owner);
  } else sampleRef(s);
}

export function applySessionImpulse(
  s: ClothSession,
  impulse: Readonly<Vector3>,
  position: Readonly<Vector3> | undefined,
  radius: number
): void {
  let { x: ix, y: iy, z: iz } = impulse;
  let px = position?.x ?? 0;
  let py = position?.y ?? 0;
  let pz = position?.z ?? 0;
  const frame = s.prevFrame ?? s.simFrame;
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
  ClothRuntime._api.cloth_apply_impulse(s.memory.handle, ix, iy, iz, px, py, pz, radius);
  wakeSession(s);
}

export function setSessionVertex(
  s: ClothSession,
  index: number,
  position: Readonly<Vector3>,
  resetVelocity: boolean
): boolean {
  const rm = s.topology.renderMap;
  if (!Number.isInteger(index) || index < 0 || index >= rm.length) return false;
  let { x: px, y: py, z: pz } = position;
  const frame = s.prevFrame ?? s.simFrame;
  if (frame) {
    worldPointToSim(px, py, pz, frame, _vec);
    ({ x: px, y: py, z: pz } = _vec);
  }
  if (!ClothRuntime._api.cloth_set_particle(s.memory.handle, rm[index], px, py, pz, resetVelocity ? 1 : 0))
    return false;
  wakeSession(s);
  return true;
}

export function configureSessionTargets(s: ClothSession, constraints: ClothTargetSamples | null): void {
  configureTargets(s, constraints);
  updateSlotTethers(s.memory.views, s.topology, s.pins, s.targets.length);
  snapMotion(s);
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
  if (!s.sharedFabric) updateSlotTethers(s.memory.views, s.topology, resolved, s.targets.length);
  snapMotion(s);
  return true;
}

export function resetSession(s: ClothSession): boolean {
  if (s.simFrame) syncLocalFrame(s);
  let decomp: DecomposedRest | null = null;
  if (s.sharedFabric) {
    const skin = s.renderer instanceof SkinnedMeshRenderer ? s.renderer.skin : null;
    decomp = !skin ? decomposeSurfaceRest(s.renderer, s.simFrame, !!s.render.tangents) : null;
    if (!decomp || decomp.scaleKey !== s.sharedFabric.scaleKey) return false;
  }
  applyPoseInit(s, decomp, 1, true);
  s.wakeRemaining = 1 / s.owner.solverFrequency;
  publishSession(s);
  return true;
}

export function clearSessionInertia(s: ClothSession): void {
  transport(s, 0);
  resetRefTracking(s);
  snapMotion(s);
}

export function teleportSession(s: ClothSession): void {
  if (s.mesh !== s.renderer.mesh) return;
  if (s.simFrame) {
    syncLocalFrame(s);
    transport(s, 1);
    s.inertia = hasCustomInertia(s.owner);
  } else {
    const ref = resolveRef(s);
    if (ref && s.ref === ref) {
      const views = s.memory.views;
      const p = (views.addresses[A.SLOT_PARAMS] >>> 2) + A.PARAM_CURRENT_PIVOT;
      const x = views.floats[p];
      const y = views.floats[p + 1];
      const z = views.floats[p + 2];
      const dq = _tpDelta.copyFromArray(views.floats, p + 3).conjugate();
      sampleReferencePose(views, ref, false);
      const pos = _vec.copyFromArray(views.floats, p);
      Quaternion.multiply(_tpRot.copyFromArray(views.floats, p + 3), dq, dq);
      if (dq.w < 0) Quaternion.scale(dq, -1, dq);
      dq.normalize();
      transport(s, 1, x, y, z, pos.x - x, pos.y - y, pos.z - z, dq.x, dq.y, dq.z, dq.w);
      s.inertia = hasCustomInertia(s.owner);
    } else {
      transport(s, 0);
      resetRefTracking(s);
    }
  }
  snapMotion(s);
  publishSession(s);
}

export function readSessionVertex(s: ClothSession, i: number, outPos: Vector3, outNorm?: Vector3): boolean {
  if (s.mesh !== s.renderer.mesh || !Number.isInteger(i) || i < 0 || i >= s.mesh.vertexCount) return false;
  const v = s.memory.views.vertices;
  const off = i * (s.render.tangents ? 10 : 6);
  outPos.copyFromArray(v, off);
  outNorm?.copyFromArray(v, off + 3);
  return true;
}

export function readSessionVertices(s: ClothSession, outPos: Float32Array, outNorm?: Float32Array): number {
  if (s.mesh !== s.renderer.mesh) return 0;
  const count = s.mesh.vertexCount;
  const needed = count * 3;
  if (outPos.length < needed || (outNorm !== undefined && outNorm.length < needed))
    throw new RangeError("Cloth vertex readback requires three floats per render vertex.");
  const v = s.memory.views.vertices;
  const stride = s.render.tangents ? 10 : 6;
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
