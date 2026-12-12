import { Quaternion, Vector3 } from "@galacean/engine";
import { IBoxShape, ICapsuleShape, ISphereShape } from "@galacean/engine-design";
import { PhysXPhysics } from "../PhysXPhysics";
import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";

/**
 * Native PhysX shape wrapper.
 */
export class PhysXShape implements IBoxShape, ISphereShape, ICapsuleShape {
  private static readonly _yAxis = new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2);
  private static readonly _tempRotation = new Quaternion();

  /** @internal */
  readonly _pxShape: any;
  /** @internal */
  readonly _id: number;

  protected _pxGeometry: any;

  private readonly _physX: any;
  private readonly _useYAxis: boolean;

  constructor(physXPhysics: PhysXPhysics, geometry: any, material: PhysXPhysicsMaterial, id: number, useYAxis = false) {
    const shape = physXPhysics._pxPhysics.createExclusiveShape(geometry, material._pxMaterial);
    this._pxGeometry = geometry;
    this._physX = physXPhysics._physX;
    this._id = id;
    this._pxShape = shape;
    this._useYAxis = useYAxis;
    shape.setUUID(id);
    if (useYAxis) {
      const axis = PhysXShape._yAxis;
      shape.setLocalPose(0, 0, 0, axis.x, axis.y, axis.z, axis.w);
    }
  }

  setLocalPose(position: Vector3, rotation: Quaternion): void {
    if (this._useYAxis) {
      const composed = PhysXShape._tempRotation;
      Quaternion.multiply(rotation, PhysXShape._yAxis, composed);
      rotation = composed;
    }
    this._pxShape.setLocalPose(position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w);
  }

  setContactOffset(offset: number): void {
    this._pxShape.setContactOffset(offset);
  }

  setMaterial(value: PhysXPhysicsMaterial): void {
    this._pxShape.setMaterial(value._pxMaterial);
  }

  setCollisionLayer(layer: number): void {
    this._pxShape.setGroup(layer);
  }

  setIsTrigger(value: boolean): void {
    this._pxShape.setIsTrigger(value);
  }

  setHalfExtents(halfExtents: Vector3): void {
    const geometry = this._pxGeometry;
    geometry.halfExtents = halfExtents;
    this._pxShape.setGeometry(geometry);
  }

  setRadius(radius: number): void {
    const geometry = this._pxGeometry;
    geometry.radius = radius;
    this._pxShape.setGeometry(geometry);
  }

  setDimensions(radius: number, halfHeight: number): void {
    const geometry = this._pxGeometry;
    geometry.radius = radius;
    geometry.halfHeight = halfHeight;
    this._pxShape.setGeometry(geometry);
  }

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

  destroy(): void {
    this._pxShape.release();
    this._pxGeometry.delete();
  }
}
