import {
  BoxColliderShape,
  CapsuleColliderShape,
  ColliderShape,
  ColliderShapeUpAxis,
  Component,
  Entity,
  Quaternion,
  SphereColliderShape,
  Vector3
} from "@galacean/engine";

abstract class BaseClothCollider extends Component {
  private static _center = new Vector3();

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
    const center = BaseClothCollider._center;
    Vector3.transformCoordinate(this._offset, transform.worldMatrix, center);
    center.copyToArray(data, offset);
    transform.worldRotationQuaternion.copyToArray(data, offset + 3);
    data.fill(0, offset + 7, offset + 10);
    this._writeDimensions(transform.lossyWorldScale, data, offset + 7);
  }

  protected abstract _writeDimensions(scale: Vector3, data: Float32Array, offset: number): void;
}

export class ClothSphereCollider extends BaseClothCollider {
  radius = 0.5;
  /** @internal */
  readonly _kind = 0;

  protected _writeDimensions(scale: Vector3, data: Float32Array, offset: number): void {
    data[offset] = this.radius * Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
  }
}

export class ClothCapsuleCollider extends BaseClothCollider {
  private static _start = new Vector3();
  private static _direction = new Vector3();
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
    const a = ClothCapsuleCollider._start;
    const direction = ClothCapsuleCollider._direction;
    Vector3.transformCoordinate(this.offset, start.worldMatrix, a);
    Vector3.transformCoordinate(this._endOffset, finish.worldMatrix, direction);
    data[offset] = (a.x + direction.x) * 0.5;
    data[offset + 1] = (a.y + direction.y) * 0.5;
    data[offset + 2] = (a.z + direction.z) * 0.5;
    direction.subtract(a);
    const length = direction.length();

    const q = ClothCapsuleCollider._rotation;
    if (prevRotOffset >= 0) q.copyFromArray(data, prevRotOffset);
    else q.copyFrom(start.worldRotationQuaternion);
    q.normalize();
    if (length > 1e-6) {
      direction.scale(1 / length);
      const axis = ClothCapsuleCollider._axis;
      Vector3.transformByQuat(axis.set(0, 1, 0), q, axis);
      const dot = Vector3.dot(axis, direction);
      const swing = ClothCapsuleCollider._swing;
      if (dot > -1 + 1e-6) {
        Vector3.cross(axis, direction, axis);
        swing.set(axis.x, axis.y, axis.z, 1 + dot).normalize();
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
    const startScale = start.lossyWorldScale;
    const endScale = finish.lossyWorldScale;
    data[offset + 7] = this.radius * Math.max(Math.abs(startScale.x), Math.abs(startScale.y), Math.abs(startScale.z));
    data[offset + 8] =
      (this.endRadius ?? this.radius) * Math.max(Math.abs(endScale.x), Math.abs(endScale.y), Math.abs(endScale.z));
    data[offset + 9] = length > 1e-6 ? 0.5 * length : 0;
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this.endEntity = null;
  }

  protected override _writeDimensions(scale: Vector3, data: Float32Array, offset: number): void {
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

  protected _writeDimensions(scale: Vector3, data: Float32Array, offset: number): void {
    data[offset] = 0.5 * this._size.x * Math.abs(scale.x);
    data[offset + 1] = 0.5 * this._size.y * Math.abs(scale.y);
    data[offset + 2] = 0.5 * this._size.z * Math.abs(scale.z);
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
