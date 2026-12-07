import { Entity, Matrix, Quaternion, Vector3 } from "@galacean/engine";

/** Reference coordinate frame in which a Cloth component simulates particles and constraints. */
export enum ClothSimulationSpace {
  World = 0,
  Local = 1
}

/** Packed 16-float64 simulation frame: `[ox, oy, oz, qx, qy, qz, qw, invR(9 col-major)]`. */
export type ClothSimFrame = Float64Array;

const _chain: Entity[] = [];
const _matA = new Float64Array(16);
const _matB = new Float64Array(16);
const _world64 = new Float64Array(16);
const _tmpQ0 = new Quaternion();
const _tmpQ1 = new Quaternion();

export function createSimFrame(): ClothSimFrame {
  return new Float64Array([0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
}

export function simFramesEqual(a: ClothSimFrame, b: ClothSimFrame): boolean {
  for (let i = 0; i < 7; i++) if (a[i] !== b[i]) return false;
  return true;
}

function writeQuatCols(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  out: Float64Array,
  o: number,
  stride: number,
  sx = 1,
  sy = 1,
  sz = 1
): void {
  const x2 = qx + qx,
    y2 = qy + qy,
    z2 = qz + qz,
    xx = qx * x2,
    xy = qx * y2,
    xz = qx * z2,
    yy = qy * y2,
    yz = qy * z2,
    zz = qz * z2,
    wx = qw * x2,
    wy = qw * y2,
    wz = qw * z2;
  out[o] = (1 - (yy + zz)) * sx;
  out[o + 1] = (xy + wz) * sx;
  out[o + 2] = (xz - wy) * sx;
  out[o + stride] = (xy - wz) * sy;
  out[o + stride + 1] = (1 - (xx + zz)) * sy;
  out[o + stride + 2] = (yz + wx) * sy;
  out[o + stride * 2] = (xz + wy) * sz;
  out[o + stride * 2 + 1] = (yz - wx) * sz;
  out[o + stride * 2 + 2] = (1 - (xx + yy)) * sz;
}

function updateFrameBasis(f: ClothSimFrame, qx: number, qy: number, qz: number, qw: number): void {
  const len = Math.hypot(qx, qy, qz, qw);
  if (len > 0 && Number.isFinite(len)) {
    const inv = qw < 0 ? -1 / len : 1 / len;
    qx *= inv;
    qy *= inv;
    qz *= inv;
    qw *= inv;
  } else {
    qx = qy = qz = 0;
    qw = 1;
  }
  f[3] = qx;
  f[4] = qy;
  f[5] = qz;
  f[6] = qw;
  writeQuatCols(qx, qy, qz, qw, f, 7, 3);
}

export function lerpSimFrame(prev: ClothSimFrame, cur: ClothSimFrame, t: number, out: ClothSimFrame): void {
  out[0] = prev[0] + (cur[0] - prev[0]) * t;
  out[1] = prev[1] + (cur[1] - prev[1]) * t;
  out[2] = prev[2] + (cur[2] - prev[2]) * t;
  Quaternion.slerp(
    _tmpQ0.set(prev[3], prev[4], prev[5], prev[6]),
    _tmpQ1.set(cur[3], cur[4], cur[5], cur[6]),
    t,
    _tmpQ0
  );
  updateFrameBasis(out, _tmpQ0.x, _tmpQ0.y, _tmpQ0.z, _tmpQ0.w);
}

function writeLocalAffine64(entity: Entity, out: Float64Array): void {
  const tr = entity.transform,
    s = tr.scale,
    q = tr.rotationQuaternion,
    p = tr.position;
  writeQuatCols(q.x, q.y, q.z, q.w, out, 0, 4, s.x, s.y, s.z);
  out[3] = out[7] = out[11] = 0;
  out[12] = p.x;
  out[13] = p.y;
  out[14] = p.z;
  out[15] = 1;
}

function mulMat64(l: Float64Array, r: ArrayLike<number>, out: ArrayLike<number> & { [i: number]: number }): void {
  for (let c = 0; c < 16; c += 4) {
    const r0 = r[c],
      r1 = r[c + 1],
      r2 = r[c + 2],
      r3 = r[c + 3];
    out[c] = l[0] * r0 + l[4] * r1 + l[8] * r2 + l[12] * r3;
    out[c + 1] = l[1] * r0 + l[5] * r1 + l[9] * r2 + l[13] * r3;
    out[c + 2] = l[2] * r0 + l[6] * r1 + l[10] * r2 + l[14] * r3;
    out[c + 3] = r3;
  }
}

function applyRot(f: ClothSimFrame, x: number, y: number, z: number, ox: number, oy: number, oz: number, out: Vector3) {
  out.set(
    ox + f[7] * x + f[10] * y + f[13] * z,
    oy + f[8] * x + f[11] * y + f[14] * z,
    oz + f[9] * x + f[12] * y + f[15] * z
  );
}

function applyRotT(f: ClothSimFrame, x: number, y: number, z: number, out: Float32Array, o: number): void {
  out[o] = f[7] * x + f[8] * y + f[9] * z;
  out[o + 1] = f[10] * x + f[11] * y + f[12] * z;
  out[o + 2] = f[13] * x + f[14] * y + f[15] * z;
}

export function composeWorldMatrix64(entity: Entity, out: Float64Array): void {
  if (!entity.parent) return writeLocalAffine64(entity, out);
  _chain.length = 0;
  for (let cur: Entity | null = entity; cur; cur = cur.parent) _chain.push(cur);
  let idx = _chain.length - 1;
  writeLocalAffine64(_chain[idx--], out);
  while (idx >= 0) {
    writeLocalAffine64(_chain[idx--], _matA);
    mulMat64(out, _matA, _matB);
    out.set(_matB);
  }
  _chain.length = 0;
}

export function sampleSimFrame(ref: Entity, out: ClothSimFrame): void {
  composeWorldMatrix64(ref, _world64);
  out[0] = _world64[12];
  out[1] = _world64[13];
  out[2] = _world64[14];
  const wq = ref.transform.worldRotationQuaternion;
  updateFrameBasis(out, wq.x, wq.y, wq.z, wq.w);
}

export function entityToSimMatrix64(
  entity: Entity,
  f: ClothSimFrame,
  out: ArrayLike<number> & { [i: number]: number }
): void {
  composeWorldMatrix64(entity, _world64);
  for (let c = 0; c < 16; c += 4) {
    const wx = c === 12 ? _world64[12] - f[0] : _world64[c],
      wy = c === 12 ? _world64[13] - f[1] : _world64[c + 1],
      wz = c === 12 ? _world64[14] - f[2] : _world64[c + 2];
    out[c] = f[7] * wx + f[8] * wy + f[9] * wz;
    out[c + 1] = f[10] * wx + f[11] * wy + f[12] * wz;
    out[c + 2] = f[13] * wx + f[14] * wy + f[15] * wz;
    out[c + 3] = c === 12 ? 1 : 0;
  }
}

export function skinBoneToSimMatrix(bone: Entity | null, bind: Matrix, frame: ClothSimFrame, out: Matrix): void {
  if (!bone) {
    out.copyFrom(bind);
    return;
  }
  entityToSimMatrix64(bone, frame, _matA);
  mulMat64(_matA, bind.elements, out.elements);
}

export function writeEntityPoint(
  entity: Entity,
  local: Readonly<Vector3>,
  frame: ClothSimFrame | null,
  out: Float32Array,
  offset: number
): void {
  const lx = local.x,
    ly = local.y,
    lz = local.z,
    zero = lx === 0 && ly === 0 && lz === 0;
  if (frame) {
    composeWorldMatrix64(entity, _world64);
    const w = _world64;
    applyRotT(
      frame,
      (zero ? w[12] : lx * w[0] + ly * w[4] + lz * w[8] + w[12]) - frame[0],
      (zero ? w[13] : lx * w[1] + ly * w[5] + lz * w[9] + w[13]) - frame[1],
      (zero ? w[14] : lx * w[2] + ly * w[6] + lz * w[10] + w[14]) - frame[2],
      out,
      offset
    );
    return;
  }
  const m = entity.transform.worldMatrix.elements;
  out[offset] = zero ? m[12] : lx * m[0] + ly * m[4] + lz * m[8] + m[12];
  out[offset + 1] = zero ? m[13] : lx * m[1] + ly * m[5] + lz * m[9] + m[13];
  out[offset + 2] = zero ? m[14] : lx * m[2] + ly * m[6] + lz * m[10] + m[14];
}

export function worldPointToSim(wx: number, wy: number, wz: number, f: ClothSimFrame, out: Vector3): void {
  const dx = wx - f[0],
    dy = wy - f[1],
    dz = wz - f[2];
  out.set(
    f[7] * dx + f[8] * dy + f[9] * dz,
    f[10] * dx + f[11] * dy + f[12] * dz,
    f[13] * dx + f[14] * dy + f[15] * dz
  );
}

export function simPointToWorld(lx: number, ly: number, lz: number, f: ClothSimFrame, out: Vector3): void {
  applyRot(f, lx, ly, lz, f[0], f[1], f[2], out);
}

export function worldDirToSim(
  dx: number,
  dy: number,
  dz: number,
  f: ClothSimFrame,
  out: Float32Array,
  o: number
): void {
  applyRotT(f, dx, dy, dz, out, o);
}

export function simDirToWorld(dx: number, dy: number, dz: number, f: ClothSimFrame, out: Vector3): void {
  applyRot(f, dx, dy, dz, 0, 0, 0, out);
}

export function worldQuatToSim(wq: Readonly<Quaternion>, f: ClothSimFrame, out: Float32Array, o: number): void {
  Quaternion.multiply(_tmpQ0.set(-f[3], -f[4], -f[5], f[6]), _tmpQ1.copyFrom(wq), _tmpQ0);
  _tmpQ0.normalize().copyToArray(out, o);
}

export function entityPointToOtherLocal64(src: Entity, srcLocal: Readonly<Vector3>, dst: Entity, out: Vector3): void {
  composeWorldMatrix64(src, _world64);
  const w = _world64,
    lx = srcLocal.x,
    ly = srcLocal.y,
    lz = srcLocal.z;
  const wx = w[0] * lx + w[4] * ly + w[8] * lz + w[12],
    wy = w[1] * lx + w[5] * ly + w[9] * lz + w[13],
    wz = w[2] * lx + w[6] * ly + w[10] * lz + w[14];
  composeWorldMatrix64(dst, w);
  const [a00, a10, a20, , a01, a11, a21, , a02, a12, a22] = w;
  const c00 = a11 * a22 - a21 * a12,
    c10 = a20 * a12 - a10 * a22,
    c20 = a10 * a21 - a20 * a11,
    det = a00 * c00 + a01 * c10 + a02 * c20;
  if (Math.abs(det) <= 1e-18) {
    out.set(0, 0, 0);
    return;
  }
  const inv = 1 / det,
    dx = wx - w[12],
    dy = wy - w[13],
    dz = wz - w[14];
  out.set(
    (c00 * dx + (a21 * a02 - a01 * a22) * dy + (a01 * a12 - a11 * a02) * dz) * inv,
    (c10 * dx + (a00 * a22 - a20 * a02) * dy + (a10 * a02 - a00 * a12) * dz) * inv,
    (c20 * dx + (a20 * a01 - a00 * a21) * dy + (a00 * a11 - a10 * a01) * dz) * inv
  );
}

export function entityOffsetToSim(
  entity: Entity,
  sx: number,
  sy: number,
  sz: number,
  frame: ClothSimFrame,
  out: Float32Array,
  offset: number
): void {
  composeWorldMatrix64(entity, _world64);
  const { x: qx, y: qy, z: qz, w: qw } = entity.transform.worldRotationQuaternion;
  const ix = qw * sx + qy * sz - qz * sy,
    iy = qw * sy + qz * sx - qx * sz,
    iz = qw * sz + qx * sy - qy * sx,
    iw = -qx * sx - qy * sy - qz * sz;
  applyRotT(
    frame,
    _world64[12] + (ix * qw - iw * qx - iy * qz + iz * qy) - frame[0],
    _world64[13] + (iy * qw - iw * qy - iz * qx + ix * qz) - frame[1],
    _world64[14] + (iz * qw - iw * qz - ix * qy + iy * qx) - frame[2],
    out,
    offset
  );
}
