import { CapsuleColliderDirection, ICapsuleShape } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";
import { PhysXShape } from "./PhysXShape";

/**
 * Capsule shape in PhysX.
 */
export class PhysXCapsuleShape extends PhysXShape implements ICapsuleShape {
  // Rotate the native X axis onto the requested capsule axis.
  private static readonly _axes: readonly (Quaternion | null)[] = [
    null,
    PhysXCapsuleShape._yAxis,
    new Quaternion(0, Math.SQRT1_2, 0, Math.SQRT1_2)
  ];
  private static readonly _identityRotation = new Quaternion();

  private _localPosition?: Vector3;
  private _localRotation?: Quaternion;

  constructor(
    physXPhysics: PhysXPhysics,
    uniqueID: number,
    radius: number,
    halfHeight: number,
    material: PhysXPhysicsMaterial,
    upAxis: CapsuleColliderDirection
  ) {
    super(
      physXPhysics,
      new physXPhysics._physX.PxCapsuleGeometry(radius, halfHeight),
      material,
      uniqueID,
      PhysXCapsuleShape._axes[upAxis]
    );
  }

  /**
   * {@inheritDoc IPhysicsShape.setLocalPose }
   */
  override setLocalPose(position: Vector3, rotation: Quaternion): void {
    (this._localPosition ||= new Vector3()).copyFrom(position);
    (this._localRotation ||= new Quaternion()).copyFrom(rotation);
    super.setLocalPose(position, rotation);
  }

  /**
   * {@inheritDoc ICapsuleShape.setDimensions }
   */
  setDimensions(radius: number, halfHeight: number, upAxis: CapsuleColliderDirection): void {
    const geometry = this._pxGeometry;
    geometry.radius = radius;
    geometry.halfHeight = halfHeight;
    this._pxShape.setGeometry(geometry);
    const axis = PhysXCapsuleShape._axes[upAxis];
    if (axis !== this._axis) {
      this._axis = axis;
      super.setLocalPose(
        this._localPosition ?? Vector3._zero,
        this._localRotation ?? PhysXCapsuleShape._identityRotation
      );
    }
  }
}
