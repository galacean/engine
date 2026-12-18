import { ISphereShape } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ShapeColliderDirtyFlags } from "../enums/ShapeColliderDirtyFlags";
import { PhysicsUtils } from "../PhysicsUtils";
import { ShapeCollider } from "./ShapeCollider";

/**
 * A sphere-shaped collider.
 */
export class SphereCollider extends ShapeCollider {
  @ignoreClone
  private _nativeRadius = 0;
  private _radius = 0.5;

  /**
   * The radius in local units. Finite negative values are clamped to 0.
   * @defaultValue 0.5
   * @remarks The largest absolute world scale component determines the world radius. A zero world radius disables the shape.
   * @throws When the value is not finite.
   */
  get radius(): number {
    return this._radius;
  }

  set radius(value: number) {
    value = PhysicsUtils.clampNonNegative(value, "SphereCollider radius");
    if (this._radius !== value) {
      this._radius = value;
      this._markDirty(ShapeColliderDirtyFlags.Geometry);
    }
  }

  protected override _syncGeometry(shape: ISphereShape | null, scale: Vector3): ISphereShape | null {
    const radius = this._radius * Math.max(scale.x, scale.y, scale.z);
    if (shape && Math.fround(radius) === this._nativeRadius) return shape;
    if (!PhysicsUtils.isValidPositiveFloat32(radius)) return null;
    if (shape) shape.setRadius(radius);
    else shape = this.engine._nativePhysics!.createSphereShape(this._id, radius, this._getNativeMaterial());
    this._nativeRadius = Math.fround(radius);
    return this._commitGeometry(shape);
  }
}
