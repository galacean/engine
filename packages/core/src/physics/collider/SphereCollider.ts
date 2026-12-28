import { ISpherePhysicsShape } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../../clone/CloneDecorators";
import { ColliderDirtyFlags } from "../enums/ColliderDirtyFlags";
import { PhysicsUtils } from "../PhysicsUtils";
import { Collider } from "./Collider";

/**
 * A sphere-shaped collider.
 */
export class SphereCollider extends Collider {
  @ignoreClone
  private _nativeRadius = 0;
  private _radius = 0.5;

  /**
   * The radius in local units.
   * @defaultValue 0.5
   * @remarks The world radius is the local radius multiplied by the largest absolute scale along the collider's axes.
   * A zero world radius disables the shape.
   * Negative or non-finite values log an error and leave the property unchanged.
   */
  get radius(): number {
    return this._radius;
  }

  set radius(value: number) {
    if (!PhysicsUtils.validateDimension(value, "SphereCollider radius")) return;
    if (this._radius !== value) {
      this._radius = value;
      this._markDirty(ColliderDirtyFlags.Geometry);
    }
  }

  protected override _syncGeometry(shape: ISpherePhysicsShape | null, scale: Vector3): ISpherePhysicsShape | null {
    const radius = this._radius * Math.max(scale.x, scale.y, scale.z);
    if (shape && Math.fround(radius) === this._nativeRadius) return shape;
    if (!PhysicsUtils.isValidPositiveFloat32(radius)) return null;
    if (shape) shape.setRadius(radius);
    else shape = this.engine._nativePhysics!.createSphereShape(this._id, radius, this._getNativeMaterial());
    this._nativeRadius = Math.fround(radius);
    return this._commitGeometry(shape);
  }
}
