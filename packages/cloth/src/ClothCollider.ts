import { Component, Entity, Quaternion, Transform, Vector3 } from "@galacean/engine";
import * as AbiLayout from "./ClothAbiLayout";
import { ClothSimFrame, writeEntityPoint, writeQuat } from "./ClothFrame";

const colLen = (m: Float32Array, o: number) => Math.hypot(m[o], m[o + 1], m[o + 2]);
const worldScaleMax = (m: Float32Array) => Math.max(colLen(m, 0), colLen(m, 4), colLen(m, 8));
const _capAxis = new Vector3();
const _capDir = new Vector3();
const _capCross = new Vector3();
const _capRot = new Quaternion();
const _capSwing = new Quaternion();
const _capPts = new Float32Array(6);
const _capQ = new Float32Array(4);

abstract class BaseClothCollider extends Component {
  /** Tangential Coulomb friction coefficient. */
  friction = 0.2;
  /** @internal */
  abstract readonly _kind: number;
  private _offset = new Vector3();
  get offset(): Vector3 {
    return this._offset;
  }
  set offset(value: Vector3) {
    if (this._offset !== value) this._offset.copyFrom(value);
  }
  /**
   * @internal
   */
  _writePose(
    data: Float32Array,
    offset: number,
    _prevRotOffset = -1,
    frame: ClothSimFrame | null = null,
    _movedFrom: ClothSimFrame | null = null
  ): void {
    const t = this.entity.transform;
    writeEntityPoint(this.entity, this._offset, frame, data, offset);
    writeQuat(t.worldRotationQuaternion, frame, data, offset + 3);
    data.fill(0, offset + 7, offset + 10);
    this._writeDimensions(t, t.worldMatrix.elements, data, offset + 7);
  }
  /**
   * @internal
   */
  _getSourceEntity(): Entity | null {
    return null;
  }
  protected abstract _writeDimensions(transform: Transform, m: Float32Array, data: Float32Array, offset: number): void;
}

export class ClothSphereCollider extends BaseClothCollider {
  radius = 0.5;
  /** @internal */
  readonly _kind = AbiLayout.COLLIDER_KIND_SPHERE;
  protected _writeDimensions(_t: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset] = this.radius * worldScaleMax(m);
  }
}

export class ClothCapsuleCollider extends BaseClothCollider {
  radius = 0.5;
  endRadius: number | null = null;
  height = 1;
  endEntity: Entity | null = null;
  /** @internal */
  readonly _kind = AbiLayout.COLLIDER_KIND_CAPSULE;
  private _endOffset = new Vector3();
  get endOffset(): Vector3 {
    return this._endOffset;
  }
  set endOffset(value: Vector3) {
    if (this._endOffset !== value) this._endOffset.copyFrom(value);
  }
  /**
   * @internal
   */
  override _getSourceEntity(): Entity | null {
    return this.endEntity;
  }
  /**
   * @internal
   */
  override _writePose(
    data: Float32Array,
    offset: number,
    prevRotOffset = -1,
    frame: ClothSimFrame | null = null,
    movedFrom: ClothSimFrame | null = null
  ): void {
    const end = this.endEntity;
    if (!end || end.destroyed) return super._writePose(data, offset, prevRotOffset, frame, movedFrom);
    const start = this.entity.transform;
    writeEntityPoint(this.entity, this.offset, frame, _capPts, 0);
    writeEntityPoint(end, this._endOffset, frame, _capPts, 3);
    const dir = _capDir.set(_capPts[3] - _capPts[0], _capPts[4] - _capPts[1], _capPts[5] - _capPts[2]);
    for (let k = 0; k < 3; k++) data[offset + k] = (_capPts[k] + _capPts[k + 3]) * 0.5;
    const len = dir.length();
    const q = _capRot;
    if (prevRotOffset >= 0) {
      q.copyFromArray(data, prevRotOffset);
      if (movedFrom && frame) {
        Quaternion.multiply(_capSwing.copyFromArray(movedFrom, 3), q, q);
        Quaternion.multiply(_capSwing.copyFromArray(frame, 3).conjugate(), q, q);
      }
    } else {
      writeQuat(start.worldRotationQuaternion, frame, _capQ, 0);
      q.copyFromArray(_capQ, 0);
    }
    q.normalize();
    if (len > 1e-6) {
      dir.scale(1 / len);
      Vector3.transformByQuat(_capAxis.set(0, 1, 0), q, _capAxis);
      const dot = Vector3.dot(_capAxis, dir);
      if (dot > -1 + 1e-6) {
        Vector3.cross(_capAxis, dir, _capCross);
        _capSwing.set(_capCross.x, _capCross.y, _capCross.z, 1 + dot).normalize();
      } else {
        if (Math.abs(_capAxis.x) < 0.9) _capAxis.set(0, _capAxis.z, -_capAxis.y);
        else _capAxis.set(_capAxis.y, -_capAxis.x, 0);
        _capAxis.normalize();
        _capSwing.set(_capAxis.x, _capAxis.y, _capAxis.z, 0);
      }
      Quaternion.multiply(_capSwing, q, q);
      q.normalize();
    }
    q.copyToArray(data, offset + 3);
    data[offset + 7] = this.radius * worldScaleMax(start.worldMatrix.elements);
    data[offset + 8] = (this.endRadius ?? this.radius) * worldScaleMax(end.transform.worldMatrix.elements);
    data[offset + 9] = len > 1e-6 ? 0.5 * len : 0;
  }
  protected override _onDestroy(): void {
    super._onDestroy();
    this.endEntity = null;
  }
  protected override _writeDimensions(t: Transform, _m: Float32Array, data: Float32Array, offset: number): void {
    const s = t.lossyWorldScale;
    const radial = Math.max(Math.abs(s.x), Math.abs(s.z));
    const end = this.endRadius ?? this.radius;
    data[offset] = radial * (s.y < 0 ? end : this.radius);
    data[offset + 1] = radial * (s.y < 0 ? this.radius : end);
    data[offset + 2] = 0.5 * this.height * Math.abs(s.y);
  }
}

export class ClothBoxCollider extends BaseClothCollider {
  /** @internal */
  readonly _kind = AbiLayout.COLLIDER_KIND_BOX;
  private _size = new Vector3(1, 1, 1);
  get size(): Vector3 {
    return this._size;
  }
  set size(value: Vector3) {
    if (this._size !== value) this._size.copyFrom(value);
  }
  protected _writeDimensions(_t: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset] = 0.5 * this._size.x * colLen(m, 0);
    data[offset + 1] = 0.5 * this._size.y * colLen(m, 4);
    data[offset + 2] = 0.5 * this._size.z * colLen(m, 8);
  }
}

export class ClothPlaneCollider extends BaseClothCollider {
  /** @internal */
  readonly _kind = AbiLayout.COLLIDER_KIND_PLANE;
  protected _writeDimensions(): void {}
}

export type ClothCollider = ClothSphereCollider | ClothCapsuleCollider | ClothBoxCollider | ClothPlaneCollider;
