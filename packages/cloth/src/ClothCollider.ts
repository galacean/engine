import { Component, Entity, ModelMesh, Plane, Quaternion, Transform, Vector3 } from "@galacean/engine";
import { ClothSlot, type ClothMemoryViews } from "./ClothAbi";
import { ClothSimFrame, entityPointToSim, worldQuatToSim } from "./ClothFrame";
import { ClothBlobHandle, ClothRuntime, getModelMeshBlob, releaseClothBlob, uploadClothBlob } from "./ClothRuntime";
import { buildMeshColliderBvh } from "./TopologyBaker";

function worldScaleMax(m: Float32Array): number {
  const sx = m[0] * m[0] + m[1] * m[1] + m[2] * m[2];
  const sy = m[4] * m[4] + m[5] * m[5] + m[6] * m[6];
  const sz = m[8] * m[8] + m[9] * m[9] + m[10] * m[10];
  return Math.sqrt(Math.max(sx, sy, sz));
}

abstract class BaseClothCollider extends Component {
  /** Tangential Coulomb friction coefficient. */
  friction = 0.2;
  /** @internal */
  abstract readonly _kind: number;
  private _offset = new Vector3();

  /** Center in the collider entity's local space. */
  get offset(): Vector3 {
    return this._offset;
  }

  set offset(value: Vector3) {
    if (this._offset !== value) this._offset.copyFrom(value);
  }

  /**
   * @internal
   */
  _writePose(data: Float32Array, offset: number, _prevRotOffset?: number, frame: ClothSimFrame | null = null): void {
    const transform = this.entity.transform;
    const m = transform.worldMatrix.elements;
    const o = this._offset;
    if (frame) {
      entityPointToSim(this.entity, o, frame, data, offset);
      worldQuatToSim(transform.worldRotationQuaternion, frame, data, offset + 3);
    } else {
      const ox = o.x,
        oy = o.y,
        oz = o.z;
      if (ox === 0 && oy === 0 && oz === 0) {
        data[offset] = m[12];
        data[offset + 1] = m[13];
        data[offset + 2] = m[14];
      } else {
        data[offset] = ox * m[0] + oy * m[4] + oz * m[8] + m[12];
        data[offset + 1] = ox * m[1] + oy * m[5] + oz * m[9] + m[13];
        data[offset + 2] = ox * m[2] + oy * m[6] + oz * m[10] + m[14];
      }
      transform.worldRotationQuaternion.copyToArray(data, offset + 3);
    }
    data[offset + 7] = 0;
    data[offset + 8] = 0;
    data[offset + 9] = 0;
    this._writeDimensions(transform, m, data, offset + 7);
  }

  /** @internal Additional entity contributing to collider identity (e.g. capsule second cap). */
  _getSourceEntity(): Entity | null {
    return null;
  }

  /** @internal Accumulate auxiliary slot capacity required by this collider into `caps` indexed by `ClothSlot`. */
  _measureAux?(caps: Int32Array): void;

  /** @internal Write auxiliary slot data and update `(offset, countOrThickness, boundingRadius)` in `dims`. */
  _writeAux?(views: ClothMemoryViews, offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean;

  protected abstract _writeDimensions(transform: Transform, m: Float32Array, data: Float32Array, offset: number): void;
}

export class ClothSphereCollider extends BaseClothCollider {
  radius = 0.5;
  /** @internal */
  readonly _kind = 0;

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

  /** Radius at the local -Y end. */
  radius = 0.5;
  /** Radius at the local +Y end. Null follows radius. */
  endRadius: number | null = null;
  /** Center-to-center distance along local Y. */
  height = 1;
  /** Entity at the second cap. Null uses the capsule's local Y axis and height. */
  endEntity: Entity | null = null;
  /** @internal */
  readonly _kind = 1;
  private _endOffset = new Vector3();

  /** Cap center in the end entity's local space. */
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
    const start = this.entity.transform;
    const finish = end.transform;
    const sm = start.worldMatrix.elements;
    const fm = finish.worldMatrix.elements;
    let ax: number, ay: number, az: number, bx: number, by: number, bz: number;
    if (frame) {
      const pts = ClothCapsuleCollider._capPts;
      entityPointToSim(this.entity, this.offset, frame, pts, 0);
      entityPointToSim(end, this._endOffset, frame, pts, 3);
      ax = pts[0];
      ay = pts[1];
      az = pts[2];
      bx = pts[3];
      by = pts[4];
      bz = pts[5];
    } else {
      const so = this.offset;
      const sox = so.x,
        soy = so.y,
        soz = so.z;
      ax = sox === 0 && soy === 0 && soz === 0 ? sm[12] : sox * sm[0] + soy * sm[4] + soz * sm[8] + sm[12];
      ay = sox === 0 && soy === 0 && soz === 0 ? sm[13] : sox * sm[1] + soy * sm[5] + soz * sm[9] + sm[13];
      az = sox === 0 && soy === 0 && soz === 0 ? sm[14] : sox * sm[2] + soy * sm[6] + soz * sm[10] + sm[14];
      const eo = this._endOffset;
      const eox = eo.x,
        eoy = eo.y,
        eoz = eo.z;
      bx = eox === 0 && eoy === 0 && eoz === 0 ? fm[12] : eox * fm[0] + eoy * fm[4] + eoz * fm[8] + fm[12];
      by = eox === 0 && eoy === 0 && eoz === 0 ? fm[13] : eox * fm[1] + eoy * fm[5] + eoz * fm[9] + fm[13];
      bz = eox === 0 && eoy === 0 && eoz === 0 ? fm[14] : eox * fm[2] + eoy * fm[6] + eoz * fm[10] + fm[14];
    }

    data[offset] = (ax + bx) * 0.5;
    data[offset + 1] = (ay + by) * 0.5;
    data[offset + 2] = (az + bz) * 0.5;
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const length = Math.hypot(dx, dy, dz);

    const q = ClothCapsuleCollider._rotation;
    if (prevRotOffset >= 0) q.copyFromArray(data, prevRotOffset);
    else if (frame) {
      worldQuatToSim(start.worldRotationQuaternion, frame, ClothCapsuleCollider._capQ, 0);
      q.copyFromArray(ClothCapsuleCollider._capQ, 0);
    } else q.copyFrom(start.worldRotationQuaternion);
    q.normalize();
    if (length > 1e-6) {
      const invLen = 1 / length;
      const nx = dx * invLen,
        ny = dy * invLen,
        nz = dz * invLen;
      const axis = ClothCapsuleCollider._axis;
      Vector3.transformByQuat(axis.set(0, 1, 0), q, axis);
      const dot = axis.x * nx + axis.y * ny + axis.z * nz;
      const swing = ClothCapsuleCollider._swing;
      if (dot > -1 + 1e-6) {
        swing.set(axis.y * nz - axis.z * ny, axis.z * nx - axis.x * nz, axis.x * ny - axis.y * nx, 1 + dot).normalize();
      } else {
        if (Math.abs(axis.x) < 0.9) axis.set(0, axis.z, -axis.y);
        else axis.set(axis.y, -axis.x, 0);
        axis.normalize();
        swing.set(axis.x, axis.y, axis.z, 0);
      }
      Quaternion.multiply(swing, q, q);
      q.normalize();
    }
    q.copyToArray(data, offset + 3);
    data[offset + 7] = this.radius * worldScaleMax(sm);
    data[offset + 8] = (this.endRadius ?? this.radius) * worldScaleMax(fm);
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
    const scale = transform.lossyWorldScale;
    const radial = Math.max(Math.abs(scale.x), Math.abs(scale.z));
    const end = this.endRadius ?? this.radius;
    data[offset] = radial * (scale.y < 0 ? end : this.radius);
    data[offset + 1] = radial * (scale.y < 0 ? this.radius : end);
    data[offset + 2] = 0.5 * this.height * Math.abs(scale.y);
  }
}

export class ClothBoxCollider extends BaseClothCollider {
  /** @internal */
  readonly _kind = 2;
  private _size = new Vector3(1, 1, 1);

  /** Full extents along the local axes. */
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

/** Infinite plane whose outward normal points along local +Y. */
export class ClothPlaneCollider extends BaseClothCollider {
  /** @internal */
  readonly _kind = 3;

  protected _writeDimensions(): void {}
}

/** Convex polyhedron defined as the intersection of local-space half-spaces (`normal · p + distance <= 0`). */
export class ClothConvexCollider extends BaseClothCollider {
  /** Optional local-space bounding sphere radius for broad-phase culling. */
  boundingRadius = Infinity;
  /** @internal */
  readonly _kind = 4;
  private _planes: Plane[] = [];

  /** Normalized local-space boundary planes (`normal` points outward). */
  get planes(): readonly Plane[] {
    return this._planes;
  }

  /** Replace the convex polyhedron boundary planes, cloning and normalizing valid planes. */
  setPlanes(planes: readonly Plane[]): void {
    const next: Plane[] = [];
    for (let i = 0, n = planes.length; i < n; i++) {
      const src = planes[i];
      const len = src.normal.length();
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
    const ix = 1 / s.x;
    const iy = 1 / s.y;
    const iz = 1 / s.z;
    let written = 0;
    for (let i = 0, n = this._planes.length; i < n; i++) {
      const plane = this._planes[i];
      const ux = plane.normal.x * ix;
      const uy = plane.normal.y * iy;
      const uz = plane.normal.z * iz;
      const len = Math.hypot(ux, uy, uz);
      if (!(len > 1e-8)) continue;
      const inv = 1 / len;
      const p = offset + written * 4;
      data[p] = ux * inv;
      data[p + 1] = uy * inv;
      data[p + 2] = uz * inv;
      data[p + 3] = plane.distance * inv;
      written++;
    }
    return written;
  }

  /** @internal */
  override _measureAux(caps: Int32Array): void {
    caps[ClothSlot.ConvexPlanes] += this._planes.length;
  }

  /** @internal */
  override _writeAux(views: ClothMemoryViews, offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const planeOffset = offsets[ClothSlot.ConvexPlanes];
    const planeBase = views.addresses[ClothSlot.ConvexPlanes] >>> 2;
    const written = this._writePlanes(this.entity.transform, floats, planeBase + planeOffset * 4);
    floats[dimOffset] = planeOffset;
    floats[dimOffset + 1] = written;
    offsets[ClothSlot.ConvexPlanes] = planeOffset + written;
    return true;
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset + 2] = Number.isFinite(this.boundingRadius) ? this.boundingRadius * worldScaleMax(m) : Infinity;
  }
}

export class ClothHeightfieldCollider extends BaseClothCollider {
  /** Heightfield terrain collision kind (`5`). */
  readonly _kind = 5;
  /** Vertical slab thickness underneath terrain (`0` acts as semi-infinite ground half-space). */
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
  private _cacheKey = "";
  private _cachedData = new Float32Array(0);
  private _cachedRadius = 0;
  private _blob: ClothBlobHandle | null = null;
  private _blobKey = "";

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
    if (heights.length < nx * nz) {
      throw new RangeError("ClothHeightfieldCollider heights array is smaller than nx * nz.");
    }
    const copy = new Float32Array(nx * nz);
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < nx * nz; i++) {
      const h = heights[i];
      copy[i] = h;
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
    this._cacheKey = "";
    this._releaseBlob();
  }

  /** @internal */
  _getPackedData(transform: Transform): { data: Float32Array; boundingRadius: number } {
    const s = transform.lossyWorldScale;
    const sx = Math.abs(s.x);
    const sy = s.y;
    const sz = Math.abs(s.z);
    const key = `${sx},${sy},${sz},${this.thickness}`;
    if (this._cacheKey === key) {
      return { data: this._cachedData, boundingRadius: this._cachedRadius };
    }
    const count = this._nx * this._nz;
    if (this._cachedData.length !== 8 + count) this._cachedData = new Float32Array(8 + count);
    const out = this._cachedData;
    const ox = this._originX * sx;
    const oz = this._originZ * sz;
    const cx = this._cellSizeX * sx;
    const cz = this._cellSizeZ * sz;
    const absY = Math.abs(sy);
    const minY = (sy >= 0 ? this._minY : this._maxY) * sy;
    const maxY = (sy >= 0 ? this._maxY : this._minY) * sy;
    out[0] = this._nx;
    out[1] = this._nz;
    out[2] = cx;
    out[3] = cz;
    out[4] = ox;
    out[5] = oz;
    out[6] = minY;
    out[7] = maxY;
    for (let i = 0; i < count; i++) out[8 + i] = this._heights[i] * sy;
    const maxX = ox + (this._nx - 1) * cx;
    const maxZ = oz + (this._nz - 1) * cz;
    const th = this.thickness > 0 ? this.thickness * absY : 0;
    const rx = Math.max(Math.abs(ox), Math.abs(maxX));
    const ry = this.thickness > 0 ? Math.max(Math.abs(minY - th), Math.abs(maxY)) : Infinity;
    const rz = Math.max(Math.abs(oz), Math.abs(maxZ));
    this._cachedRadius = Number.isFinite(ry) ? Math.hypot(rx, ry, rz) : Infinity;
    this._cacheKey = key;
    return { data: out, boundingRadius: this._cachedRadius };
  }

  private _releaseBlob(): void {
    releaseClothBlob(this._blob);
    this._blob = null;
    this._blobKey = "";
  }

  private _ensureBlob(): ClothBlobHandle | null {
    const t = this.entity.transform;
    const s = t.lossyWorldScale;
    const key = `${Math.abs(s.x)},${s.y},${Math.abs(s.z)},${this.thickness}`;
    const memory = ClothRuntime._api.memory;
    if (!this._blob || this._blob.memory !== memory || this._blobKey !== key) {
      this._releaseBlob();
      const packed = this._getPackedData(t);
      if (packed.data.length) this._blob = uploadClothBlob(packed.data);
      this._blobKey = key;
    }
    return this._blob;
  }

  /** @internal */
  override _measureAux(): void {
    this._ensureBlob();
  }

  /** @internal */
  override _writeAux(_views: ClothMemoryViews, _offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const blob = this._ensureBlob();
    if (!blob) return false;
    floats[dimOffset] = blob.id;
    floats[dimOffset + 2] = this._cachedRadius;
    return true;
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    const s = Math.abs(m[5]);
    const scaleY = Math.hypot(m[4], s, m[6]);
    data[offset + 1] = Math.max(0, this.thickness * scaleY);
  }

  protected override _onDestroy(): void {
    this._releaseBlob();
    super._onDestroy();
  }
}

export class ClothMeshCollider extends BaseClothCollider {
  /** Triangle mesh BVH collision kind (`6`). */
  readonly _kind = 6;
  /** Solid penetration thickness behind triangle faces. */
  thickness = 0.05;

  private _mesh: ModelMesh | null = null;
  private _positions: Float32Array | readonly Vector3[] | null = null;
  private _indices: Uint8Array | Uint16Array | Uint32Array | readonly number[] | null = null;
  private _customCacheScale = "";
  private _customBvh: { data: Float32Array; boundingRadius: number } | null = null;
  private _customBlob: ClothBlobHandle | null = null;
  private _customBlobKey = "";

  get mesh(): ModelMesh | null {
    return this._mesh;
  }

  set mesh(value: ModelMesh | null) {
    if (this._mesh !== value) {
      this._mesh = value;
      this._positions = null;
      this._indices = null;
      this._customBvh = null;
      this._customCacheScale = "";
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
    this._customBvh = null;
    this._customCacheScale = "";
    this._releaseBlob();
  }

  private _releaseBlob(): void {
    releaseClothBlob(this._customBlob);
    this._customBlob = null;
    this._customBlobKey = "";
  }

  private _ensureBlobEntry(): { blob: ClothBlobHandle; boundingRadius: number } | null {
    const s = this.entity.transform.lossyWorldScale;
    if (this._mesh) return getModelMeshBlob(this._mesh, s.x, s.y, s.z);
    if (!this._positions || !this._indices) return null;
    const key = `${s.x},${s.y},${s.z}`;
    const memory = ClothRuntime._api.memory;
    if (this._customCacheScale !== key || !this._customBvh) {
      this._customBvh = buildMeshColliderBvh(this._positions, this._indices, s.x, s.y, s.z);
      this._customCacheScale = key;
      this._releaseBlob();
    }
    if (!this._customBvh.data.length) return null;
    if (!this._customBlob || this._customBlob.memory !== memory || this._customBlobKey !== key) {
      this._releaseBlob();
      this._customBlob = uploadClothBlob(this._customBvh.data);
      this._customBlobKey = key;
    }
    return { blob: this._customBlob, boundingRadius: this._customBvh.boundingRadius };
  }

  /** @internal */
  override _measureAux(): void {
    this._ensureBlobEntry();
  }

  /** @internal */
  override _writeAux(_views: ClothMemoryViews, _offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const entry = this._ensureBlobEntry();
    if (!entry) return false;
    floats[dimOffset] = entry.blob.id;
    floats[dimOffset + 2] = entry.boundingRadius;
    return true;
  }

  protected _writeDimensions(_transform: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    const sy = Math.hypot(m[4], m[5], m[6]);
    data[offset + 1] = Math.max(0, this.thickness * sy);
  }

  protected override _onDestroy(): void {
    this._releaseBlob();
    super._onDestroy();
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
