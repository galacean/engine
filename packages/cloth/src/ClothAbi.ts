import { DynamicCollider, Entity, Matrix, Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import type { Cloth } from "./Cloth";
import * as A from "./ClothAbiLayout";
import { bindProxy } from "./ClothBvh";
import { ClothSimFrame, mulAdj3, skinBoneToSimMatrix, writeDir, writeEntityPoint } from "./ClothFrame";
import type { ClothMemoryViews } from "./ClothRuntime";
import type { ClothTopology } from "./TopologyBaker";

export type BoundPin = {
  particle: number;
  weight: number;
  target: Entity;
  local: Vector3;
  dynamicBody: DynamicCollider | null;
};
export interface ClothTargetSamples {
  maxDistances?: readonly number[] | Float32Array;
  backstopDistances?: readonly number[] | Float32Array;
  backstopRadii?: readonly number[] | Float32Array;
}

export const isActiveDynamicBody = (body: DynamicCollider | null): body is DynamicCollider =>
  !!body && !body.destroyed && !body.isKinematic;

const _point = new Vector3();
const _blend = new Matrix();
const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _adjOut = new Float64Array(3);

function syncFloats(floats: Float32Array, prev: number, cur: number, n: number, snap: boolean): boolean {
  if (snap) {
    floats.copyWithin(prev, cur, cur + n);
    return false;
  }
  for (let j = 0; j < n; j++) if (floats[prev + j] !== floats[cur + j]) return true;
  return false;
}

export function writeShearSplit(views: ClothMemoryViews, top: ClothTopology, customShear: boolean): void {
  const addr = views.addresses[A.SLOT_STATE];
  if (addr) views.words[(addr >>> 2) + A.STATE_SHEAR_SPLIT] = customShear ? top.shearStart : top.stretch.length / 2;
}

export function writeSimFrame(views: ClothMemoryViews, frame: ClothSimFrame, prev: ClothSimFrame): void {
  const stateByte = views.addresses[A.SLOT_STATE];
  if (!stateByte) return;
  const d = stateByte >>> 3;
  const f = stateByte >>> 2;
  for (let i = 0; i < 3; i++) {
    views.doubles[d + A.STATE_ORIGIN_F64 + i] = frame[i];
    views.doubles[d + A.STATE_PREV_ORIGIN_F64 + i] = prev[i];
  }
  for (let i = 0; i < 4; i++) {
    views.floats[f + A.STATE_ROTATION + i] = frame[3 + i];
    views.floats[f + A.STATE_PREV_ROTATION + i] = prev[3 + i];
  }
  views.words[f + A.STATE_LOCAL_SPACE] = 1;
}

export function writeTopologyBuffers(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  isProxy: boolean
): void {
  const { words, addresses, floats } = views;
  if (isProxy) {
    const simTris = topology.triangles;
    const dst = addresses[A.SLOT_SIM_TRIANGLES] >>> 2;
    for (let i = 0, n = simTris.length; i < n; i++) words[dst + i] = topology.renderMap[simTris[i]];
  } else words.set(topology.renderMap, addresses[A.SLOT_RENDER_MAP] >>> 2);
  words.set(render.normalGroups, addresses[A.SLOT_NORMAL_GROUPS] >>> 2);
  words.set(render.triangles, addresses[A.SLOT_TRIANGLES] >>> 2);
  words.set(topology.stretch, addresses[A.SLOT_STRETCH_EDGES] >>> 2);
  words.set(topology.bend, addresses[A.SLOT_BEND_EDGES] >>> 2);
  if (render.uv && render.tangents) floats.set(render.uv, addresses[A.SLOT_UV] >>> 2);
}

function updateSkinMatrices(
  mats: Matrix[],
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  f: ClothSimFrame | null = null
): Matrix[] {
  for (let j = 0, n = skin.bones.length; j < n; j++) {
    const bone = skin.bones[j];
    const bind = skin.inverseBindMatrices[j];
    const out = (mats[j] ||= new Matrix());
    if (f) skinBoneToSimMatrix(bone, bind, f, out);
    else if (bone) Matrix.multiply(bone.transform.worldMatrix, bind, out);
    else out.copyFrom(bind);
  }
  return mats;
}

function resolveSkinMatrix(mats: Matrix[], joints: Float32Array, weights: Float32Array, vertex: number): Matrix | null {
  const base = 4 * vertex;
  if (weights[base] === 1 && weights[base + 1] === 0 && weights[base + 2] === 0 && weights[base + 3] === 0)
    return mats[joints[base]];
  const els = _blend.elements;
  els.fill(0);
  let weighted = false;
  for (let k = base; k < base + 4; k++) {
    const w = weights[k];
    if (!w) continue;
    weighted = true;
    const m = mats[joints[k]].elements;
    for (let j = 0; j < 16; j++) els[j] += w * m[j];
  }
  return weighted ? _blend : null;
}

export function writeRestPose(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
  skinMats: Matrix[],
  restWorld: Matrix,
  winding: number,
  isProxy: boolean,
  frame: ClothSimFrame | null = null
): void {
  const { words, floats, addresses } = views;
  if (isProxy) bindProxy(render, topology, restWorld, winding, words, floats, addresses[A.SLOT_RENDER_MAP] >>> 2);
  const { localPositions, renderMap, joints, weights } = topology;
  const start = addresses[A.SLOT_REST] >>> 2;
  const count = localPositions.length / 3;
  let mats: Matrix[] | null = null;
  let first: Int32Array | null = null;
  if (skin && joints && weights) {
    mats = updateSkinMatrices(skinMats, skin, frame);
    first = new Int32Array(count).fill(-1);
    for (let v = 0, n = renderMap.length; v < n; v++) if (first[renderMap[v]] === -1) first[renderMap[v]] = v;
  }
  for (let p = 0; p < count; p++) {
    _point.copyFromArray(localPositions, p * 3);
    const v = first ? first[p] : -1;
    const m = v !== -1 ? resolveSkinMatrix(mats!, joints!, weights!, v) : null;
    if (m) Vector3.transformToVec3(_point, m, _point);
    else Vector3.transformCoordinate(_point, restWorld, _point);
    _point.copyToArray(floats, start + p * 3);
  }
  const localTan = render.tangents;
  if (localTan) {
    const tanStart = addresses[A.SLOT_REST_TANGENTS] >>> 2;
    for (let i = 0, n = localTan.length; i < n; i += 4) {
      Vector3.transformNormal(_point.copyFromArray(localTan, i), restWorld, _point);
      _point.normalize().copyToArray(floats, tanStart + i);
      floats[tanStart + i + 3] = localTan[i + 3] * winding;
    }
  }
}

export function writeTargetConfigs(
  views: ClothMemoryViews,
  targets: number[],
  renderMap: Uint32Array,
  cfg: ClothTargetSamples | null,
  inactive?: Set<number> | null
): void {
  const { words, floats, addresses } = views;
  for (let i = 0, p = addresses[A.SLOT_TARGETS] >>> 2; i < targets.length; i++, p += A.STRIDE_TARGET) {
    const v = targets[i];
    const id = renderMap[v];
    const locked = inactive?.has(id);
    words[p + A.TARGET_PARTICLE] = id;
    floats[p + A.TARGET_MAX_DISTANCE] = locked ? 0 : (cfg?.maxDistances?.[v] ?? Infinity);
    floats[p + A.TARGET_BACKSTOP_DISTANCE] = locked ? 0 : (cfg?.backstopDistances?.[v] ?? 0);
    floats[p + A.TARGET_BACKSTOP_RADIUS] = locked ? 0 : (cfg?.backstopRadii?.[v] ?? 0);
  }
}

export function samplePins(
  views: ClothMemoryViews,
  pins: BoundPin[],
  snap: boolean,
  coupling: number,
  frame: ClothSimFrame | null,
  ownerEntity: Entity,
  localPos: number[]
): boolean {
  const { words, floats, addresses } = views;
  let moved = false;
  for (let i = 0, n = pins.length, off = addresses[A.SLOT_PINS] >>> 2; i < n; i++, off += A.STRIDE_PIN) {
    const pin = pins[i];
    const dyn = coupling > 0 && isActiveDynamicBody(pin.dynamicBody);
    words[off + A.PIN_PARTICLE] = dyn ? (pin.particle | A.PIN_DYNAMIC_FLAG) >>> 0 : pin.particle;
    if (snap) floats[off + A.PIN_WEIGHT] = pin.weight;
    if (!pin.target.destroyed) writeEntityPoint(pin.target, pin.local, frame, floats, off + A.PIN_CURRENT);
    else if (snap)
      writeEntityPoint(
        ownerEntity,
        _point.copyFromArray(localPos, pin.particle * 3),
        frame,
        floats,
        off + A.PIN_CURRENT
      );
    if (syncFloats(floats, off + A.PIN_PREVIOUS, off + A.PIN_CURRENT, 3, snap)) moved = true;
  }
  return moved;
}

export function sampleTargets(
  views: ClothMemoryViews,
  targets: number[],
  top: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  skinMats: Matrix[],
  snap: boolean,
  f: ClothSimFrame | null = null
): boolean {
  const mats = updateSkinMatrices(skinMats, skin, f);
  const { floats, addresses } = views;
  let moved = false;
  for (let i = 0, p = addresses[A.SLOT_TARGETS] >>> 2; i < targets.length; i++, p += A.STRIDE_TARGET) {
    const v = targets[i];
    const me = (resolveSkinMatrix(mats, top.joints!, top.weights!, v) ?? _blend).elements;
    const li = 3 * top.renderMap[v];
    const lx = top.localPositions[li];
    const ly = top.localPositions[li + 1];
    const lz = top.localPositions[li + 2];
    floats[p + A.TARGET_CURRENT] = lx * me[0] + ly * me[4] + lz * me[8] + me[12];
    floats[p + A.TARGET_CURRENT + 1] = lx * me[1] + ly * me[5] + lz * me[9] + me[13];
    floats[p + A.TARGET_CURRENT + 2] = lx * me[2] + ly * me[6] + lz * me[10] + me[14];
    const backstop = floats[p + A.TARGET_BACKSTOP_RADIUS] > 0;
    if (backstop) {
      const ni = 3 * v;
      const nx = top.normals![ni];
      const ny = top.normals![ni + 1];
      const nz = top.normals![ni + 2];
      const det3 = mulAdj3(me, nx, ny, nz, true, _adjOut);
      const s = det3 < 0 ? -1 : 1;
      const rx = det3 !== 0 ? _adjOut[0] * s : nx * me[0] + ny * me[4] + nz * me[8];
      const ry = det3 !== 0 ? _adjOut[1] * s : nx * me[1] + ny * me[5] + nz * me[9];
      const rz = det3 !== 0 ? _adjOut[2] * s : nx * me[2] + ny * me[6] + nz * me[10];
      const len = Math.hypot(rx, ry, rz);
      const inv = len > 0 ? 1 / len : 0;
      floats[p + A.TARGET_CURRENT_NORMAL] = rx * inv;
      floats[p + A.TARGET_CURRENT_NORMAL + 1] = ry * inv;
      floats[p + A.TARGET_CURRENT_NORMAL + 2] = rz * inv;
    }
    if (syncFloats(floats, p + A.TARGET_PREVIOUS, p + A.TARGET_CURRENT, 3, snap)) moved = true;
    if (backstop && syncFloats(floats, p + A.TARGET_PREVIOUS_NORMAL, p + A.TARGET_CURRENT_NORMAL, 3, snap))
      moved = true;
  }
  return moved;
}

export function sampleReferencePose(views: ClothMemoryViews, ref: Entity, continuous: boolean): boolean {
  const base = views.addresses[A.SLOT_PARAMS] >>> 2;
  const p = base + A.PARAM_CURRENT_PIVOT;
  ref.transform.worldPosition.copyToArray(views.floats, p);
  ref.transform.worldRotationQuaternion.copyToArray(views.floats, p + 3);
  return syncFloats(views.floats, base + A.PARAM_PREVIOUS_PIVOT, p, 7, !continuous);
}

export function writeParams(
  views: ClothMemoryViews,
  params: Cloth,
  inertiaActive: boolean,
  frame: ClothSimFrame | null = null
): void {
  if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const { floats, addresses } = views;
  const base = addresses[A.SLOT_PARAMS] >>> 2;
  writeDir(params.gravity, frame, floats, base + A.PARAM_GRAVITY);
  writeDir(params.windVelocity, frame, floats, base + A.PARAM_WIND);
  floats[base + A.PARAM_TURBULENCE] = params.turbulence;
  floats[base + A.PARAM_DRAG] = params.drag;
  floats[base + A.PARAM_LIFT] = params.lift;
  floats[base + A.PARAM_DAMPING] = params.damping;
  floats[base + A.PARAM_DENSITY] = params.surfaceDensity;
  floats[base + A.PARAM_STRETCH_COMPLIANCE] = params.stretchCompliance;
  floats[base + A.PARAM_BEND_COMPLIANCE] = params.bendCompliance;
  floats[base + A.PARAM_TETHER_SLACK] = params.tetherSlack;
  floats[base + A.PARAM_MARGIN] = params.collisionMargin;
  floats[base + A.PARAM_FREQUENCY] = params.solverFrequency;
  const applyInertia = inertiaActive || frame !== null;
  floats[base + A.PARAM_INERTIA_SCALE] = applyInertia ? params.inertiaScale : 1;
  floats[base + A.PARAM_MAX_SPEED] = params.maxSpeed;
  floats[base + A.PARAM_COLLISION_MASS_SCALE] = params.collisionMassScale;
  floats[base + A.PARAM_COMPRESSION_COMPLIANCE] = params.compressionCompliance ?? -1;
  floats[base + A.PARAM_TETHER_STIFFNESS] = params.tetherStiffness;
  if (applyInertia) {
    params.linearInertia.copyToArray(floats, base + A.PARAM_LINEAR_INERTIA);
    floats[base + A.PARAM_ANGULAR_INERTIA] = params.angularInertia;
    floats[base + A.PARAM_CENTRIFUGAL_INERTIA] = params.centrifugalInertia;
  } else floats.fill(1, base + A.PARAM_LINEAR_INERTIA, base + A.PARAM_CENTRIFUGAL_INERTIA + 1);
  floats[base + A.PARAM_VIRTUAL_PARTICLES] = params.virtualParticles ? 1 : 0;
  floats[base + A.PARAM_SLEEP_THRESHOLD] = params.sleepThreshold;
  floats[base + A.PARAM_SELF_COLLISION_DISTANCE] = params.selfCollisionDistance;
  floats[base + A.PARAM_SELF_COLLISION_STIFFNESS] = params.selfCollisionStiffness;
  floats[base + A.PARAM_CONTINUOUS_COLLISION] = params.continuousCollision ? 1 : 0;
  floats[base + A.PARAM_SHEAR_COMPLIANCE] = params.shearCompliance;
  floats[base + A.PARAM_ANIM_DRIVE_STIFFNESS] = params.animDriveStiffness;
  floats[base + A.PARAM_BLEND_WEIGHT] = params.blendWeight;
  floats[base + A.PARAM_MAX_UPWARD_SPEED] = params.maxUpwardSpeed;
  floats[base + A.PARAM_SELF_COLLISION_FRICTION] = params.selfCollisionFriction;
  floats[base + A.PARAM_RIGID_BODY_COUPLING] = params.rigidBodyCoupling;
  writeDir(params.externalForce, frame, floats, base + A.PARAM_EXTERNAL_FORCE);
  floats[base + A.PARAM_CONSTRAINT_ITERATIONS] = params.constraintIterations;
}

function stepVec(floats: Float32Array, dst: number, curOff: number, n: number, t: number): void {
  if (t === 1) floats.copyWithin(dst, dst + curOff, dst + curOff + n);
  else for (let j = 0; j < n; j++) floats[dst + j] += (floats[dst + curOff + j] - floats[dst + j]) * t;
}

function stepQuat(floats: Float32Array, dst: number, curOff: number, t: number): void {
  if (t === 1) floats.copyWithin(dst, dst + curOff, dst + curOff + 4);
  else {
    Quaternion.slerp(_q0.copyFromArray(floats, dst), _q1.copyFromArray(floats, dst + curOff), t, _q0);
    _q0.copyToArray(floats, dst);
  }
}

export function advanceHistory(
  views: ClothMemoryViews,
  inertiaActive: boolean,
  pinC: number,
  tgtC: number,
  colC: number,
  t: number
): void {
  const { floats, words, addresses } = views;
  if (inertiaActive) {
    const p = (addresses[A.SLOT_PARAMS] >>> 2) + A.PARAM_PREVIOUS_PIVOT;
    stepVec(floats, p, 7, 3, t);
    stepQuat(floats, p + 3, 7, t);
  }
  for (let i = 0, p = (addresses[A.SLOT_PINS] >>> 2) + A.PIN_PREVIOUS; i < pinC; i++, p += A.STRIDE_PIN)
    stepVec(floats, p, 3, 3, t);
  for (let i = 0, p = (addresses[A.SLOT_TARGETS] >>> 2) + A.TARGET_PREVIOUS; i < tgtC; i++, p += A.STRIDE_TARGET) {
    stepVec(floats, p, 3, 3, t);
    stepVec(floats, p + 6, 3, 3, t);
  }
  for (
    let i = 0, p = (addresses[A.SLOT_COLLIDERS] >>> 2) + A.COLLIDER_PREVIOUS_CENTER;
    i < colC;
    i++, p += A.STRIDE_COLLIDER
  ) {
    stepVec(floats, p, 10, 3, t);
    if (t !== 1 && (words[p - A.COLLIDER_PREVIOUS_CENTER] & A.COLLIDER_KIND_MASK) < A.COLLIDER_KIND_CONVEX)
      stepVec(floats, p + 7, 10, 3, t);
    else floats.copyWithin(p + 7, p + 17, p + 20);
    stepQuat(floats, p + 3, 10, t);
  }
}
