import type { PhysXApi, PxActorHandle } from "./PhysXApi";
import { IPhysicsActor } from "@galacean/engine-design";
import { Quaternion, Utils, Vector3 } from "@galacean/engine";
import type { PhysXPhysicsScene } from "./PhysXPhysicsScene";
import { PhysXShape } from "./shape/PhysXShape";

/**
 * PhysX rigid actor with a set of attached shapes.
 */
export class PhysXActor<T extends PxActorHandle = PxActorHandle> implements IPhysicsActor {
  /** @internal */
  _scene: PhysXPhysicsScene | null;
  /** @internal */
  _shapeIds = new Array<number>();
  private readonly _setWorldPose: PhysXApi["_pxActorSetWorldPose"];

  constructor(
    protected readonly _physX: PhysXApi,
    /** @internal */ readonly _pxActor: T
  ) {
    this._setWorldPose = _physX._pxActorSetWorldPose;
  }

  addShape(shape: PhysXShape): void {
    this._physX._pxActorAttach(this._pxActor, shape._pxShape);
    this._shapeIds.push(shape._id);
  }

  removeShape(shape: PhysXShape): void {
    this._physX._pxActorDetach(this._pxActor, shape._pxShape);
    Utils.removeFromArray(this._shapeIds, shape._id);
    this._scene?._removeShape(shape._id);
  }

  replaceShape(previousShape: PhysXShape, newShape: PhysXShape): void {
    this._physX._pxActorAttach(this._pxActor, newShape._pxShape);
    this._physX._pxActorDetach(this._pxActor, previousShape._pxShape);
    // Keep trigger overlaps tied to this collider ID across shape replacement.
    this._scene?._replaceShape(newShape._id);
  }

  setWorldTransform(position: Vector3, rotation: Quaternion): void {
    this._setWorldPose(
      this._pxActor,
      position.x,
      position.y,
      position.z,
      rotation.x,
      rotation.y,
      rotation.z,
      rotation.w
    );
  }

  destroy(): void {
    this._physX._pxActorRelease(this._pxActor);
  }
}
