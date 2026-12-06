import {
  BoxColliderShape,
  CapsuleColliderShape,
  ColliderShape,
  ColliderShapeUpAxis,
  Component,
  Entity,
  Quaternion,
  SphereColliderShape,
  Transform,
  Vector3
} from "@galacean/engine";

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
  _writePose(data: Float32Array, offset: number): void {
    const transform = this.entity.transform;
    const m = transform.worldMatrix.elements;
    const o = this._offset;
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
    data[offset + 7] = 0;
    data[offset + 8] = 0;
    data[offset + 9] = 0;
    this._writeDimensions(transform, m, data, offset + 7);
  }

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
  override _writePose(data: Float32Array, offset: number, prevRotOffset = -1): void {
    const end = this.endEntity;
    if (!end || end.destroyed) {
      super._writePose(data, offset);
      return;
    }
    const start = this.entity.transform;
    const finish = end.transform;
    const sm = start.worldMatrix.elements;
    const fm = finish.worldMatrix.elements;
    const so = this.offset;
    const sox = so.x,
      soy = so.y,
      soz = so.z;
    const ax = sox === 0 && soy === 0 && soz === 0 ? sm[12] : sox * sm[0] + soy * sm[4] + soz * sm[8] + sm[12];
    const ay = sox === 0 && soy === 0 && soz === 0 ? sm[13] : sox * sm[1] + soy * sm[5] + soz * sm[9] + sm[13];
    const az = sox === 0 && soy === 0 && soz === 0 ? sm[14] : sox * sm[2] + soy * sm[6] + soz * sm[10] + sm[14];
    const eo = this._endOffset;
    const eox = eo.x,
      eoy = eo.y,
      eoz = eo.z;
    const bx = eox === 0 && eoy === 0 && eoz === 0 ? fm[12] : eox * fm[0] + eoy * fm[4] + eoz * fm[8] + fm[12];
    const by = eox === 0 && eoy === 0 && eoz === 0 ? fm[13] : eox * fm[1] + eoy * fm[5] + eoz * fm[9] + fm[13];
    const bz = eox === 0 && eoy === 0 && eoz === 0 ? fm[14] : eox * fm[2] + eoy * fm[6] + eoz * fm[10] + fm[14];

    data[offset] = (ax + bx) * 0.5;
    data[offset + 1] = (ay + by) * 0.5;
    data[offset + 2] = (az + bz) * 0.5;
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const length = Math.hypot(dx, dy, dz);

    const q = ClothCapsuleCollider._rotation;
    if (prevRotOffset >= 0) q.copyFromArray(data, prevRotOffset);
    else q.copyFrom(start.worldRotationQuaternion);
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

export type ClothCollider = ClothSphereCollider | ClothCapsuleCollider | ClothBoxCollider | ClothPlaneCollider;

const center = new Vector3();
const rotation = new Quaternion();

/** Pack a supported scene shape into the solver's world-space pose. */
export function writePhysicsShape(shape: ColliderShape, data: Float32Array, offset: number): number {
  const transform = shape.collider!.entity.transform;
  const scale = transform.lossyWorldScale,
    x = Math.abs(scale.x),
    y = Math.abs(scale.y),
    z = Math.abs(scale.z);
  const position = shape.position,
    angles = shape.rotation;
  center.set(position.x * x, position.y * y, position.z * z);
  Vector3.transformByQuat(center, transform.worldRotationQuaternion, center);
  center.add(transform.worldPosition).copyToArray(data, offset);
  const rad = Math.PI / 180;
  Quaternion.rotationYawPitchRoll(angles.y * rad, angles.x * rad, angles.z * rad, rotation);
  let kind: number;
  data.fill(0, offset + 7, offset + 10);
  if (shape instanceof SphereColliderShape) {
    kind = 0;
    data[offset + 7] = shape.radius * Math.max(x, y, z);
  } else if (shape instanceof CapsuleColliderShape) {
    kind = 1;
    const axis = shape.upAxis;
    if (axis === ColliderShapeUpAxis.X) rotation.rotateZ(-Math.PI / 2);
    else if (axis === ColliderShapeUpAxis.Z) rotation.rotateX(Math.PI / 2);
    data[offset + 7] = data[offset + 8] =
      shape.radius * (axis === 0 ? Math.max(y, z) : axis === 1 ? Math.max(x, z) : Math.max(x, y));
    data[offset + 9] = 0.5 * shape.height * (axis === 0 ? x : axis === 1 ? y : z);
  } else if (shape instanceof BoxColliderShape) {
    kind = 2;
    data[offset + 7] = 0.5 * shape.size.x * x;
    data[offset + 8] = 0.5 * shape.size.y * y;
    data[offset + 9] = 0.5 * shape.size.z * z;
  } else kind = 3;
  Quaternion.multiply(transform.worldRotationQuaternion, rotation, rotation);
  rotation.copyToArray(data, offset + 3);
  return kind;
}
