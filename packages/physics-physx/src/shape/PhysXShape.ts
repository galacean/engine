import type { PhysXApi, PxShapeHandle } from "../PhysXApi";
import { Quaternion, Vector3 } from "@galacean/engine";
import { IBoxPhysicsShape, ICapsulePhysicsShape, ISpherePhysicsShape } from "@galacean/engine-design";

import { PhysXPhysicsMaterial } from "../PhysXPhysicsMaterial";

/**
 * Native PhysX shape wrapper.
 */
export class PhysXShape implements IBoxPhysicsShape, ISpherePhysicsShape, ICapsulePhysicsShape {
  /** @internal */
  readonly _pxShape: PxShapeHandle;
  /** @internal */
  readonly _id: number;
  protected readonly _physX: PhysXApi;

  constructor(physX: PhysXApi, pxShape: PxShapeHandle, id: number) {
    this._physX = physX;
    this._pxShape = pxShape;
    this._id = id;
  }

  setLocalPose(p: Vector3, q: Quaternion): void {
    this._physX._pxShapeSetLocalPose(this._pxShape, p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  }

  setContactOffset(value: number): void {
    this._physX._pxShapeSetContactOffset(this._pxShape, value);
  }

  setMaterial(value: PhysXPhysicsMaterial): void {
    this._physX._pxShapeSetMaterial(this._pxShape, value._pxMaterial);
  }

  setCollisionLayer(layer: number): void {
    this._physX._pxShapeSetLayer(this._pxShape, layer);
  }

  setIsTrigger(value: boolean): void {
    this._physX._pxShapeSetTrigger(this._pxShape, value ? 1 : 0);
  }

  setHalfExtents(v: Vector3): void {
    this._physX._pxShapeSetBox(this._pxShape, v.x, v.y, v.z);
  }

  setRadius(radius: number): void {
    this._physX._pxShapeSetSphere(this._pxShape, radius);
  }

  setDimensions(radius: number, halfHeight: number): void {
    this._physX._pxShapeSetCapsule(this._pxShape, radius, halfHeight);
  }

  pointDistance(point: Vector3, out?: Vector3): number {
    const address = this._physX._pxShapePointDistance(this._pxShape, point.x, point.y, point.z);
    if (!address) return -1;
    const heap: Float32Array = this._physX.HEAPF32;
    const offset = address >>> 2;
    const squaredDistance = heap[offset + 3];
    if (squaredDistance === 0) {
      out?.copyFrom(point);
      return 0;
    }
    out?.copyFromArray(heap, offset);
    return Math.sqrt(squaredDistance);
  }

  destroy(): void {
    this._physX._pxShapeRelease(this._pxShape);
  }
}
