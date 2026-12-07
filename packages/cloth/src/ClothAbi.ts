import { DynamicCollider, Entity, Matrix, Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import type { Cloth } from "./Cloth";
import * as A from "./ClothAbiLayout";
import { bindProxy } from "./ClothBvh";
import { ClothSimFrame, skinBoneToSimMatrix, worldDirToSim, writeEntityPoint } from "./ClothFrame";
import type { ClothTopology } from "./TopologyBaker";

export interface ClothMemoryViews {
  addresses: Uint32Array;
  bytes: Uint8Array;
  floats: Float32Array;
  words: Uint32Array;
  doubles: Float64Array;
  vertices: Float32Array;
  bounds: Float32Array;
}

export type BoundPin = {
  particle: number;
  weight: number;
  target: Entity;
  local: Vector3;
  dynamicBody: DynamicCollider | null;
};

export type ClothParamsSource = Cloth;
export interface ClothTargetSamples {
  maxDistances?: readonly number[] | Float32Array;
  backstopDistances?: readonly number[] | Float32Array;
  backstopRadii?: readonly number[] | Float32Array;
}

const _point = new Vector3();
const _blend = new Matrix();
const _q0 = new Quaternion();
const _q1 = new Quaternion();

function syncFloats(floats: Float32Array, prev: number, cur: number, n: number, snap: boolean): boolean {
  if (snap) {
    floats.copyWithin(prev, cur, cur + n);
    return false;
  }
  for (let j = 0; j < n; j++) if (floats[prev + j] !== floats[cur + j]) return true;
  return false;
}

export function writeSimFrame(
  views: ClothMemoryViews,
  frame: ClothSimFrame,
  prevFrame: ClothSimFrame,
  localSpace: boolean
): void {
  const { addresses, doubles, floats, words } = views,
    stateByte = addresses[A.SLOT_STATE];
  if (!stateByte) return;
  const d = stateByte >>> 3,
    f = stateByte >>> 2;
  for (let i = 0; i < 3; i++) {
    doubles[d + A.STATE_ORIGIN_F64 + i] = frame[i];
    doubles[d + A.STATE_PREV_ORIGIN_F64 + i] = prevFrame[i];
  }
  for (let i = 0; i < 4; i++) {
    floats[f + A.STATE_ROTATION + i] = frame[3 + i];
    floats[f + A.STATE_PREV_ROTATION + i] = prevFrame[3 + i];
  }
  words[f + A.STATE_LOCAL_SPACE] = localSpace ? 1 : 0;
}

export function writeTopologyBuffers(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  isProxy: boolean
): void {
  const { words, addresses, floats } = views,
    { renderMap, stretch, bend } = topology,
    { normalGroups, triangles, uv, tangents } = render;
  if (isProxy) {
    const simTris = topology.triangles,
      dst = addresses[A.SLOT_SIM_TRIANGLES] >>> 2;
    for (let i = 0, n = simTris.length; i < n; i++) words[dst + i] = renderMap[simTris[i]];
  } else words.set(renderMap, addresses[A.SLOT_RENDER_MAP] >>> 2);
  words.set(normalGroups, addresses[A.SLOT_NORMAL_GROUPS] >>> 2);
  words.set(triangles, addresses[A.SLOT_TRIANGLES] >>> 2);
  words.set(stretch, addresses[A.SLOT_STRETCH_EDGES] >>> 2);
  words.set(bend, addresses[A.SLOT_BEND_EDGES] >>> 2);
  if (uv && tangents) floats.set(uv, addresses[A.SLOT_UV] >>> 2);
}

function updateSkinMatrices(
  matrices: Matrix[],
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  frame: ClothSimFrame | null = null
): Matrix[] {
  for (let j = 0, n = skin.bones.length; j < n; j++) {
    const bone = skin.bones[j],
      bind = skin.inverseBindMatrices[j],
      out = (matrices[j] ||= new Matrix());
    if (frame) skinBoneToSimMatrix(bone, bind, frame, out);
    else if (bone) Matrix.multiply(bone.transform.worldMatrix, bind, out);
    else out.copyFrom(bind);
  }
  return matrices;
}

function resolveSkinMatrix(
  matrices: Matrix[],
  joints: Float32Array,
  weights: Float32Array,
  vertex: number
): Matrix | null {
  const base = 4 * vertex;
  if (weights[base] === 1 && weights[base + 1] === 0 && weights[base + 2] === 0 && weights[base + 3] === 0)
    return matrices[joints[base]];
  const elements = _blend.elements;
  elements.fill(0);
  let weighted = false;
  for (let k = base; k < base + 4; k++) {
    const w = weights[k];
    if (!w) continue;
    weighted = true;
    const m = matrices[joints[k]].elements;
    for (let j = 0; j < 16; j++) elements[j] += w * m[j];
  }
  return weighted ? _blend : null;
}

export function writeRestPose(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
  skinMatrices: Matrix[],
  restWorld: Matrix,
  winding: number,
  isProxy: boolean,
  frame: ClothSimFrame | null = null
): void {
  const { words, floats, addresses } = views,
    { localPositions, renderMap, joints, weights } = topology,
    localTangents = render.tangents;
  if (isProxy) bindProxy(render, topology, restWorld, winding, words, floats, addresses[A.SLOT_RENDER_MAP] >>> 2);
  const start = addresses[A.SLOT_REST] >>> 2,
    count = localPositions.length / 3,
    point = _point;
  let matrices: Matrix[] | null = null,
    first: Int32Array | null = null;
  if (skin && joints && weights) {
    matrices = updateSkinMatrices(skinMatrices, skin, frame);
    first = new Int32Array(count).fill(-1);
    for (let v = 0, n = renderMap.length; v < n; v++) if (first[renderMap[v]] === -1) first[renderMap[v]] = v;
  }
  for (let p = 0; p < count; p++) {
    point.copyFromArray(localPositions, p * 3);
    const v = first ? first[p] : -1,
      m = v !== -1 ? resolveSkinMatrix(matrices!, joints!, weights!, v) : null;
    if (m) Vector3.transformToVec3(point, m, point);
    else Vector3.transformCoordinate(point, restWorld, point);
    point.copyToArray(floats, start + p * 3);
  }
  if (localTangents) {
    const tanStart = addresses[A.SLOT_REST_TANGENTS] >>> 2;
    for (let i = 0, n = localTangents.length; i < n; i += 4) {
      point.copyFromArray(localTangents, i);
      Vector3.transformNormal(point, restWorld, point);
      point.normalize().copyToArray(floats, tanStart + i);
      floats[tanStart + i + 3] = localTangents[i + 3] * winding;
    }
  }
}

export function writeTargetConfigs(
  views: ClothMemoryViews,
  targets: number[],
  renderMap: Uint32Array,
  config: ClothTargetSamples | null,
  inactive?: Set<number> | null
): void {
  const { words, floats, addresses } = views;
  for (let i = 0, p = addresses[A.SLOT_TARGETS] >>> 2; i < targets.length; i++, p += A.STRIDE_TARGET) {
    const v = targets[i],
      id = renderMap[v],
      locked = inactive?.has(id);
    words[p + A.TARGET_PARTICLE] = id;
    floats[p + A.TARGET_MAX_DISTANCE] = locked ? 0 : (config?.maxDistances?.[v] ?? Infinity);
    floats[p + A.TARGET_BACKSTOP_DISTANCE] = locked ? 0 : (config?.backstopDistances?.[v] ?? 0);
    floats[p + A.TARGET_BACKSTOP_RADIUS] = locked ? 0 : (config?.backstopRadii?.[v] ?? 0);
  }
}

export function samplePins(
  views: ClothMemoryViews,
  pins: BoundPin[],
  snap: boolean,
  coupling: number,
  frame: ClothSimFrame | null,
  ownerEntity: Entity,
  localPositions: number[]
): boolean {
  const { words, floats, addresses } = views;
  let moved = false;
  for (let i = 0, n = pins.length, offset = addresses[A.SLOT_PINS] >>> 2; i < n; i++, offset += A.STRIDE_PIN) {
    const pin = pins[i],
      dyn = pin.dynamicBody && !pin.dynamicBody.destroyed && !pin.dynamicBody.isKinematic && coupling > 0;
    words[offset + A.PIN_PARTICLE] = dyn ? (pin.particle | A.PIN_DYNAMIC_FLAG) >>> 0 : pin.particle;
    if (snap) floats[offset + A.PIN_WEIGHT] = pin.weight;
    if (!pin.target.destroyed) writeEntityPoint(pin.target, pin.local, frame, floats, offset + A.PIN_CURRENT);
    else if (snap) {
      writeEntityPoint(
        ownerEntity,
        _point.copyFromArray(localPositions, pin.particle * 3),
        frame,
        floats,
        offset + A.PIN_CURRENT
      );
    }
    if (syncFloats(floats, offset + A.PIN_PREVIOUS, offset + A.PIN_CURRENT, 3, snap)) moved = true;
  }
  return moved;
}

export function sampleTargets(
  views: ClothMemoryViews,
  targets: number[],
  topology: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  skinMatrices: Matrix[],
  snap: boolean,
  frame: ClothSimFrame | null = null
): boolean {
  const { joints, weights, normals, renderMap, localPositions } = topology,
    matrices = updateSkinMatrices(skinMatrices, skin, frame),
    { floats, addresses } = views;
  let moved = false;
  for (let i = 0, p = addresses[A.SLOT_TARGETS] >>> 2; i < targets.length; i++, p += A.STRIDE_TARGET) {
    const v = targets[i],
      me = (resolveSkinMatrix(matrices, joints!, weights!, v) ?? _blend).elements,
      li = 3 * renderMap[v],
      lx = localPositions[li],
      ly = localPositions[li + 1],
      lz = localPositions[li + 2];
    const [e0, e1, e2, , e4, e5, e6, , e8, e9, e10] = me;
    floats[p + A.TARGET_CURRENT] = lx * e0 + ly * e4 + lz * e8 + me[12];
    floats[p + A.TARGET_CURRENT + 1] = lx * e1 + ly * e5 + lz * e9 + me[13];
    floats[p + A.TARGET_CURRENT + 2] = lx * e2 + ly * e6 + lz * e10 + me[14];
    const backstop = floats[p + A.TARGET_BACKSTOP_RADIUS] > 0;
    if (backstop) {
      const c00 = e5 * e10 - e6 * e9,
        c10 = e6 * e8 - e4 * e10,
        c20 = e4 * e9 - e5 * e8,
        det3 = e0 * c00 + e1 * c10 + e2 * c20;
      const ni = 3 * v,
        nx = normals![ni],
        ny = normals![ni + 1],
        nz = normals![ni + 2],
        s = det3 !== 0 ? (det3 < 0 ? -1 : 1) : 0;
      const rx = s
        ? (c00 * nx + (e9 * e2 - e10 * e1) * ny + (e1 * e6 - e2 * e5) * nz) * s
        : nx * e0 + ny * e4 + nz * e8;
      const ry = s
        ? (c10 * nx + (e10 * e0 - e8 * e2) * ny + (e2 * e4 - e0 * e6) * nz) * s
        : nx * e1 + ny * e5 + nz * e9;
      const rz = s
        ? (c20 * nx + (e8 * e1 - e9 * e0) * ny + (e0 * e5 - e1 * e4) * nz) * s
        : nx * e2 + ny * e6 + nz * e10;
      const len = Math.hypot(rx, ry, rz),
        inv = len > 0 ? 1 / len : 0;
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
  const { floats, addresses } = views,
    base = addresses[A.SLOT_PARAMS] >>> 2,
    p = base + A.PARAM_CURRENT_PIVOT;
  ref.transform.worldPosition.copyToArray(floats, p);
  ref.transform.worldRotationQuaternion.copyToArray(floats, p + 3);
  return syncFloats(floats, base + A.PARAM_PREVIOUS_PIVOT, p, 7, !continuous);
}

export function writeParams(
  views: ClothMemoryViews,
  params: ClothParamsSource,
  inertiaActive: boolean,
  frame: ClothSimFrame | null = null
): void {
  if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const { floats, addresses } = views,
    base = addresses[A.SLOT_PARAMS] >>> 2;
  const writeDir = (v: Readonly<Vector3>, offset: number) =>
    frame ? worldDirToSim(v.x, v.y, v.z, frame, floats, base + offset) : v.copyToArray(floats, base + offset);
  writeDir(params.gravity, A.PARAM_GRAVITY);
  writeDir(params.windVelocity, A.PARAM_WIND);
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
  writeDir(params.externalForce, A.PARAM_EXTERNAL_FORCE);
  floats[base + A.PARAM_CONSTRAINT_ITERATIONS] = params.constraintIterations;
}

export function advanceHistory(
  views: ClothMemoryViews,
  inertiaActive: boolean,
  pinCount: number,
  targetCount: number,
  colliderCount: number,
  t: number
): void {
  const { floats, words, addresses } = views,
    snap = t === 1;
  const stepVec = (dst: number, curOff: number, n: number) => {
    if (snap) floats.copyWithin(dst, dst + curOff, dst + curOff + n);
    else for (let j = 0; j < n; j++) floats[dst + j] += (floats[dst + curOff + j] - floats[dst + j]) * t;
  };
  const stepQuat = (dst: number, curOff: number) => {
    if (snap) floats.copyWithin(dst, dst + curOff, dst + curOff + 4);
    else {
      Quaternion.slerp(_q0.copyFromArray(floats, dst), _q1.copyFromArray(floats, dst + curOff), t, _q0);
      _q0.copyToArray(floats, dst);
    }
  };
  if (inertiaActive) {
    const p = (addresses[A.SLOT_PARAMS] >>> 2) + A.PARAM_PREVIOUS_PIVOT;
    stepVec(p, 7, 3);
    stepQuat(p + 3, 7);
  }
  for (let i = 0, p = (addresses[A.SLOT_PINS] >>> 2) + A.PIN_PREVIOUS; i < pinCount; i++, p += A.STRIDE_PIN)
    stepVec(p, 3, 3);
  for (
    let i = 0, p = (addresses[A.SLOT_TARGETS] >>> 2) + A.TARGET_PREVIOUS;
    i < targetCount;
    i++, p += A.STRIDE_TARGET
  ) {
    stepVec(p, 3, 3);
    stepVec(p + 6, 3, 3);
  }
  for (
    let i = 0, p = (addresses[A.SLOT_COLLIDERS] >>> 2) + A.COLLIDER_PREVIOUS_CENTER;
    i < colliderCount;
    i++, p += A.STRIDE_COLLIDER
  ) {
    stepVec(p, 10, 3);
    if (!snap && (words[p - A.COLLIDER_PREVIOUS_CENTER] & A.COLLIDER_KIND_MASK) < A.COLLIDER_KIND_CONVEX)
      stepVec(p + 7, 10, 3);
    else floats.copyWithin(p + 7, p + 17, p + 20);
    stepQuat(p + 3, 10);
  }
}
