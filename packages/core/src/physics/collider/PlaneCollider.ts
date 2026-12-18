import { IPhysicsShape } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { ShapeCollider } from "./ShapeCollider";

/**
 * An infinite plane collider with a +Y normal in local space.
 * @remarks Simulation and queries use the plane when static or owned by a kinematic {@link Rigidbody}.
 */
export class PlaneCollider extends ShapeCollider {
  /**
   * Not supported by planes.
   * @returns -1
   */
  override getClosestPoint(point: Vector3, outClosestPoint: Vector3): number {
    console.error("PlaneCollider does not support getClosestPoint.");
    return -1;
  }

  /**
   * @internal
   */
  override _getVolumeDistance(): number {
    return -1;
  }

  /** @internal */
  override _supportsDynamicBody(): boolean {
    return false;
  }

  protected override _syncGeometry(): IPhysicsShape {
    return (
      this._nativeShape ??
      this._initializeNativeShape(this.engine._nativePhysics!.createPlaneShape(this._id, this._getNativeMaterial()))
    );
  }
}
