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

  private static readonly _pose = {
    translation: new Vector3(),
    rotation: new Quaternion()
  };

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
    const address = this._pxShape.pointDistance(point);
    if (!address) return -1;
    const heap: Float32Array = this._physX.HEAPF32;
    const offset = address >>> 2;
    const distance = heap[offset + 3];
    if (distance > 0 && out) out.set(heap[offset], heap[offset + 1], heap[offset + 2]);
    return distance;
  }

  /**
   * {@inheritDoc IPhysicsShape.destroy }
   */
  destroy(): void {
    this._pxShape.release();
    this._pxGeometry.delete();
  }

  protected _setLocalPose(position: Vector3, rotation: Quaternion, axis?: Quaternion | null): void {
    const pose = PhysXShape._pose;
    const nativeRotation = pose.rotation;
    pose.translation.copyFrom(position);
    axis ? Quaternion.multiply(rotation, axis, nativeRotation) : nativeRotation.copyFrom(rotation);
    nativeRotation.normalize();
    this._pxShape.setLocalPose(pose);
  }

  protected _initialize(
    physXPhysics: PhysXPhysics,
    material: PhysXPhysicsMaterial,
    id: number,
    axis?: Quaternion | null
  ): void {
    const shape = physXPhysics._pxPhysics.createShape(
      this._pxGeometry,
      material._pxMaterial,
      true,
      physXPhysics._shapeFlags
    );
    this._physX = physXPhysics._physX;
    this._id = id;
    this._pxShape = shape;
    shape.setUUID(id);
    if (axis) this._setLocalPose(Vector3._zero, axis);
  }
}
