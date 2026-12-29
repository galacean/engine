import { Entity, Matrix, Quaternion, SkinnedMeshRenderer, Vector3 } from "@galacean/engine";
import type { Cloth, ClothSkinnedConstraints } from "./Cloth";
import * as AbiLayout from "./ClothAbiLayout";
import type { ClothStepViews, ClothTopologyBuffers } from "./ClothBackend";
import { bindProxy } from "./ClothBaking";
import type { ClothSimFrame } from "./ClothFrame";
import { lerpSimFrame, mulAdj3, samplePointMatrix, skinBoneToSimMatrix, writeDir, writePoint } from "./ClothFrame";
import type { ClothSurface, ClothTopology } from "./TopologyBaker";

export type BoundPin = {
  particle: number;
  weight: number;
  target: Entity;
  local: Vector3;
};

const _point = new Vector3();
const _currentPoint = new Vector3();
const _previousToStep = new Quaternion();
const _currentToStep = new Quaternion();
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

export function writeShearSplit(views: ClothStepViews, top: ClothTopology, customShear: boolean): void {
  if (views.stateU32.length)
    views.stateU32[AbiLayout.STATE_SHEAR_SPLIT] = customShear ? top.shearStart : top.stretch.length / 2;
}

export function writeSimFrame(views: ClothStepViews, frame: ClothSimFrame, prev: ClothSimFrame): void {
  if (!views.stateU32.length) return;
  for (let i = 0; i < 3; i++) {
    views.stateF64[AbiLayout.STATE_ORIGIN_F64 + i] = frame[i];
    views.stateF64[AbiLayout.STATE_PREV_ORIGIN_F64 + i] = prev[i];
  }
  for (let i = 0; i < 4; i++) {
    views.stateF32[AbiLayout.STATE_ROTATION + i] = frame[3 + i];
    views.stateF32[AbiLayout.STATE_PREV_ROTATION + i] = prev[3 + i];
  }
  views.stateU32[AbiLayout.STATE_LOCAL_SPACE] = 1;
}

export function writeTopologyBuffers(
  topo: ClothTopologyBuffers,
  topology: ClothTopology,
  render: ClothSurface,
  isProxy: boolean
): void {
  if (isProxy) {
    const simTris = topology.triangles;
    const dst = topo.simTriangles;
    for (let i = 0, n = simTris.length; i < n; i++) dst[i] = topology.renderMap[simTris[i]];
  } else topo.renderMap.set(topology.renderMap);
  const range = topo.activeTriangleRange;
  if (range) {
    range[0] = topology.activeTriangleStart;
    range[1] = topology.activeTriangleEnd;
  }
  topo.normalGroups.set(render.normalGroups);
  topo.triangles.set(render.triangles);
  topo.stretchEdges.set(topology.stretch);
  topo.bendEdges.set(topology.bend);
  if (render.uv) topo.uv.set(render.uv);
}

// Newly bound anchors have no previous sample. Hold descendants in reference space
// and independent entities in world space when seeding the consumed pose.
type MovingReference = { entity: Entity; current: ClothSimFrame };
function anchorFrame(entity: Entity | null, frame: ClothSimFrame | null, reference?: MovingReference) {
  if (reference) {
    for (let node = entity; node; node = node.parent) if (node === reference.entity) return reference.current;
  }
  return frame;
}

function updateSkinMatrices(
  mats: Matrix[],
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  f: ClothSimFrame | null,
  reference?: MovingReference
): Matrix[] {
  for (let j = 0, n = skin.bones.length; j < n; j++) {
    const bone = skin.bones[j];
    const bind = skin.inverseBindMatrices[j];
    const out = (mats[j] ||= new Matrix());
    if (f) skinBoneToSimMatrix(bone, bind, anchorFrame(bone, f, reference)!, out);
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

export function writeRestPositions(
  restOut: Float32Array,
  topology: ClothTopology,
  skin: SkinnedMeshRenderer["skin"],
  skinMats: Matrix[],
  restWorld: Matrix,
  frame: ClothSimFrame | null
): void {
  const { localPositions, renderMap, joints, weights } = topology;
  const count = localPositions.length / 3;
  const mats = skin && joints && weights ? updateSkinMatrices(skinMats, skin, frame) : null;
  // Baking numbers particles by first occurrence. Each welded particle uses the first vertex's skin.
  for (let v = 0, p = 0, n = mats ? renderMap.length : count; v < n; v++) {
    if (mats && renderMap[v] !== p) continue;
    _point.copyFromArray(localPositions, p * 3);
    const m = mats ? resolveSkinMatrix(mats, joints!, weights!, v) : null;
    if (m) Vector3.transformToVec3(_point, m, _point);
    else Vector3.transformCoordinate(_point, restWorld, _point);
    _point.copyToArray(restOut, p * 3);
    p++;
  }
}

export function writeRestPose(
  topo: ClothTopologyBuffers,
  topology: ClothTopology,
  render: ClothSurface,
  skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
  skinMats: Matrix[],
  restWorld: Matrix,
  winding: number,
  isProxy: boolean,
  frame: ClothSimFrame | null = null
): void {
  if (isProxy) bindProxy(render, topology, restWorld, winding, topo.renderMap, topo.renderMapF32);
  writeRestPositions(topo.rest, topology, skin, skinMats, restWorld, frame);
  const localTan = render.tangents;
  if (localTan) {
    const tanOut = topo.restTangents;
    for (let i = 0, n = localTan.length; i < n; i += 4) {
      Vector3.transformNormal(_point.copyFromArray(localTan, i), restWorld, _point);
      _point.normalize().copyToArray(tanOut, i);
      tanOut[i + 3] = localTan[i + 3] * winding;
    }
  }
}

export function writeTargetConfigs(
  views: ClothStepViews,
  targets: number[],
  { renderMap, activeMask }: ClothTopology,
  constraints: ClothSkinnedConstraints | null,
  start: number,
  constrainedCount: number
): void {
  const { targets: floats, targetsU32: words } = views;
  for (let i = start, p = start * AbiLayout.STRIDE_TARGET; i < targets.length; i++, p += AbiLayout.STRIDE_TARGET) {
    const v = targets[i];
    const id = renderMap[v];
    const free = i >= constrainedCount;
    const locked = !free && activeMask?.[id] === 0;
    const limits = free || locked ? null : constraints;
    words[p + AbiLayout.TARGET_PARTICLE] = id;
    floats[p + AbiLayout.TARGET_MAX_DISTANCE] = locked ? 0 : (limits?.maxDistances?.[v] ?? Infinity);
    floats[p + AbiLayout.TARGET_BACKSTOP_DISTANCE] = limits?.backstopDistances?.[v] ?? 0;
    floats[p + AbiLayout.TARGET_BACKSTOP_RADIUS] = limits?.backstopRadii?.[v] ?? 0;
  }
}

export function samplePins(
  views: ClothStepViews,
  pins: BoundPin[],
  snap: boolean,
  frame: ClothSimFrame | null,
  ownerEntity: Entity,
  localPos: number[],
  reference?: MovingReference,
  map?: Uint32Array
): boolean {
  const { pins: floats, pinsU32: words } = views;
  let lastTarget: Entity | undefined;
  let world!: ArrayLike<number>;
  let pinFrame = frame;
  let moved = false;
  for (let i = 0, n = pins.length, off = 0; i < n; i++, off += AbiLayout.STRIDE_PIN) {
    const pin = pins[i];
    if (snap) {
      words[off + AbiLayout.PIN_PARTICLE] = map ? map[pin.particle] : pin.particle;
      floats[off + AbiLayout.PIN_WEIGHT] = pin.weight;
    }
    const missing = pin.target.destroyed;
    if (!missing || snap) {
      const target = missing ? ownerEntity : pin.target;
      const local = missing ? _point.copyFromArray(localPos, pin.particle * 3) : pin.local;
      if (target !== lastTarget) {
        lastTarget = target;
        pinFrame = anchorFrame(target, frame, reference);
        world = samplePointMatrix(target, pinFrame);
      }
      writePoint(world, local, pinFrame, floats, off + AbiLayout.PIN_CURRENT);
    }
    if (syncFloats(floats, off + AbiLayout.PIN_PREVIOUS, off + AbiLayout.PIN_CURRENT, 3, snap)) moved = true;
  }
  return moved;
}

export function sampleTargets(
  views: ClothStepViews,
  targets: number[],
  top: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  skinMats: Matrix[],
  snap: boolean,
  frame: ClothSimFrame | null,
  reference?: MovingReference
): boolean {
  const mats = updateSkinMatrices(skinMats, skin, frame, reference);
  const { joints, weights, renderMap, localPositions, normals } = top;
  const floats = views.targets;
  let moved = false;
  for (let i = 0, p = 0; i < targets.length; i++, p += AbiLayout.STRIDE_TARGET) {
    const v = targets[i];
    const me = (resolveSkinMatrix(mats, joints!, weights!, v) ?? _blend).elements;
    const li = 3 * renderMap[v];
    const lx = localPositions[li];
    const ly = localPositions[li + 1];
    const lz = localPositions[li + 2];
    floats[p + AbiLayout.TARGET_CURRENT] = lx * me[0] + ly * me[4] + lz * me[8] + me[12];
    floats[p + AbiLayout.TARGET_CURRENT + 1] = lx * me[1] + ly * me[5] + lz * me[9] + me[13];
    floats[p + AbiLayout.TARGET_CURRENT + 2] = lx * me[2] + ly * me[6] + lz * me[10] + me[14];
    const backstop = floats[p + AbiLayout.TARGET_BACKSTOP_RADIUS] > 0;
    if (backstop) {
      const ni = 3 * v;
      const nx = normals![ni];
      const ny = normals![ni + 1];
      const nz = normals![ni + 2];
      const det3 = mulAdj3(me, nx, ny, nz, true, _adjOut);
      const s = det3 < 0 ? -1 : 1;
      const rx = det3 !== 0 ? _adjOut[0] * s : nx * me[0] + ny * me[4] + nz * me[8];
      const ry = det3 !== 0 ? _adjOut[1] * s : nx * me[1] + ny * me[5] + nz * me[9];
      const rz = det3 !== 0 ? _adjOut[2] * s : nx * me[2] + ny * me[6] + nz * me[10];
      // Three Float32 factors at most, so their squared length fits in a JS number.
      const len = Math.sqrt(rx * rx + ry * ry + rz * rz);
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

export function sampleReferencePose(views: ClothStepViews, ref: Entity, continuous: boolean): boolean {
  const floats = views.params;
  ref.transform.worldPosition.copyToArray(floats, AbiLayout.PARAM_CURRENT_PIVOT);
  ref.transform.worldRotationQuaternion.copyToArray(floats, AbiLayout.PARAM_CURRENT_ROTATION);
  return syncFloats(
    floats,
    AbiLayout.PARAM_PREVIOUS_PIVOT,
    AbiLayout.PARAM_CURRENT_PIVOT,
    AbiLayout.PARAM_CURRENT_PIVOT - AbiLayout.PARAM_PREVIOUS_PIVOT,
    !continuous
  );
}

export function writeParams(
  views: ClothStepViews,
  params: Cloth,
  inertiaActive: boolean,
  frame: ClothSimFrame | null
): void {
  if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const floats = views.params;
  writeDir(params.gravity, frame, floats, AbiLayout.PARAM_GRAVITY);
  writeDir(params.windVelocity, frame, floats, AbiLayout.PARAM_WIND);
  floats[AbiLayout.PARAM_TURBULENCE] = params.turbulence;
  floats[AbiLayout.PARAM_DRAG] = params.drag;
  floats[AbiLayout.PARAM_LIFT] = params.lift;
  floats[AbiLayout.PARAM_DAMPING] = params.damping;
  floats[AbiLayout.PARAM_DENSITY] = params.surfaceDensity;
  floats[AbiLayout.PARAM_STRETCH_COMPLIANCE] = params.stretchCompliance;
  floats[AbiLayout.PARAM_BEND_COMPLIANCE] = params.bendCompliance;
  floats[AbiLayout.PARAM_TETHER_SLACK] = params.tetherSlack;
  floats[AbiLayout.PARAM_MARGIN] = params.collisionMargin;
  floats[AbiLayout.PARAM_FREQUENCY] = params.solverFrequency;
  const applyInertia = inertiaActive || frame !== null;
  floats[AbiLayout.PARAM_INERTIA_SCALE] = applyInertia ? params.inertiaScale : 1;
  floats[AbiLayout.PARAM_MAX_SPEED] = params.maxSpeed;
  floats[AbiLayout.PARAM_COMPRESSION_COMPLIANCE] = params.compressionCompliance ?? -1;
  floats[AbiLayout.PARAM_TETHER_STIFFNESS] = params.tetherStiffness;
  if (applyInertia) {
    params.linearInertia.copyToArray(floats, AbiLayout.PARAM_LINEAR_INERTIA);
    floats[AbiLayout.PARAM_ANGULAR_INERTIA] = params.angularInertia;
    floats[AbiLayout.PARAM_CENTRIFUGAL_INERTIA] = params.centrifugalInertia;
  } else floats.fill(1, AbiLayout.PARAM_LINEAR_INERTIA, AbiLayout.PARAM_CENTRIFUGAL_INERTIA + 1);
  floats[AbiLayout.PARAM_SLEEP_THRESHOLD] = params.sleepThreshold;
  floats[AbiLayout.PARAM_SELF_COLLISION_DISTANCE] = params.selfCollisionDistance;
  floats[AbiLayout.PARAM_SELF_COLLISION_STIFFNESS] = params.selfCollisionStiffness;
  floats[AbiLayout.PARAM_CONTINUOUS_COLLISION] = params.continuousCollision ? 1 : 0;
  floats[AbiLayout.PARAM_SHEAR_COMPLIANCE] = params.shearCompliance;
  floats[AbiLayout.PARAM_BLEND_WEIGHT] = params.blendWeight;
  writeDir(params.externalForce, frame, floats, AbiLayout.PARAM_EXTERNAL_FORCE);
  floats[AbiLayout.PARAM_CONSTRAINT_ITERATIONS] = params.constraintIterations;
}

function stepVec(floats: Float32Array, dst: number, curOff: number, t: number): void {
  if (t === 1) {
    for (let j = 0; j < 3; j++) floats[dst + j] = floats[dst + curOff + j];
  } else for (let j = 0; j < 3; j++) floats[dst + j] += (floats[dst + curOff + j] - floats[dst + j]) * t;
}

function stepQuat(floats: Float32Array, dst: number, curOff: number, t: number): void {
  if (t === 1) floats.copyWithin(dst, dst + curOff, dst + curOff + 4);
  else {
    Quaternion.slerp(_q0.copyFromArray(floats, dst), _q1.copyFromArray(floats, dst + curOff), t, _q0);
    _q0.copyToArray(floats, dst);
  }
}

export function advanceHistory(
  views: ClothStepViews,
  inertiaActive: boolean,
  pinCount: number,
  targetCount: number,
  colliderCount: number,
  t: number,
  prevFrame: ClothSimFrame | null,
  frame: ClothSimFrame | null
): void {
  if (inertiaActive) {
    const p = AbiLayout.PARAM_PREVIOUS_PIVOT;
    const pivotDelta = AbiLayout.PARAM_CURRENT_PIVOT - AbiLayout.PARAM_PREVIOUS_PIVOT;
    const pivotRotOff = AbiLayout.PARAM_PREVIOUS_ROTATION - AbiLayout.PARAM_PREVIOUS_PIVOT;
    stepVec(views.params, p, pivotDelta, t);
    stepQuat(views.params, p + pivotRotOff, pivotDelta, t);
  }
  const pinDelta = AbiLayout.PIN_CURRENT - AbiLayout.PIN_PREVIOUS;
  for (let i = 0, p = AbiLayout.PIN_PREVIOUS; i < pinCount; i++, p += AbiLayout.STRIDE_PIN)
    stepVec(views.pins, p, pinDelta, t);
  const targetDelta = AbiLayout.TARGET_CURRENT - AbiLayout.TARGET_PREVIOUS;
  const normalOff = AbiLayout.TARGET_PREVIOUS_NORMAL - AbiLayout.TARGET_PREVIOUS;
  const normalDelta = AbiLayout.TARGET_CURRENT_NORMAL - AbiLayout.TARGET_PREVIOUS_NORMAL;
  for (let i = 0, p = AbiLayout.TARGET_PREVIOUS; i < targetCount; i++, p += AbiLayout.STRIDE_TARGET) {
    stepVec(views.targets, p, targetDelta, t);
    stepVec(views.targets, p + normalOff, normalDelta, t);
  }
  const rotateColliders =
    colliderCount > 0 &&
    t < 1 &&
    prevFrame &&
    frame &&
    (prevFrame[3] !== frame[3] || prevFrame[4] !== frame[4] || prevFrame[5] !== frame[5] || prevFrame[6] !== frame[6]);
  if (prevFrame && frame) {
    if (t === 1) prevFrame.set(frame);
    else {
      if (rotateColliders) _previousToStep.copyFromArray(prevFrame, 3);
      lerpSimFrame(prevFrame, frame, t, prevFrame);
      if (rotateColliders) {
        const inverseStep = _q0.copyFromArray(prevFrame, 3).conjugate();
        Quaternion.multiply(inverseStep, _previousToStep, _previousToStep);
        Quaternion.multiply(inverseStep, _currentToStep.copyFromArray(frame, 3), _currentToStep);
      }
    }
  }
  const colDelta = AbiLayout.COLLIDER_CURRENT_CENTER - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  const colRotOff = AbiLayout.COLLIDER_PREVIOUS_ROTATION - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  const colDimsOff = AbiLayout.COLLIDER_PREVIOUS_DIMS - AbiLayout.COLLIDER_PREVIOUS_CENTER;
  for (let i = 0, p = AbiLayout.COLLIDER_PREVIOUS_CENTER; i < colliderCount; i++, p += AbiLayout.STRIDE_COLLIDER) {
    const data = views.colliders;
    if (rotateColliders) {
      // Interpolate both poses in the consumed frame. The linearly interpolated origin cancels.
      _point.copyFromArray(data, p).transformByQuat(_previousToStep);
      _currentPoint.copyFromArray(data, p + colDelta).transformByQuat(_currentToStep);
      Vector3.lerp(_point, _currentPoint, t, _point);
      _point.copyToArray(data, p);
      Quaternion.multiply(_previousToStep, _q0.copyFromArray(data, p + colRotOff), _q0);
      Quaternion.multiply(_currentToStep, _q1.copyFromArray(data, p + colRotOff + colDelta), _q1);
      Quaternion.slerp(_q0, _q1, t, _q0);
      _q0.copyToArray(data, p + colRotOff);
    } else {
      stepVec(data, p, colDelta, t);
      stepQuat(data, p + colRotOff, colDelta, t);
    }
    stepVec(data, p + colDimsOff, colDelta, t);
  }
}
