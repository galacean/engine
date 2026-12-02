import { Quaternion, Vector3 } from "@galacean/engine";
import { IPhysicsShape } from "@galacean/engine-design";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";

/**
 * Abstract base class for PhysX shapes.
 */
export abstract class PhysXShape implements IPhysicsShape {
  /** @internal */
  static readonly _yAxis = new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2);

  private static readonly _tempRotation = new Quaternion();

  /** @internal */
  _pxShape: any;
  /** @internal */
  _id: number;

  protected _pxGeometry: any;
  private _physX: any;

  /**
   * {@inheritDoc IPhysicsShape.setLocalPose }
   */
  setLocalPose(position: Vector3, rotation: Quaternion): void {
    this._setLocalPose(position, rotation);
  }

  /**
   * {@inheritDoc IPhysicsShape.setContactOffset }
   * @default 0.02f * PxTolerancesScale::length
   */
  setContactOffset(offset: number): void {
    // PhysX requires the contact offset to be greater than the zero rest offset.
    this._pxShape.setContactOffsets(Math.max(offset, 2 ** -126), 0);
  }

  /**
   * {@inheritDoc IPhysicsShape.setMaterial }
   */
  setMaterial(value: PhysXPhysicsMaterial): void {
    this._pxShape.setMaterial(value._pxMaterial);
  }

  /**
   * {@inheritDoc IPhysicsShape.setCollisionLayer }
   */
  setCollisionLayer(layer: number): void {
    this._pxShape.setGroup(layer);
  }

  /**
   * {@inheritDoc IPhysicsShape.setIsTrigger }
   */
  setIsTrigger(value: boolean): void {
    this._pxShape.setIsTrigger(value);
  }

  /**
   * {@inheritDoc IPhysicsShape.pointDistance }
   */
  pointDistance(point: Vector3, out?: Vector3): number {
    const address = this._pxShape.pointDistance(point.x, point.y, point.z);
    if (!address) return -1;
    const heap: Float32Array = this._physX.HEAPF32;
    const offset = address >>> 2;
    const squaredDistance = heap[offset + 3];
    if (squaredDistance === 0) {
      out?.copyFrom(point);
      return 0;
    }
    out?.set(heap[offset], heap[offset + 1], heap[offset + 2]);
    return Math.sqrt(squaredDistance);
  }

  /**
   * {@inheritDoc IPhysicsShape.destroy }
   */
  destroy(): void {
    this._pxShape.release();
    this._pxGeometry.delete();
  }

  protected _setLocalPose(position: Vector3, rotation: Quaternion, axis?: Quaternion | null): void {
    if (axis) {
      const composed = PhysXShape._tempRotation;
      Quaternion.multiply(rotation, axis, composed);
      rotation = composed;
    }
    this._pxShape.setLocalPose(position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w);
  }

  protected _initialize(
    physXPhysics: PhysXPhysics,
    material: PhysXPhysicsMaterial,
    id: number,
    axis?: Quaternion | null
  ): void {
    const shape = physXPhysics._pxPhysics.createExclusiveShape(this._pxGeometry, material._pxMaterial);
    this._physX = physXPhysics._physX;
    this._id = id;
    this._pxShape = shape;
    shape.setUUID(id);
    if (axis) this._setLocalPose(Vector3._zero, axis);
  }
}
