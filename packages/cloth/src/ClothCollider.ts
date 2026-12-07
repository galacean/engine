import { Component, Entity, ModelMesh, Plane, Quaternion, Transform, Vector3 } from "@galacean/engine";
import type { ClothMemoryViews } from "./ClothAbi";
import * as A from "./ClothAbiLayout";
import { buildMeshColliderBvh } from "./ClothBvh";
import { ClothSimFrame, worldQuatToSim, writeEntityPoint } from "./ClothFrame";
import { ClothBlobHandle, ClothRuntime, getModelMeshBlob, releaseClothBlob, uploadClothBlob } from "./ClothRuntime";

function worldScaleMax(m: Float32Array): number {
  return Math.sqrt(
    Math.max(
      m[0] * m[0] + m[1] * m[1] + m[2] * m[2],
      m[4] * m[4] + m[5] * m[5] + m[6] * m[6],
      m[8] * m[8] + m[9] * m[9] + m[10] * m[10]
    )
  );
}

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

  /** @internal */
  _writePose(data: Float32Array, offset: number, _prevRotOffset?: number, frame: ClothSimFrame | null = null): void {
    const t = this.entity.transform;
    writeEntityPoint(this.entity, this._offset, frame, data, offset);
    if (frame) worldQuatToSim(t.worldRotationQuaternion, frame, data, offset + 3);
    else t.worldRotationQuaternion.copyToArray(data, offset + 3);
    data.fill(0, offset + 7, offset + 10);
    this._writeDimensions(t, t.worldMatrix.elements, data, offset + 7);
  }

  /** @internal */
  _getSourceEntity(): Entity | null {
    return null;
  }

  /** @internal */
  _measureAux?(caps: Int32Array): void;

  /** @internal */
  _writeAux?(views: ClothMemoryViews, offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean;

  protected abstract _writeDimensions(transform: Transform, m: Float32Array, data: Float32Array, offset: number): void;
}

abstract class BaseBlobCollider extends BaseClothCollider {
  private _blob: ClothBlobHandle | null = null;
  private _blobKey = "";
  private _blobRadius = 0;

  protected _releaseBlob(): void {
    releaseClothBlob(this._blob);
    this._blob = null;
    this._blobKey = "";
  }

  protected _ensureOwnBlob(key: string, build: () => { data: Float32Array; boundingRadius: number } | null) {
    const memory = ClothRuntime._api.memory;
    if (!this._blob || this._blob.memory !== memory || this._blobKey !== key) {
      this._releaseBlob();
      const built = build();
      if (!built || !built.data.length) return null;
      this._blob = uploadClothBlob(built.data);
      this._blobRadius = built.boundingRadius;
      this._blobKey = key;
    }
    return { blob: this._blob, boundingRadius: this._blobRadius };
  }

  protected abstract _resolveBlobEntry(): { blob: ClothBlobHandle; boundingRadius: number } | null;

  /** @internal */
  override _measureAux(): void {
    this._resolveBlobEntry();
  }

  /** @internal */
  override _writeAux(_views: ClothMemoryViews, _offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const entry = this._resolveBlobEntry();
    if (!entry) return false;
    floats[dimOffset] = entry.blob.id;
    floats[dimOffset + 2] = entry.boundingRadius;
    return true;
  }

  protected override _onDestroy(): void {
    this._releaseBlob();
    super._onDestroy();
  }
}

export class ClothSphereCollider extends BaseClothCollider {
  radius = 0.5;
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_SPHERE;

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset] = this.radius * worldScaleMax(m);
  }
}

export class ClothCapsuleCollider extends BaseClothCollider {
  private static _axis = new Vector3();
  private static _rotation = new Quaternion();
  private static _swing = new Quaternion();
  private static _capPts = new Float32Array(6);
  private static _capQ = new Float32Array(4);

  radius = 0.5;
  endRadius: number | null = null;
  height = 1;
  endEntity: Entity | null = null;
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_CAPSULE;
  private _endOffset = new Vector3();

  get endOffset(): Vector3 {
    return this._endOffset;
  }

  set endOffset(value: Vector3) {
    if (this._endOffset !== value) this._endOffset.copyFrom(value);
  }

  /** @internal */
  override _getSourceEntity(): Entity | null {
    return this.endEntity;
  }

  /** @internal */
  override _writePose(
    data: Float32Array,
    offset: number,
    prevRotOffset = -1,
    frame: ClothSimFrame | null = null
  ): void {
    const end = this.endEntity;
    if (!end || end.destroyed) {
      super._writePose(data, offset, prevRotOffset, frame);
      return;
    }
    const start = this.entity.transform,
      finish = end.transform,
      pts = ClothCapsuleCollider._capPts;
    writeEntityPoint(this.entity, this.offset, frame, pts, 0);
    writeEntityPoint(end, this._endOffset, frame, pts, 3);
    const dx = pts[3] - pts[0],
      dy = pts[4] - pts[1],
      dz = pts[5] - pts[2];
    data[offset] = (pts[0] + pts[3]) * 0.5;
    data[offset + 1] = (pts[1] + pts[4]) * 0.5;
    data[offset + 2] = (pts[2] + pts[5]) * 0.5;
    const length = Math.hypot(dx, dy, dz),
      q = ClothCapsuleCollider._rotation;
    if (prevRotOffset >= 0) q.copyFromArray(data, prevRotOffset);
    else if (frame) {
      worldQuatToSim(start.worldRotationQuaternion, frame, ClothCapsuleCollider._capQ, 0);
      q.copyFromArray(ClothCapsuleCollider._capQ, 0);
    } else q.copyFrom(start.worldRotationQuaternion);
    q.normalize();
    if (length > 1e-6) {
      const inv = 1 / length,
        nx = dx * inv,
        ny = dy * inv,
        nz = dz * inv;
      const axis = ClothCapsuleCollider._axis;
      Vector3.transformByQuat(axis.set(0, 1, 0), q, axis);
      const dot = axis.x * nx + axis.y * ny + axis.z * nz,
        swing = ClothCapsuleCollider._swing;
      if (dot > -1 + 1e-6)
        swing.set(axis.y * nz - axis.z * ny, axis.z * nx - axis.x * nz, axis.x * ny - axis.y * nx, 1 + dot).normalize();
      else {
        if (Math.abs(axis.x) < 0.9) axis.set(0, axis.z, -axis.y);
        else axis.set(axis.y, -axis.x, 0);
        axis.normalize();
        swing.set(axis.x, axis.y, axis.z, 0);
      }
      Quaternion.multiply(swing, q, q);
      q.normalize();
    }
    q.copyToArray(data, offset + 3);
    data[offset + 7] = this.radius * worldScaleMax(start.worldMatrix.elements);
    data[offset + 8] = (this.endRadius ?? this.radius) * worldScaleMax(finish.worldMatrix.elements);
    data[offset + 9] = length > 1e-6 ? 0.5 * length : 0;
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this.endEntity = null;
  }

  protected override _writeDimensions(
    transform: Transform,
    _m: Float32Array,
    data: Float32Array,
    offset: number
  ): void {
    const s = transform.lossyWorldScale,
      radial = Math.max(Math.abs(s.x), Math.abs(s.z)),
      end = this.endRadius ?? this.radius;
    data[offset] = radial * (s.y < 0 ? end : this.radius);
    data[offset + 1] = radial * (s.y < 0 ? this.radius : end);
    data[offset + 2] = 0.5 * this.height * Math.abs(s.y);
  }
}

export class ClothBoxCollider extends BaseClothCollider {
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_BOX;
  private _size = new Vector3(1, 1, 1);

  get size(): Vector3 {
    return this._size;
  }

  set size(value: Vector3) {
    if (this._size !== value) this._size.copyFrom(value);
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset] = 0.5 * this._size.x * Math.hypot(m[0], m[1], m[2]);
    data[offset + 1] = 0.5 * this._size.y * Math.hypot(m[4], m[5], m[6]);
    data[offset + 2] = 0.5 * this._size.z * Math.hypot(m[8], m[9], m[10]);
  }
}

export class ClothPlaneCollider extends BaseClothCollider {
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_PLANE;

  protected _writeDimensions(): void {}
}

export class ClothConvexCollider extends BaseClothCollider {
  boundingRadius = Infinity;
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_CONVEX;
  private _planes: Plane[] = [];

  get planes(): readonly Plane[] {
    return this._planes;
  }

  setPlanes(planes: readonly Plane[]): void {
    const next: Plane[] = [];
    for (let i = 0, n = planes.length; i < n; i++) {
      const src = planes[i],
        len = src.normal.length();
      if (!(len > 1e-8)) continue;
      const inv = 1 / len;
      next.push(new Plane(new Vector3(src.normal.x * inv, src.normal.y * inv, src.normal.z * inv), src.distance * inv));
    }
    this._planes = next;
  }

  /** @internal */
  _writePlanes(transform: Transform, data: Float32Array, offset: number): number {
    const s = transform.lossyWorldScale;
    if (Math.abs(s.x) <= 1e-8 || Math.abs(s.y) <= 1e-8 || Math.abs(s.z) <= 1e-8) return 0;
    const ix = 1 / s.x,
      iy = 1 / s.y,
      iz = 1 / s.z;
    let written = 0;
    for (let i = 0, n = this._planes.length; i < n; i++) {
      const plane = this._planes[i],
        ux = plane.normal.x * ix,
        uy = plane.normal.y * iy,
        uz = plane.normal.z * iz,
        len = Math.hypot(ux, uy, uz);
      if (!(len > 1e-8)) continue;
      const inv = 1 / len,
        p = offset + written++ * 4;
      data[p] = ux * inv;
      data[p + 1] = uy * inv;
      data[p + 2] = uz * inv;
      data[p + 3] = plane.distance * inv;
    }
    return written;
  }

  /** @internal */
  override _measureAux(caps: Int32Array): void {
    caps[A.SLOT_CONVEX_PLANES] += this._planes.length;
  }

  /** @internal */
  override _writeAux(views: ClothMemoryViews, offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const planeOffset = offsets[A.SLOT_CONVEX_PLANES];
    const written = this._writePlanes(
      this.entity.transform,
      floats,
      (views.addresses[A.SLOT_CONVEX_PLANES] >>> 2) + planeOffset * 4
    );
    floats[dimOffset] = planeOffset;
    floats[dimOffset + 1] = written;
    offsets[A.SLOT_CONVEX_PLANES] = planeOffset + written;
    return true;
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset + 2] = Number.isFinite(this.boundingRadius) ? this.boundingRadius * worldScaleMax(m) : Infinity;
  }
}

export class ClothHeightfieldCollider extends BaseBlobCollider {
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_HEIGHTFIELD;
  thickness = 0;

  private _nx = 2;
  private _nz = 2;
  private _cellSizeX = 1;
  private _cellSizeZ = 1;
  private _originX = -0.5;
  private _originZ = -0.5;
  private _heights = new Float32Array(4);
  private _minY = 0;
  private _maxY = 0;

  get nx(): number {
    return this._nx;
  }
  get nz(): number {
    return this._nz;
  }
  get cellSizeX(): number {
    return this._cellSizeX;
  }
  get cellSizeZ(): number {
    return this._cellSizeZ;
  }
  get originX(): number {
    return this._originX;
  }
  get originZ(): number {
    return this._originZ;
  }
  get heights(): Float32Array {
    return this._heights;
  }

  /** Replace grid height samples (`nx * nz`, row-major over `z` then `x`). */
  setHeights(
    heights: Float32Array | readonly number[],
    nx: number,
    nz: number,
    cellSizeX = 1,
    cellSizeZ = 1,
    originX = -0.5 * (nx - 1) * cellSizeX,
    originZ = -0.5 * (nz - 1) * cellSizeZ
  ): void {
    if (!Number.isInteger(nx) || nx < 2 || !Number.isInteger(nz) || nz < 2) {
      throw new RangeError("ClothHeightfieldCollider requires nx >= 2 and nz >= 2.");
    }
    if (!(cellSizeX > 0 && Number.isFinite(cellSizeX) && cellSizeZ > 0 && Number.isFinite(cellSizeZ))) {
      throw new RangeError("ClothHeightfieldCollider cellSizeX and cellSizeZ must be finite positive numbers.");
    }
    if (heights.length < nx * nz)
      throw new RangeError("ClothHeightfieldCollider heights array is smaller than nx * nz.");
    const copy = new Float32Array(nx * nz);
    let minY = Infinity,
      maxY = -Infinity;
    for (let i = 0; i < nx * nz; i++) {
      const h = (copy[i] = heights[i]);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
    this._nx = nx;
    this._nz = nz;
    this._cellSizeX = cellSizeX;
    this._cellSizeZ = cellSizeZ;
    this._originX = originX;
    this._originZ = originZ;
    this._heights = copy;
    this._minY = minY;
    this._maxY = maxY;
    this._releaseBlob();
  }

  protected _resolveBlobEntry(): { blob: ClothBlobHandle; boundingRadius: number } | null {
    const s = this.entity.transform.lossyWorldScale,
      sx = Math.abs(s.x),
      sy = s.y,
      sz = Math.abs(s.z);
    return this._ensureOwnBlob(`${sx},${sy},${sz},${this.thickness}`, () => {
      const count = this._nx * this._nz,
        data = new Float32Array(8 + count);
      const ox = this._originX * sx,
        oz = this._originZ * sz,
        cx = this._cellSizeX * sx,
        cz = this._cellSizeZ * sz;
      const minY = (sy >= 0 ? this._minY : this._maxY) * sy,
        maxY = (sy >= 0 ? this._maxY : this._minY) * sy;
      data[0] = this._nx;
      data[1] = this._nz;
      data[2] = cx;
      data[3] = cz;
      data[4] = ox;
      data[5] = oz;
      data[6] = minY;
      data[7] = maxY;
      for (let i = 0; i < count; i++) data[8 + i] = this._heights[i] * sy;
      const th = this.thickness > 0 ? this.thickness * Math.abs(sy) : 0;
      const rx = Math.max(Math.abs(ox), Math.abs(ox + (this._nx - 1) * cx));
      const ry = this.thickness > 0 ? Math.max(Math.abs(minY - th), Math.abs(maxY)) : Infinity;
      const rz = Math.max(Math.abs(oz), Math.abs(oz + (this._nz - 1) * cz));
      return { data, boundingRadius: Number.isFinite(ry) ? Math.hypot(rx, ry, rz) : Infinity };
    });
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset + 1] = Math.max(0, this.thickness * Math.hypot(m[4], m[5], m[6]));
  }
}

export class ClothMeshCollider extends BaseBlobCollider {
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_MESH;
  thickness = 0.05;

  private _mesh: ModelMesh | null = null;
  private _positions: Float32Array | readonly Vector3[] | null = null;
  private _indices: Uint8Array | Uint16Array | Uint32Array | readonly number[] | null = null;

  get mesh(): ModelMesh | null {
    return this._mesh;
  }

  set mesh(value: ModelMesh | null) {
    if (this._mesh !== value) {
      this._mesh = value;
      this._positions = this._indices = null;
      this._releaseBlob();
    }
  }

  /** Supply raw triangle positions and indices directly instead of a ModelMesh. */
  setGeometry(
    positions: Float32Array | readonly Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | readonly number[]
  ): void {
    this._mesh = null;
    this._positions = positions;
    this._indices = indices;
    this._releaseBlob();
  }

  protected _resolveBlobEntry(): { blob: ClothBlobHandle; boundingRadius: number } | null {
    const s = this.entity.transform.lossyWorldScale;
    if (this._mesh) return getModelMeshBlob(this._mesh, s.x, s.y, s.z);
    if (!this._positions || !this._indices) return null;
    return this._ensureOwnBlob(`${s.x},${s.y},${s.z}`, () =>
      buildMeshColliderBvh(this._positions!, this._indices!, s.x, s.y, s.z)
    );
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset + 1] = Math.max(0, this.thickness * Math.hypot(m[4], m[5], m[6]));
  }
}

export type ClothCollider =
  | ClothSphereCollider
  | ClothCapsuleCollider
  | ClothBoxCollider
  | ClothPlaneCollider
  | ClothConvexCollider
  | ClothHeightfieldCollider
  | ClothMeshCollider;
