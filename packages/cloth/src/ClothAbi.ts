import { DynamicCollider, Entity, Matrix, Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import type { Cloth } from "./Cloth";
import * as AbiLayout from "./ClothAbiLayout";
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
  const addr = views.addresses[AbiLayout.SLOT_STATE];
  if (addr)
    views.words[(addr >>> 2) + AbiLayout.STATE_SHEAR_SPLIT] = customShear ? top.shearStart : top.stretch.length / 2;
}

export function writeSimFrame(views: ClothMemoryViews, frame: ClothSimFrame, prev: ClothSimFrame): void {
  const stateByte = views.addresses[AbiLayout.SLOT_STATE];
  if (!stateByte) return;
  const d = stateByte >>> 3;
  const f = stateByte >>> 2;
  for (let i = 0; i < 3; i++) {
    views.doubles[d + AbiLayout.STATE_ORIGIN_F64 + i] = frame[i];
    views.doubles[d + AbiLayout.STATE_PREV_ORIGIN_F64 + i] = prev[i];
  }
  for (let i = 0; i < 4; i++) {
    views.floats[f + AbiLayout.STATE_ROTATION + i] = frame[3 + i];
    views.floats[f + AbiLayout.STATE_PREV_ROTATION + i] = prev[3 + i];
  }
  views.words[f + AbiLayout.STATE_LOCAL_SPACE] = 1;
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
    const dst = addresses[AbiLayout.SLOT_SIM_TRIANGLES] >>> 2;
    for (let i = 0, n = simTris.length; i < n; i++) words[dst + i] = topology.renderMap[simTris[i]];
  } else words.set(topology.renderMap, addresses[AbiLayout.SLOT_RENDER_MAP] >>> 2);
  words.set(render.normalGroups, addresses[AbiLayout.SLOT_NORMAL_GROUPS] >>> 2);
  words.set(render.triangles, addresses[AbiLayout.SLOT_TRIANGLES] >>> 2);
  words.set(topology.stretch, addresses[AbiLayout.SLOT_STRETCH_EDGES] >>> 2);
  words.set(topology.bend, addresses[AbiLayout.SLOT_BEND_EDGES] >>> 2);
  if (render.uv && render.tangents) floats.set(render.uv, addresses[AbiLayout.SLOT_UV] >>> 2);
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
  if (isProxy)
    bindProxy(render, topology, restWorld, winding, words, floats, addresses[AbiLayout.SLOT_RENDER_MAP] >>> 2);
  const { localPositions, renderMap, joints, weights } = topology;
  const start = addresses[AbiLayout.SLOT_REST] >>> 2;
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
    const tanStart = addresses[AbiLayout.SLOT_REST_TANGENTS] >>> 2;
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
  for (let i = 0, p = addresses[AbiLayout.SLOT_TARGETS] >>> 2; i < targets.length; i++, p += AbiLayout.STRIDE_TARGET) {
    const v = targets[i];
    const id = renderMap[v];
    const locked = inactive?.has(id);
    words[p + AbiLayout.TARGET_PARTICLE] = id;
    floats[p + AbiLayout.TARGET_MAX_DISTANCE] = locked ? 0 : (cfg?.maxDistances?.[v] ?? Infinity);
    floats[p + AbiLayout.TARGET_BACKSTOP_DISTANCE] = locked ? 0 : (cfg?.backstopDistances?.[v] ?? 0);
    floats[p + AbiLayout.TARGET_BACKSTOP_RADIUS] = locked ? 0 : (cfg?.backstopRadii?.[v] ?? 0);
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
  for (
    let i = 0, n = pins.length, off = addresses[AbiLayout.SLOT_PINS] >>> 2;
    i < n;
    i++, off += AbiLayout.STRIDE_PIN
  ) {
    const pin = pins[i];
    const dyn = coupling > 0 && isActiveDynamicBody(pin.dynamicBody);
    words[off + AbiLayout.PIN_PARTICLE] = dyn ? (pin.particle | AbiLayout.PIN_DYNAMIC_FLAG) >>> 0 : pin.particle;
    if (snap) floats[off + AbiLayout.PIN_WEIGHT] = pin.weight;
    if (!pin.target.destroyed) writeEntityPoint(pin.target, pin.local, frame, floats, off + AbiLayout.PIN_CURRENT);
    else if (snap)
      writeEntityPoint(
        ownerEntity,
        _point.copyFromArray(localPos, pin.particle * 3),
        frame,
        floats,
        off + AbiLayout.PIN_CURRENT
      );
    if (syncFloats(floats, off + AbiLayout.PIN_PREVIOUS, off + AbiLayout.PIN_CURRENT, 3, snap)) moved = true;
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
  for (let i = 0, p = addresses[AbiLayout.SLOT_TARGETS] >>> 2; i < targets.length; i++, p += AbiLayout.STRIDE_TARGET) {
    const v = targets[i];
    const me = (resolveSkinMatrix(mats, top.joints!, top.weights!, v) ?? _blend).elements;
    const li = 3 * top.renderMap[v];
    const lx = top.localPositions[li];
    const ly = top.localPositions[li + 1];
    const lz = top.localPositions[li + 2];
    floats[p + AbiLayout.TARGET_CURRENT] = lx * me[0] + ly * me[4] + lz * me[8] + me[12];
    floats[p + AbiLayout.TARGET_CURRENT + 1] = lx * me[1] + ly * me[5] + lz * me[9] + me[13];
    floats[p + AbiLayout.TARGET_CURRENT + 2] = lx * me[2] + ly * me[6] + lz * me[10] + me[14];
    const backstop = floats[p + AbiLayout.TARGET_BACKSTOP_RADIUS] > 0;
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
      floats[p + AbiLayout.TARGET_CURRENT_NORMAL] = rx * inv;
      floats[p + AbiLayout.TARGET_CURRENT_NORMAL + 1] = ry * inv;
      floats[p + AbiLayout.TARGET_CURRENT_NORMAL + 2] = rz * inv;
    }
    if (syncFloats(floats, p + AbiLayout.TARGET_PREVIOUS, p + AbiLayout.TARGET_CURRENT, 3, snap)) moved = true;
    if (
      backstop &&
      syncFloats(floats, p + AbiLayout.TARGET_PREVIOUS_NORMAL, p + AbiLayout.TARGET_CURRENT_NORMAL, 3, snap)
    )
      moved = true;
  }
  return moved;
}

export function sampleReferencePose(views: ClothMemoryViews, ref: Entity, continuous: boolean): boolean {
  const base = views.addresses[AbiLayout.SLOT_PARAMS] >>> 2;
  const pivotOff = base + AbiLayout.PARAM_CURRENT_PIVOT;
  ref.transform.worldPosition.copyToArray(views.floats, pivotOff);
  ref.transform.worldRotationQuaternion.copyToArray(views.floats, base + AbiLayout.PARAM_CURRENT_ROTATION);
  return syncFloats(
    views.floats,
    base + AbiLayout.PARAM_PREVIOUS_PIVOT,
    pivotOff,
    AbiLayout.PARAM_CURRENT_PIVOT - AbiLayout.PARAM_PREVIOUS_PIVOT,
    !continuous
  );
}

export function writeParams(
  views: ClothMemoryViews,
  params: Cloth,
  inertiaActive: boolean,
  frame: ClothSimFrame | null
): void {
  if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const { floats, addresses } = views;
  const base = addresses[AbiLayout.SLOT_PARAMS] >>> 2;
  writeDir(params.gravity, frame, floats, base + AbiLayout.PARAM_GRAVITY);
  writeDir(params.windVelocity, frame, floats, base + AbiLayout.PARAM_WIND);
  floats[base + AbiLayout.PARAM_TURBULENCE] = params.turbulence;
  floats[base + AbiLayout.PARAM_DRAG] = params.drag;
  floats[base + AbiLayout.PARAM_LIFT] = params.lift;
  floats[base + AbiLayout.PARAM_DAMPING] = params.damping;
  floats[base + AbiLayout.PARAM_DENSITY] = params.surfaceDensity;
  floats[base + AbiLayout.PARAM_STRETCH_COMPLIANCE] = params.stretchCompliance;
  floats[base + AbiLayout.PARAM_BEND_COMPLIANCE] = params.bendCompliance;
  floats[base + AbiLayout.PARAM_TETHER_SLACK] = params.tetherSlack;
  floats[base + AbiLayout.PARAM_MARGIN] = params.collisionMargin;
  floats[base + AbiLayout.PARAM_FREQUENCY] = params.solverFrequency;
  const applyInertia = inertiaActive || frame !== null;
  floats[base + AbiLayout.PARAM_INERTIA_SCALE] = applyInertia ? params.inertiaScale : 1;
  floats[base + AbiLayout.PARAM_MAX_SPEED] = params.maxSpeed;
  floats[base + AbiLayout.PARAM_COLLISION_MASS_SCALE] = params.collisionMassScale;
  floats[base + AbiLayout.PARAM_COMPRESSION_COMPLIANCE] = params.compressionCompliance ?? -1;
  floats[base + AbiLayout.PARAM_TETHER_STIFFNESS] = params.tetherStiffness;
  if (applyInertia) {
    params.linearInertia.copyToArray(floats, base + AbiLayout.PARAM_LINEAR_INERTIA);
    floats[base + AbiLayout.PARAM_ANGULAR_INERTIA] = params.angularInertia;
    floats[base + AbiLayout.PARAM_CENTRIFUGAL_INERTIA] = params.centrifugalInertia;
  } else floats.fill(1, base + AbiLayout.PARAM_LINEAR_INERTIA, base + AbiLayout.PARAM_CENTRIFUGAL_INERTIA + 1);
  floats[base + AbiLayout.PARAM_VIRTUAL_PARTICLES] = params.virtualParticles ? 1 : 0;
  floats[base + AbiLayout.PARAM_SLEEP_THRESHOLD] = params.sleepThreshold;
  floats[base + AbiLayout.PARAM_SELF_COLLISION_DISTANCE] = params.selfCollisionDistance;
  floats[base + AbiLayout.PARAM_SELF_COLLISION_STIFFNESS] = params.selfCollisionStiffness;
  floats[base + AbiLayout.PARAM_CONTINUOUS_COLLISION] = params.continuousCollision ? 1 : 0;
  floats[base + AbiLayout.PARAM_SHEAR_COMPLIANCE] = params.shearCompliance;
  floats[base + AbiLayout.PARAM_ANIM_DRIVE_STIFFNESS] = params.animDriveStiffness;
  floats[base + AbiLayout.PARAM_BLEND_WEIGHT] = params.blendWeight;
  floats[base + AbiLayout.PARAM_MAX_UPWARD_SPEED] = params.maxUpwardSpeed;
  floats[base + AbiLayout.PARAM_SELF_COLLISION_FRICTION] = params.selfCollisionFriction;
  floats[base + AbiLayout.PARAM_RIGID_BODY_COUPLING] = params.rigidBodyCoupling;
  writeDir(params.externalForce, frame, floats, base + AbiLayout.PARAM_EXTERNAL_FORCE);
  floats[base + AbiLayout.PARAM_CONSTRAINT_ITERATIONS] = params.constraintIterations;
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
  pinCount: number,
  targetCount: number,
  colliderCount: number,
  t: number
): void {
  const { floats, words, addresses } = views;
  if (inertiaActive) {
    const p = (addresses[AbiLayout.SLOT_PARAMS] >>> 2) + AbiLayout.PARAM_PREVIOUS_PIVOT;
    const pivotDelta = AbiLayout.PARAM_CURRENT_PIVOT - AbiLayout.PARAM_PREVIOUS_PIVOT;
    const pivotRotOff = AbiLayout.PARAM_PREVIOUS_ROTATION - AbiLayout.PARAM_PREVIOUS_PIVOT;
    stepVec(floats, p, pivotDelta, 3, t);
    stepQuat(floats, p + pivotRotOff, pivotDelta, t);
  }
  const pinDelta = AbiLayout.PIN_CURRENT - AbiLayout.PIN_PREVIOUS;
  for (
    let i = 0, p = (addresses[AbiLayout.SLOT_PINS] >>> 2) + AbiLayout.PIN_PREVIOUS;
    i < pinCount;
    i++, p += AbiLayout.STRIDE_PIN
  )
    stepVec(floats, p, pinDelta, 3, t);
  const targetDelta = AbiLayout.TARGET_CURRENT - AbiLayout.TARGET_PREVIOUS;
  const normalOff = AbiLayout.TARGET_PREVIOUS_NORMAL - AbiLayout.TARGET_PREVIOUS;
  const normalDelta = AbiLayout.TARGET_CURRENT_NORMAL - AbiLayout.TARGET_PREVIOUS_NORMAL;
  for (
    let i = 0, p = (addresses[AbiLayout.SLOT_TARGETS] >>> 2) + AbiLayout.TARGET_PREVIOUS;
    i < targetCount;
    i++, p += AbiLayout.STRIDE_TARGET
  ) {
    stepVec(floats, p, targetDelta, 3, t);
    stepVec(floats, p + normalOff, normalDelta, 3, t);
  }
  const colDelta = AbiLayout.COLLIDER_CURRENT_CENTER - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  const colRotOff = AbiLayout.COLLIDER_PREVIOUS_ROTATION - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  const colDimsOff = AbiLayout.COLLIDER_PREVIOUS_DIMS - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  const colCurDimsOff = AbiLayout.COLLIDER_CURRENT_DIMS - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  const colEndOff = AbiLayout.STRIDE_COLLIDER - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  for (
    let i = 0, p = (addresses[AbiLayout.SLOT_COLLIDERS] >>> 2) + AbiLayout.COLLIDER_PREVIOUS_CENTER;
    i < colliderCount;
    i++, p += AbiLayout.STRIDE_COLLIDER
  ) {
    stepVec(floats, p, colDelta, 3, t);
    if (
      t !== 1 &&
      (words[p - AbiLayout.COLLIDER_PREVIOUS_CENTER] & AbiLayout.COLLIDER_KIND_MASK) < AbiLayout.COLLIDER_KIND_CONVEX
    )
      stepVec(floats, p + colDimsOff, colDelta, 3, t);
    else floats.copyWithin(p + colDimsOff, p + colCurDimsOff, p + colEndOff);
    stepQuat(floats, p + colRotOff, colDelta, t);
  }
}
