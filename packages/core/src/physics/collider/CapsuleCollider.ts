import { ICapsuleShape, IPhysicsShape, ISphereShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { CapsuleColliderDirection } from "../enums/CapsuleColliderDirection";
import { ShapeColliderDirtyFlags } from "../enums/ShapeColliderDirtyFlags";
import { PhysicsUtils } from "../PhysicsUtils";
import { ShapeCollider } from "./ShapeCollider";

/**
 * A capsule-shaped collider.
 * @remarks The absolute world scale along {@link direction} scales the total height, and the larger scale across
 * the other two axes scales the radius. If the scaled total height is at or below twice the scaled radius, the collider
 * degenerates to a sphere of the scaled radius.
 */
export class CapsuleCollider extends ShapeCollider {
  // Rotate the canonical +Y capsule onto the selected local axis.
  private static readonly _directionRotations: readonly (Quaternion | null)[] = [
    new Quaternion(0, 0, -Math.SQRT1_2, Math.SQRT1_2),
    null,
    new Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2)
  ];

  private _radius = 0.5;
  private _height = 2;
  private _direction = CapsuleColliderDirection.Y;
  @ignoreClone
  private _nativeRadius = 0;
  @ignoreClone
  private _nativeHalfHeight = 0;

  /**
   * The radius of the capsule in the Entity's local space. Finite negative values are clamped to 0.
   * @defaultValue 0.5
   * @throws When the value is not finite.
   */
  get radius(): number {
    return this._radius;
  }

  set radius(value: number) {
    value = PhysicsUtils.clampNonNegative(value, "CapsuleCollider radius");
    if (this._radius !== value) {
      this._radius = value;
      this._markDirty(ShapeColliderDirtyFlags.Geometry);
    }
  }

  /**
   * The total height in local units, including both caps. Finite negative values are clamped to 0.
   * @defaultValue 2
   * @remarks If the scaled total height is at or below twice the scaled radius, the collider degenerates to a sphere of the scaled radius.
   * @throws When the value is not finite.
   */
  get height(): number {
    return this._height;
  }

  set height(value: number) {
    value = PhysicsUtils.clampNonNegative(value, "CapsuleCollider height");
    if (this._height !== value) {
      this._height = value;
      this._markDirty(ShapeColliderDirtyFlags.Geometry);
    }
  }

  /**
   * The local axis the capsule is aligned with.
   * @defaultValue `CapsuleColliderDirection.Y`
   * @throws When the value is not a valid {@link CapsuleColliderDirection}.
   */
  get direction(): CapsuleColliderDirection {
    return this._direction;
  }

  set direction(value: CapsuleColliderDirection) {
    if (
      value !== CapsuleColliderDirection.X &&
      value !== CapsuleColliderDirection.Y &&
      value !== CapsuleColliderDirection.Z
    ) {
      throw new Error(`Unsupported CapsuleCollider direction: ${value}`);
    }
    if (this._direction !== value) {
      this._direction = value;
      this._markDirty(ShapeColliderDirtyFlags.Geometry | ShapeColliderDirtyFlags.ShapePose);
    }
  }

  protected override _getLocalRotation(): Quaternion | null {
    return this._nativeHalfHeight === 0 ? null : CapsuleCollider._directionRotations[this._direction];
  }

  protected override _syncGeometry(shape: IPhysicsShape | null, scale: Vector3): IPhysicsShape | null {
    const direction = this._direction;
    let radialScale: number;
    let heightScale: number;
    switch (direction) {
      case CapsuleColliderDirection.X:
        radialScale = Math.max(scale.y, scale.z);
        heightScale = scale.x;
        break;
      case CapsuleColliderDirection.Y:
        radialScale = Math.max(scale.x, scale.z);
        heightScale = scale.y;
        break;
      case CapsuleColliderDirection.Z:
        radialScale = Math.max(scale.x, scale.y);
        heightScale = scale.z;
        break;
      default: {
        const exhaustive: never = direction;
        return exhaustive;
      }
    }
    const radius = this._radius * radialScale;
    const halfHeight = PhysicsUtils.getCapsuleHalfHeight(radius, this._height * heightScale);
    if (Number.isNaN(halfHeight)) return null;
    const isSphere = halfHeight === 0;
    if (!shape || (this._nativeHalfHeight === 0) !== isSphere) {
      const material = this._getNativeMaterial();
      const physics = this.engine._nativePhysics!;
      shape = isSphere
        ? physics.createSphereShape(this._id, radius, material)
        : physics.createCapsuleShape(this._id, radius, halfHeight, material);
    } else {
      if (Math.fround(radius) === this._nativeRadius && Math.fround(halfHeight) === this._nativeHalfHeight)
        return shape;
      if (isSphere) (shape as ISphereShape).setRadius(radius);
      else (shape as ICapsuleShape).setDimensions(radius, halfHeight);
    }
    this._nativeRadius = Math.fround(radius);
    this._nativeHalfHeight = Math.fround(halfHeight);
    return this._commitGeometry(shape);
  }
}
