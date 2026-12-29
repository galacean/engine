import { Entity, Matrix, Quaternion, Vector3 } from "@galacean/engine";

/** Reference coordinate frame in which a Cloth component simulates particles and constraints. */
export enum ClothSimulationSpace {
  World = 0,
  Local = 1
}
/** Packed 16-float64 simulation frame: `[ox, oy, oz, qx, qy, qz, qw, invR(9 col-major)]`. */
export type ClothSimFrame = Float64Array;
type NumBuf = ArrayLike<number> & { [i: number]: number };

const _chain: Entity[] = [];
const _matA = new Float64Array(16);
const _matB = new Float64Array(16);
const _world64 = new Float64Array(16);
const _adj = new Float64Array(3);
const _tmpQ0 = new Quaternion();
const _tmpQ1 = new Quaternion();
const _tmpV = new Vector3();

export const createSimFrame = (): ClothSimFrame => new Float64Array([0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 1]);

export function simFramesEqual(a: ClothSimFrame, b: ClothSimFrame): boolean {
  for (let i = 0; i < 7; i++) if (a[i] !== b[i]) return false;
  return true;
}

function updateFrameBasis(f: ClothSimFrame, qx: number, qy: number, qz: number, qw: number): void {
  const len = Math.hypot(qx, qy, qz, qw);
  const s = len > 0 && Number.isFinite(len) ? (qw < 0 ? -1 / len : 1 / len) : 0;
  const x = qx * s,
    y = qy * s,
    z = qz * s,
    w = s ? qw * s : 1;
  f[3] = x;
  f[4] = y;
  f[5] = z;
  f[6] = w;
  const x2 = x + x,
    y2 = y + y,
    z2 = z + z;
  const xx = x * x2,
    xy = x * y2,
    xz = x * z2;
  const yy = y * y2,
    yz = y * z2,
    zz = z * z2;
  const wx = w * x2,
    wy = w * y2,
    wz = w * z2;
  f[7] = 1 - (yy + zz);
  f[8] = xy + wz;
  f[9] = xz - wy;
  f[10] = xy - wz;
  f[11] = 1 - (xx + zz);
  f[12] = yz + wx;
  f[13] = xz + wy;
  f[14] = yz - wx;
  f[15] = 1 - (xx + yy);
}

export function lerpSimFrame(prev: ClothSimFrame, cur: ClothSimFrame, t: number, out: ClothSimFrame): void {
  for (let i = 0; i < 3; i++) out[i] = prev[i] + (cur[i] - prev[i]) * t;
  Quaternion.slerp(
    _tmpQ0.set(prev[3], prev[4], prev[5], prev[6]),
    _tmpQ1.set(cur[3], cur[4], cur[5], cur[6]),
    t,
    _tmpQ0
  );
  updateFrameBasis(out, _tmpQ0.x, _tmpQ0.y, _tmpQ0.z, _tmpQ0.w);
}

function writeLocalAffine64(entity: Entity, out: Float64Array): void {
  out.set(entity.transform.localMatrix.elements);
  entity.transform.position.copyToArray(out, 12);
  out[15] = 1;
}

function mulMat64(l: Float64Array, r: ArrayLike<number>, out: NumBuf): void {
  for (let c = 0; c < 16; c += 4) {
    for (let k = 0; k < 3; k++)
      out[c + k] = l[k] * r[c] + l[4 + k] * r[c + 1] + l[8 + k] * r[c + 2] + l[12 + k] * r[c + 3];
    out[c + 3] = r[c + 3];
  }
}

export function worldDirToSim(
  x: number,
  y: number,
  z: number,
  frame: ClothSimFrame,
  out: NumBuf,
  offset: number
): void {
  out[offset] = frame[7] * x + frame[8] * y + frame[9] * z;
  out[offset + 1] = frame[10] * x + frame[11] * y + frame[12] * z;
  out[offset + 2] = frame[13] * x + frame[14] * y + frame[15] * z;
}

function collectAncestors(entity: Entity): void {
  _chain.length = 0;
  for (let cur: Entity | null = entity; cur; cur = cur.parent) _chain.push(cur);
}

function composeWorldMatrix64(entity: Entity, out: Float64Array): void {
  if (!entity.parent) return writeLocalAffine64(entity, out);
  collectAncestors(entity);
  writeLocalAffine64(_chain[_chain.length - 1], out);
  for (let i = _chain.length - 2; i >= 0; i--) {
    writeLocalAffine64(_chain[i], _matA);
    mulMat64(out, _matA, _matB);
    out.set(_matB);
  }
  _chain.length = 0;
}

export function sampleSimFrame(ref: Entity, out: ClothSimFrame): void {
  composeWorldMatrix64(ref, _world64);
  for (let i = 0; i < 3; i++) out[i] = _world64[12 + i];
  const { x, y, z, w } = ref.transform.worldRotationQuaternion;
  updateFrameBasis(out, x, y, z, w);
}

export function entityToSimMatrix64(entity: Entity, frame: ClothSimFrame, out: NumBuf): void {
  composeWorldMatrix64(entity, _world64);
  for (let c = 0; c < 16; c += 4) {
    const o = c === 12 ? 1 : 0;
    worldDirToSim(
      _world64[c] - o * frame[0],
      _world64[c + 1] - o * frame[1],
      _world64[c + 2] - o * frame[2],
      frame,
      out,
      c
    );
    out[c + 3] = o;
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

/** Borrowed until the next transform sample. Local simulation needs a double-precision origin. */
export function samplePointMatrix(entity: Entity, frame: ClothSimFrame | null): ArrayLike<number> {
  if (!frame) return entity.transform.worldMatrix.elements;
  composeWorldMatrix64(entity, _world64);
  return _world64;
}

export function writeEntityPoint(
  entity: Entity,
  local: Readonly<Vector3>,
  frame: ClothSimFrame | null,
  out: Float32Array,
  offset: number
): void {
  writePoint(samplePointMatrix(entity, frame), local, frame, out, offset);
}

export function writePoint(
  w: ArrayLike<number>,
  local: Readonly<Vector3>,
  frame: ClothSimFrame | null,
  out: NumBuf,
  offset: number
): void {
  const zero = local.x === 0 && local.y === 0 && local.z === 0;
  const x = (zero ? w[12] : local.x * w[0] + local.y * w[4] + local.z * w[8] + w[12]) - (frame ? frame[0] : 0);
  const y = (zero ? w[13] : local.x * w[1] + local.y * w[5] + local.z * w[9] + w[13]) - (frame ? frame[1] : 0);
  const z = (zero ? w[14] : local.x * w[2] + local.y * w[6] + local.z * w[10] + w[14]) - (frame ? frame[2] : 0);
  if (frame) worldDirToSim(x, y, z, frame, out, offset);
  else {
    out[offset] = x;
    out[offset + 1] = y;
    out[offset + 2] = z;
  }
}

export function worldPointToSim(x: number, y: number, z: number, frame: ClothSimFrame, out: Vector3): void {
  worldDirToSim(x - frame[0], y - frame[1], z - frame[2], frame, _adj, 0);
  out.set(_adj[0], _adj[1], _adj[2]);
}

export function writeDir(dir: Readonly<Vector3>, frame: ClothSimFrame | null, out: Float32Array, offset: number): void {
  if (frame) worldDirToSim(dir.x, dir.y, dir.z, frame, out, offset);
  else dir.copyToArray(out, offset);
}

export function writeQuat(
  quat: Readonly<Quaternion>,
  frame: ClothSimFrame | null,
  out: Float32Array,
  offset: number
): void {
  if (frame) {
    Quaternion.multiply(_tmpQ0.set(-frame[3], -frame[4], -frame[5], frame[6]), _tmpQ1.copyFrom(quat), _tmpQ0);
    _tmpQ0.normalize().copyToArray(out, offset);
  } else quat.copyToArray(out, offset);
}

/** Multiply `x, y, z` by `adj(M)` (`!transpose`) or cofactor matrix `C` (`transpose`) of column-major upper-left 3x3 `m`. */
export function mulAdj3(
  m: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
  transpose: boolean,
  out: Float64Array
): number {
  const a00 = m[0];
  const a10 = m[1];
  const a20 = m[2];
  const a01 = m[4];
  const a11 = m[5];
  const a21 = m[6];
  const a02 = m[8];
  const a12 = m[9];
  const a22 = m[10];
  const c00 = a11 * a22 - a21 * a12;
  const c01 = a20 * a12 - a10 * a22;
  const c02 = a10 * a21 - a20 * a11;
  const c10 = a21 * a02 - a01 * a22;
  const c11 = a00 * a22 - a20 * a02;
  const c12 = a20 * a01 - a00 * a21;
  const c20 = a01 * a12 - a11 * a02;
  const c21 = a10 * a02 - a00 * a12;
  const c22 = a00 * a11 - a10 * a01;
  out[0] = transpose ? c00 * x + c01 * y + c02 * z : c00 * x + c10 * y + c20 * z;
  out[1] = transpose ? c10 * x + c11 * y + c12 * z : c01 * x + c11 * y + c21 * z;
  out[2] = transpose ? c20 * x + c21 * y + c22 * z : c02 * x + c12 * y + c22 * z;
  return a00 * c00 + a01 * c01 + a02 * c02;
}

/** A live vertex is already in world space. Rest vertices start in the mesh owner's space. */
export function bindPinOffset(owner: Entity | null, target: Entity, point: Vector3): void {
  const w = _world64;
  if (owner) {
    composeWorldMatrix64(owner, w);
    writePoint(w, point, null, _adj, 0);
    point.copyFromArray(_adj);
  }
  // Invert each local transform. Composing rotations can hide a zero scale behind rounding error.
  collectAncestors(target);
  while (_chain.length) {
    writeLocalAffine64(_chain.pop()!, w);
    const det = mulAdj3(w, point.x - w[12], point.y - w[13], point.z - w[14], false, _adj);
    if (!det) {
      _chain.length = 0;
      throw new Error("Cloth pin target transform is not invertible. Provide localPosition explicitly.");
    }
    point.set(_adj[0] / det, _adj[1] / det, _adj[2] / det);
  }
}

export function entityOffsetToSim(
  entity: Entity,
  sx: number,
  sy: number,
  sz: number,
  f: ClothSimFrame,
  out: Float32Array,
  o: number,
  rotateOffset = true
): void {
  composeWorldMatrix64(entity, _world64);
  if (rotateOffset) {
    Vector3.transformByQuat(_tmpV.set(sx, sy, sz), entity.transform.worldRotationQuaternion, _tmpV);
    sx = _tmpV.x;
    sy = _tmpV.y;
    sz = _tmpV.z;
  }
  worldDirToSim(_world64[12] + sx - f[0], _world64[13] + sy - f[1], _world64[14] + sz - f[2], f, out, o);
}
