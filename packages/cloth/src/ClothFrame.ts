import { Entity, Matrix, Quaternion, Vector3 } from "@galacean/engine";

/** Reference coordinate frame in which a Cloth component simulates particles and constraints. */
export enum ClothSimulationSpace {
  /** Simulates directly in world space. Best for batched ambient/static cloths near origin. */
  World = 0,
  /** Simulates in a floating-origin local space around the cloth reference entity, eliminating large-coordinate jitter. */
  Local = 1
}

/** Rigid pose representing the local simulation frame origin (`f64`) and orientation (`Q`), with precomputed inverse 3x3 rotation. */
export interface ClothSimFrame {
  ox: number;
  oy: number;
  oz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** Columns of R(Q) in f64 (rows of R(Q)^T), supporting both inverse world->local and forward local->world transforms. */
  invR: Float64Array;
}

const _chain: Entity[] = [];
const _matA = new Float64Array(16);
const _matB = new Float64Array(16);
const _world64 = new Float64Array(16);
const _tmpQ0 = new Quaternion();
const _tmpQ1 = new Quaternion();

export function createSimFrame(): ClothSimFrame {
  return {
    ox: 0,
    oy: 0,
    oz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    invR: new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1])
  };
}

export function copySimFrame(dst: ClothSimFrame, src: ClothSimFrame): void {
  dst.ox = src.ox;
  dst.oy = src.oy;
  dst.oz = src.oz;
  dst.qx = src.qx;
  dst.qy = src.qy;
  dst.qz = src.qz;
  dst.qw = src.qw;
  dst.invR.set(src.invR);
}

export function simFramesEqual(a: ClothSimFrame, b: ClothSimFrame): boolean {
  return (
    a.ox === b.ox && a.oy === b.oy && a.oz === b.oz && a.qx === b.qx && a.qy === b.qy && a.qz === b.qz && a.qw === b.qw
  );
}

function updateFrameBasis(frame: ClothSimFrame, qx: number, qy: number, qz: number, qw: number): void {
  const len = Math.hypot(qx, qy, qz, qw);
  if (len > 0 && Number.isFinite(len)) {
    const inv = qw < 0 ? -1 / len : 1 / len;
    qx *= inv;
    qy *= inv;
    qz *= inv;
    qw *= inv;
  } else {
    qx = 0;
    qy = 0;
    qz = 0;
    qw = 1;
  }
  frame.qx = qx;
  frame.qy = qy;
  frame.qz = qz;
  frame.qw = qw;

  const x2 = qx + qx,
    y2 = qy + qy,
    z2 = qz + qz;
  const xx = qx * x2,
    xy = qx * y2,
    xz = qx * z2;
  const yy = qy * y2,
    yz = qy * z2,
    zz = qz * z2;
  const wx = qw * x2,
    wy = qw * y2,
    wz = qw * z2;
  const r = frame.invR;
  // Column 0 of R / Row 0 of R^T
  r[0] = 1 - (yy + zz);
  r[1] = xy + wz;
  r[2] = xz - wy;
  // Column 1 of R / Row 1 of R^T
  r[3] = xy - wz;
  r[4] = 1 - (xx + zz);
  r[5] = yz + wx;
  // Column 2 of R / Row 2 of R^T
  r[6] = xz + wy;
  r[7] = yz - wx;
  r[8] = 1 - (xx + yy);
}

export function lerpSimFrame(prev: ClothSimFrame, cur: ClothSimFrame, t: number, out: ClothSimFrame): void {
  out.ox = prev.ox + (cur.ox - prev.ox) * t;
  out.oy = prev.oy + (cur.oy - prev.oy) * t;
  out.oz = prev.oz + (cur.oz - prev.oz) * t;
  _tmpQ0.set(prev.qx, prev.qy, prev.qz, prev.qw);
  _tmpQ1.set(cur.qx, cur.qy, cur.qz, cur.qw);
  Quaternion.slerp(_tmpQ0, _tmpQ1, t, _tmpQ0);
  updateFrameBasis(out, _tmpQ0.x, _tmpQ0.y, _tmpQ0.z, _tmpQ0.w);
}

function writeLocalAffine64(entity: Entity, out: Float64Array): void {
  const tr = entity.transform;
  const s = tr.scale;
  const q = tr.rotationQuaternion;
  const p = tr.position;
  const qx = q.x,
    qy = q.y,
    qz = q.z,
    qw = q.w;
  const x2 = qx + qx,
    y2 = qy + qy,
    z2 = qz + qz;
  const xx = qx * x2,
    xy = qx * y2,
    xz = qx * z2;
  const yy = qy * y2,
    yz = qy * z2,
    zz = qz * z2;
  const wx = qw * x2,
    wy = qw * y2,
    wz = qw * z2;
  const sx = s.x,
    sy = s.y,
    sz = s.z;

  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;

  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;

  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;

  out[12] = p.x;
  out[13] = p.y;
  out[14] = p.z;
  out[15] = 1;
}

function multiplyMat64(l: Float64Array, r: Float64Array, out: Float64Array): void {
  const l0 = l[0],
    l1 = l[1],
    l2 = l[2],
    l4 = l[4],
    l5 = l[5],
    l6 = l[6],
    l8 = l[8],
    l9 = l[9],
    l10 = l[10],
    l12 = l[12],
    l13 = l[13],
    l14 = l[14];

  out[0] = l0 * r[0] + l4 * r[1] + l8 * r[2];
  out[1] = l1 * r[0] + l5 * r[1] + l9 * r[2];
  out[2] = l2 * r[0] + l6 * r[1] + l10 * r[2];
  out[3] = 0;

  out[4] = l0 * r[4] + l4 * r[5] + l8 * r[6];
  out[5] = l1 * r[4] + l5 * r[5] + l9 * r[6];
  out[6] = l2 * r[4] + l6 * r[5] + l10 * r[6];
  out[7] = 0;

  out[8] = l0 * r[8] + l4 * r[9] + l8 * r[10];
  out[9] = l1 * r[8] + l5 * r[9] + l9 * r[10];
  out[10] = l2 * r[8] + l6 * r[9] + l10 * r[10];
  out[11] = 0;

  out[12] = l0 * r[12] + l4 * r[13] + l8 * r[14] + l12;
  out[13] = l1 * r[12] + l5 * r[13] + l9 * r[14] + l13;
  out[14] = l2 * r[12] + l6 * r[13] + l10 * r[14] + l14;
  out[15] = 1;
}

/** Composes an entity's world matrix in JS float64 precision across parent chains. */
export function composeWorldMatrix64(entity: Entity, out: Float64Array): void {
  if (!entity.parent) {
    writeLocalAffine64(entity, out);
    return;
  }
  _chain.length = 0;
  let cur: Entity | null = entity;
  while (cur) {
    _chain.push(cur);
    cur = cur.parent;
  }
  let idx = _chain.length - 1;
  writeLocalAffine64(_chain[idx--], out);
  while (idx >= 0) {
    writeLocalAffine64(_chain[idx--], _matA);
    multiplyMat64(out, _matA, _matB);
    out.set(_matB);
  }
  _chain.length = 0;
}

export function sampleSimFrame(ref: Entity, out: ClothSimFrame): void {
  composeWorldMatrix64(ref, _world64);
  out.ox = _world64[12];
  out.oy = _world64[13];
  out.oz = _world64[14];
  const wq = ref.transform.worldRotationQuaternion;
  updateFrameBasis(out, wq.x, wq.y, wq.z, wq.w);
}

/** Computes `M_frame^-1 * M_world(entity)` in f64 before any f32 rounding. */
export function entityToSimMatrix64(
  entity: Entity,
  frame: ClothSimFrame,
  out: ArrayLike<number> & { [i: number]: number }
): void {
  composeWorldMatrix64(entity, _world64);
  const w = _world64;
  const r = frame.invR;
  const dx = w[12] - frame.ox;
  const dy = w[13] - frame.oy;
  const dz = w[14] - frame.oz;

  out[0] = r[0] * w[0] + r[1] * w[1] + r[2] * w[2];
  out[1] = r[3] * w[0] + r[4] * w[1] + r[5] * w[2];
  out[2] = r[6] * w[0] + r[7] * w[1] + r[8] * w[2];
  out[3] = 0;

  out[4] = r[0] * w[4] + r[1] * w[5] + r[2] * w[6];
  out[5] = r[3] * w[4] + r[4] * w[5] + r[5] * w[6];
  out[6] = r[6] * w[4] + r[7] * w[5] + r[8] * w[6];
  out[7] = 0;

  out[8] = r[0] * w[8] + r[1] * w[9] + r[2] * w[10];
  out[9] = r[3] * w[8] + r[4] * w[9] + r[5] * w[10];
  out[10] = r[6] * w[8] + r[7] * w[9] + r[8] * w[10];
  out[11] = 0;

  out[12] = r[0] * dx + r[1] * dy + r[2] * dz;
  out[13] = r[3] * dx + r[4] * dy + r[5] * dz;
  out[14] = r[6] * dx + r[7] * dy + r[8] * dz;
  out[15] = 1;
}

export function worldMatrix64ToSimMatrix(entity: Entity, frame: ClothSimFrame, out: Matrix): void {
  entityToSimMatrix64(entity, frame, out.elements);
}

export function skinBoneToSimMatrix(bone: Entity | null, bind: Matrix, frame: ClothSimFrame, out: Matrix): void {
  if (!bone) {
    out.copyFrom(bind);
    return;
  }
  entityToSimMatrix64(bone, frame, _matA);
  const re = bind.elements;
  const oe = out.elements;
  const l0 = _matA[0],
    l1 = _matA[1],
    l2 = _matA[2],
    l4 = _matA[4],
    l5 = _matA[5],
    l6 = _matA[6],
    l8 = _matA[8],
    l9 = _matA[9],
    l10 = _matA[10],
    l12 = _matA[12],
    l13 = _matA[13],
    l14 = _matA[14];

  oe[0] = l0 * re[0] + l4 * re[1] + l8 * re[2] + l12 * re[3];
  oe[1] = l1 * re[0] + l5 * re[1] + l9 * re[2] + l13 * re[3];
  oe[2] = l2 * re[0] + l6 * re[1] + l10 * re[2] + l14 * re[3];
  oe[3] = re[3];

  oe[4] = l0 * re[4] + l4 * re[5] + l8 * re[6] + l12 * re[7];
  oe[5] = l1 * re[4] + l5 * re[5] + l9 * re[6] + l13 * re[7];
  oe[6] = l2 * re[4] + l6 * re[5] + l10 * re[6] + l14 * re[7];
  oe[7] = re[7];

  oe[8] = l0 * re[8] + l4 * re[9] + l8 * re[10] + l12 * re[11];
  oe[9] = l1 * re[8] + l5 * re[9] + l9 * re[10] + l13 * re[11];
  oe[10] = l2 * re[8] + l6 * re[9] + l10 * re[10] + l14 * re[11];
  oe[11] = re[11];

  oe[12] = l0 * re[12] + l4 * re[13] + l8 * re[14] + l12 * re[15];
  oe[13] = l1 * re[12] + l5 * re[13] + l9 * re[14] + l13 * re[15];
  oe[14] = l2 * re[12] + l6 * re[13] + l10 * re[14] + l14 * re[15];
  oe[15] = re[15];
}

export function entityPointToSim(
  entity: Entity,
  local: Readonly<Vector3>,
  frame: ClothSimFrame,
  out: Float32Array,
  offset: number
): void {
  composeWorldMatrix64(entity, _world64);
  const w = _world64;
  const lx = local.x,
    ly = local.y,
    lz = local.z;
  const dx = (lx === 0 && ly === 0 && lz === 0 ? w[12] : lx * w[0] + ly * w[4] + lz * w[8] + w[12]) - frame.ox;
  const dy = (lx === 0 && ly === 0 && lz === 0 ? w[13] : lx * w[1] + ly * w[5] + lz * w[9] + w[13]) - frame.oy;
  const dz = (lx === 0 && ly === 0 && lz === 0 ? w[14] : lx * w[2] + ly * w[6] + lz * w[10] + w[14]) - frame.oz;
  const r = frame.invR;
  out[offset] = r[0] * dx + r[1] * dy + r[2] * dz;
  out[offset + 1] = r[3] * dx + r[4] * dy + r[5] * dz;
  out[offset + 2] = r[6] * dx + r[7] * dy + r[8] * dz;
}

export function worldPointToSim(wx: number, wy: number, wz: number, frame: ClothSimFrame, out: Vector3): void {
  const dx = wx - frame.ox;
  const dy = wy - frame.oy;
  const dz = wz - frame.oz;
  const r = frame.invR;
  out.set(r[0] * dx + r[1] * dy + r[2] * dz, r[3] * dx + r[4] * dy + r[5] * dz, r[6] * dx + r[7] * dy + r[8] * dz);
}

export function simPointToWorld(lx: number, ly: number, lz: number, frame: ClothSimFrame, out: Vector3): void {
  const r = frame.invR;
  out.set(
    frame.ox + r[0] * lx + r[3] * ly + r[6] * lz,
    frame.oy + r[1] * lx + r[4] * ly + r[7] * lz,
    frame.oz + r[2] * lx + r[5] * ly + r[8] * lz
  );
}

export function worldDirToSim(
  dx: number,
  dy: number,
  dz: number,
  frame: ClothSimFrame,
  out: Float32Array,
  offset: number
): void {
  const r = frame.invR;
  out[offset] = r[0] * dx + r[1] * dy + r[2] * dz;
  out[offset + 1] = r[3] * dx + r[4] * dy + r[5] * dz;
  out[offset + 2] = r[6] * dx + r[7] * dy + r[8] * dz;
}

export function simDirToWorld(dx: number, dy: number, dz: number, frame: ClothSimFrame, out: Vector3): void {
  const r = frame.invR;
  out.set(r[0] * dx + r[3] * dy + r[6] * dz, r[1] * dx + r[4] * dy + r[7] * dz, r[2] * dx + r[5] * dy + r[8] * dz);
}

export function worldQuatToSim(
  wq: Readonly<Quaternion>,
  frame: ClothSimFrame,
  out: Float32Array,
  offset: number
): void {
  _tmpQ0.set(-frame.qx, -frame.qy, -frame.qz, frame.qw);
  _tmpQ1.copyFrom(wq);
  Quaternion.multiply(_tmpQ0, _tmpQ1, _tmpQ0);
  _tmpQ0.normalize();
  _tmpQ0.copyToArray(out, offset);
}

/** Transforms a point from `src` local space into `dst` local space using f64 world matrices. */
export function entityPointToOtherLocal64(src: Entity, srcLocal: Readonly<Vector3>, dst: Entity, out: Vector3): void {
  composeWorldMatrix64(src, _world64);
  const lx = srcLocal.x,
    ly = srcLocal.y,
    lz = srcLocal.z;
  const wx = _world64[0] * lx + _world64[4] * ly + _world64[8] * lz + _world64[12];
  const wy = _world64[1] * lx + _world64[5] * ly + _world64[9] * lz + _world64[13];
  const wz = _world64[2] * lx + _world64[6] * ly + _world64[10] * lz + _world64[14];
  composeWorldMatrix64(dst, _world64);
  // Compute dst^-1 * (worldPos - dstOrigin) where upper 3x3 inverse of dst is adj/det
  const a00 = _world64[0],
    a10 = _world64[1],
    a20 = _world64[2];
  const a01 = _world64[4],
    a11 = _world64[5],
    a21 = _world64[6];
  const a02 = _world64[8],
    a12 = _world64[9],
    a22 = _world64[10];
  const c00 = a11 * a22 - a21 * a12;
  const c10 = a20 * a12 - a10 * a22;
  const c20 = a10 * a21 - a20 * a11;
  const det = a00 * c00 + a01 * c10 + a02 * c20;
  if (Math.abs(det) <= 1e-18) {
    out.set(0, 0, 0);
    return;
  }
  const invDet = 1 / det;
  const dx = wx - _world64[12];
  const dy = wy - _world64[13];
  const dz = wz - _world64[14];
  const c01 = a21 * a02 - a01 * a22;
  const c11 = a00 * a22 - a20 * a02;
  const c21 = a20 * a01 - a00 * a21;
  const c02 = a01 * a12 - a11 * a02;
  const c12 = a10 * a02 - a00 * a12;
  const c22 = a00 * a11 - a10 * a01;
  out.set(
    (c00 * dx + c01 * dy + c02 * dz) * invDet,
    (c10 * dx + c11 * dy + c12 * dz) * invDet,
    (c20 * dx + c21 * dy + c22 * dz) * invDet
  );
}

/** Transforms a world-space entity position + local scaled offset into `frame` using f64. */
export function entityOffsetToSim(
  entity: Entity,
  scaledX: number,
  scaledY: number,
  scaledZ: number,
  frame: ClothSimFrame,
  out: Float32Array,
  offset: number
): void {
  composeWorldMatrix64(entity, _world64);
  const q = entity.transform.worldRotationQuaternion;
  const qx = q.x,
    qy = q.y,
    qz = q.z,
    qw = q.w;
  const ix = qw * scaledX + qy * scaledZ - qz * scaledY;
  const iy = qw * scaledY + qz * scaledX - qx * scaledZ;
  const iz = qw * scaledZ + qx * scaledY - qy * scaledX;
  const iw = -qx * scaledX - qy * scaledY - qz * scaledZ;
  const rx = ix * qw + iw * -qx + iy * -qz - iz * -qy;
  const ry = iy * qw + iw * -qy + iz * -qx - ix * -qz;
  const rz = iz * qw + iw * -qz + ix * -qy - iy * -qx;
  const dx = _world64[12] + rx - frame.ox;
  const dy = _world64[13] + ry - frame.oy;
  const dz = _world64[14] + rz - frame.oz;
  const r = frame.invR;
  out[offset] = r[0] * dx + r[1] * dy + r[2] * dz;
  out[offset + 1] = r[3] * dx + r[4] * dy + r[5] * dz;
  out[offset + 2] = r[6] * dx + r[7] * dy + r[8] * dz;
}
