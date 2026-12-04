import { Component, Vector3 } from "@galacean/engine";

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
  /** Radius at the local -Y end. */
  radius = 0.5;
  /** Radius at the local +Y end. Null follows radius. */
  endRadius: number | null = null;
  /** Center-to-center distance along local Y. */
  height = 1;
  /** @internal */
  readonly _kind = 1;

  protected _writeDimensions(scale: Vector3, data: Float32Array, offset: number): void {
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
