import { Component, Entity, ModelMesh, Plane, Quaternion, Transform, Vector3, ignoreClone } from "@galacean/engine";
import * as A from "./ClothAbiLayout";
import { HeightfieldSpec, buildHeightfieldBlob, buildMeshColliderBvh } from "./ClothBvh";
import { ClothSimFrame, writeDir, writeEntityPoint, writeQuat } from "./ClothFrame";
import {
  ClothBlobHandle,
  ClothMemoryViews,
  ClothRuntime,
  getModelMeshBlob,
  releaseClothBlob,
  uploadClothBlob
} from "./ClothRuntime";

const colLen = (m: Float32Array, o: number) => Math.hypot(m[o], m[o + 1], m[o + 2]);
const worldScaleMax = (m: Float32Array) => Math.max(colLen(m, 0), colLen(m, 4), colLen(m, 8));

export enum ClothWindZoneMode {
  Directional,
  Spherical
}

export class ClothWindZone extends Component {
  private static _zero = new Vector3();
  mode = ClothWindZoneMode.Directional;
  strength = 1;
  turbulence = 0;
  radius = 0.5;
  falloff = 1;
  private _size = new Vector3(1, 1, 1);
  get size(): Vector3 {
    return this._size;
  }
  set size(value: Vector3) {
    if (value !== this._size) this._size.copyFrom(value);
  }
  /** @internal */
  _write(data: Float32Array, offset: number, frame: ClothSimFrame | null = null): void {
    const t = this.entity.transform;
    const s = t.lossyWorldScale;
    writeEntityPoint(this.entity, ClothWindZone._zero, frame, data, offset + A.ZONE_CENTER);
    writeQuat(t.worldRotationQuaternion, frame, data, offset + A.ZONE_ROTATION);
    writeDir(t.worldForward, frame, data, offset + A.ZONE_FORWARD);
    if (this.mode === A.WIND_MODE_DIRECTIONAL) {
      data[offset + A.ZONE_DIMENSIONS] = 0.5 * this.size.x * Math.abs(s.x);
      data[offset + A.ZONE_DIMENSIONS + 1] = 0.5 * this.size.y * Math.abs(s.y);
      data[offset + A.ZONE_DIMENSIONS + 2] = 0.5 * this.size.z * Math.abs(s.z);
    } else data[offset + A.ZONE_DIMENSIONS] = this.radius * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    data[offset + A.ZONE_STRENGTH] = this.strength;
    data[offset + A.ZONE_TURBULENCE] = this.turbulence;
    data[offset + A.ZONE_FALLOFF] = this.falloff;
  }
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
    writeQuat(t.worldRotationQuaternion, frame, data, offset + 3);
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
  thickness = 0;
  @ignoreClone
  private _blobState: {
    blob: ClothBlobHandle;
    sx: number;
    sy: number;
    sz: number;
    extra: number;
    boundingRadius: number;
  } | null = null;
  protected _releaseBlob(): void {
    releaseClothBlob(this._blobState?.blob);
    this._blobState = null;
  }
  protected _ensureOwnBlob(
    sx: number,
    sy: number,
    sz: number,
    extra: number,
    build: () => { data: Float32Array; boundingRadius: number } | null
  ): { blob: ClothBlobHandle; boundingRadius: number } | null {
    const cur = this._blobState;
    if (
      cur &&
      cur.blob.memory === ClothRuntime._api.memory &&
      cur.sx === sx &&
      cur.sy === sy &&
      cur.sz === sz &&
      cur.extra === extra
    )
      return cur;
    this._releaseBlob();
    const built = build();
    if (!built?.data.length) return null;
    this._blobState = {
      blob: uploadClothBlob(built.data),
      sx,
      sy,
      sz,
      extra,
      boundingRadius: built.boundingRadius
    };
    return this._blobState;
  }
  protected abstract _resolveBlobEntry(): { blob: ClothBlobHandle; boundingRadius: number } | null;
  /** @internal */
  override _measureAux(): void {
    this._resolveBlobEntry();
  }
  /** @internal */
  override _writeAux(_v: ClothMemoryViews, _o: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const entry = this._resolveBlobEntry();
    if (!entry) return false;
    floats[dimOffset] = entry.blob.id;
    floats[dimOffset + 2] = entry.boundingRadius;
    return true;
  }
  protected _writeDimensions(_t: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset + 1] = Math.max(0, this.thickness * colLen(m, 4));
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
  protected _writeDimensions(_t: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset] = this.radius * worldScaleMax(m);
  }
}

export class ClothCapsuleCollider extends BaseClothCollider {
  private static _axis = new Vector3();
  private static _dir = new Vector3();
  private static _cross = new Vector3();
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
    if (!end || end.destroyed) return super._writePose(data, offset, prevRotOffset, frame);
    const start = this.entity.transform;
    const pts = ClothCapsuleCollider._capPts;
    writeEntityPoint(this.entity, this.offset, frame, pts, 0);
    writeEntityPoint(end, this._endOffset, frame, pts, 3);
    const dir = ClothCapsuleCollider._dir.set(pts[3] - pts[0], pts[4] - pts[1], pts[5] - pts[2]);
    for (let k = 0; k < 3; k++) data[offset + k] = (pts[k] + pts[k + 3]) * 0.5;
    const len = dir.length();
    const q = ClothCapsuleCollider._rotation;
    if (prevRotOffset >= 0) q.copyFromArray(data, prevRotOffset);
    else {
      writeQuat(start.worldRotationQuaternion, frame, ClothCapsuleCollider._capQ, 0);
      q.copyFromArray(ClothCapsuleCollider._capQ, 0);
    }
    q.normalize();
    if (len > 1e-6) {
      dir.scale(1 / len);
      const axis = ClothCapsuleCollider._axis;
      Vector3.transformByQuat(axis.set(0, 1, 0), q, axis);
      const dot = Vector3.dot(axis, dir);
      const swing = ClothCapsuleCollider._swing;
      if (dot > -1 + 1e-6) {
        Vector3.cross(axis, dir, ClothCapsuleCollider._cross);
        const c = ClothCapsuleCollider._cross;
        swing.set(c.x, c.y, c.z, 1 + dot).normalize();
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
  readonly _kind = A.COLLIDER_KIND_BOX;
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
    for (const src of planes) {
      const len = src.normal.length();
      if (!(len > 1e-8)) continue;
      next.push(new Plane(src.normal.clone().scale(1 / len), src.distance / len));
    }
    this._planes = next;
  }
  /** @internal */
  _writePlanes(transform: Transform, data: Float32Array, offset: number): number {
    const s = transform.lossyWorldScale;
    if (Math.abs(s.x) <= 1e-8 || Math.abs(s.y) <= 1e-8 || Math.abs(s.z) <= 1e-8) return 0;
    let written = 0;
    for (const plane of this._planes) {
      const ux = plane.normal.x / s.x;
      const uy = plane.normal.y / s.y;
      const uz = plane.normal.z / s.z;
      const len = Math.hypot(ux, uy, uz);
      if (!(len > 1e-8)) continue;
      const p = offset + written++ * 4;
      data[p] = ux / len;
      data[p + 1] = uy / len;
      data[p + 2] = uz / len;
      data[p + 3] = plane.distance / len;
    }
    return written;
  }
  /** @internal */
  override _measureAux(caps: Int32Array): void {
    caps[A.SLOT_CONVEX_PLANES] += this._planes.length;
  }
  /** @internal */
  override _writeAux(views: ClothMemoryViews, offsets: Int32Array, floats: Float32Array, dimOffset: number): boolean {
    const planeOff = offsets[A.SLOT_CONVEX_PLANES];
    const written = this._writePlanes(
      this.entity.transform,
      floats,
      (views.addresses[A.SLOT_CONVEX_PLANES] >>> 2) + planeOff * 4
    );
    floats[dimOffset] = planeOff;
    floats[dimOffset + 1] = written;
    offsets[A.SLOT_CONVEX_PLANES] = planeOff + written;
    return true;
  }
  protected _writeDimensions(_t: Transform, m: Float32Array, data: Float32Array, offset: number): void {
    data[offset + 2] = Number.isFinite(this.boundingRadius) ? this.boundingRadius * worldScaleMax(m) : Infinity;
  }
}

export class ClothHeightfieldCollider extends BaseBlobCollider {
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_HEIGHTFIELD;
  private _spec: HeightfieldSpec = {
    nx: 2,
    nz: 2,
    cellSizeX: 1,
    cellSizeZ: 1,
    originX: -0.5,
    originZ: -0.5,
    heights: new Float32Array(4),
    minY: 0,
    maxY: 0
  };
  get nx(): number {
    return this._spec.nx;
  }
  get nz(): number {
    return this._spec.nz;
  }
  get cellSizeX(): number {
    return this._spec.cellSizeX;
  }
  get cellSizeZ(): number {
    return this._spec.cellSizeZ;
  }
  get originX(): number {
    return this._spec.originX;
  }
  get originZ(): number {
    return this._spec.originZ;
  }
  get heights(): Float32Array {
    return this._spec.heights;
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
    if (!Number.isInteger(nx) || nx < 2 || !Number.isInteger(nz) || nz < 2)
      throw new RangeError("ClothHeightfieldCollider requires nx >= 2 and nz >= 2.");
    if (!(cellSizeX > 0 && Number.isFinite(cellSizeX) && cellSizeZ > 0 && Number.isFinite(cellSizeZ)))
      throw new RangeError("ClothHeightfieldCollider cellSizeX and cellSizeZ must be finite positive numbers.");
    if (heights.length < nx * nz)
      throw new RangeError("ClothHeightfieldCollider heights array is smaller than nx * nz.");
    const copy = new Float32Array(nx * nz);
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < nx * nz; i++) {
      const h = (copy[i] = heights[i]);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
    this._spec = { nx, nz, cellSizeX, cellSizeZ, originX, originZ, heights: copy, minY, maxY };
    this._releaseBlob();
  }
  protected _resolveBlobEntry() {
    const s = this.entity.transform.lossyWorldScale;
    const sx = Math.abs(s.x);
    const sy = s.y;
    const sz = Math.abs(s.z);
    return this._ensureOwnBlob(sx, sy, sz, this.thickness, () =>
      buildHeightfieldBlob(this._spec, this.thickness, sx, sy, sz)
    );
  }
}

export class ClothMeshCollider extends BaseBlobCollider {
  /** @internal */
  readonly _kind = A.COLLIDER_KIND_MESH;
  override thickness = 0.05;
  @ignoreClone
  private _mesh: ModelMesh | null = null;
  private _positions: Float32Array | readonly Vector3[] | null = null;
  private _indices: Uint8Array | Uint16Array | Uint32Array | readonly number[] | null = null;
  get mesh(): ModelMesh | null {
    return this._mesh;
  }
  set mesh(value: ModelMesh | null) {
    if (this._mesh === value) return;
    if (this._mesh && !this._mesh.destroyed) this._addResourceReferCount(this._mesh, -1);
    this._mesh = value;
    if (value) this._addResourceReferCount(value, 1);
    this._positions = this._indices = null;
    this._releaseBlob();
  }
  /** Supply raw triangle positions and indices directly instead of a ModelMesh. */
  setGeometry(
    positions: Float32Array | readonly Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | readonly number[]
  ): void {
    this.mesh = null;
    this._positions = positions;
    this._indices = indices;
    this._releaseBlob();
  }
  /** @internal */
  _onClone(target: ClothMeshCollider): void {
    if (this._mesh) target.mesh = this._mesh;
  }
  protected _resolveBlobEntry() {
    const s = this.entity.transform.lossyWorldScale;
    if (this._mesh) return getModelMeshBlob(this._mesh, s.x, s.y, s.z);
    if (!this._positions || !this._indices) return null;
    return this._ensureOwnBlob(s.x, s.y, s.z, 0, () =>
      buildMeshColliderBvh(this._positions!, this._indices!, s.x, s.y, s.z)
    );
  }
  protected override _onDestroy(): void {
    this.mesh = null;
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
