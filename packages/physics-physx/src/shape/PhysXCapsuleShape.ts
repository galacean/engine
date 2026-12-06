import { ICapsuleShape } from "@galacean/engine-design";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";
import { PhysXShape } from "./PhysXShape";

/**
 * Capsule shape in PhysX.
 */
export class PhysXCapsuleShape extends PhysXShape implements ICapsuleShape {
  constructor(
    physXPhysics: PhysXPhysics,
    uniqueID: number,
    radius: number,
    halfHeight: number,
    material: PhysXPhysicsMaterial
  ) {
    super(physXPhysics, new physXPhysics._physX.PxCapsuleGeometry(radius, halfHeight), material, uniqueID, true);
  }

  /**
   * {@inheritDoc ICapsuleShape.setDimensions }
   */
  setDimensions(radius: number, halfHeight: number): void {
    const geometry = this._pxGeometry;
    geometry.radius = radius;
    geometry.halfHeight = halfHeight;
    this._pxShape.setGeometry(geometry);
  }
}
