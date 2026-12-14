import { IPhysicsActor } from "@galacean/engine-design";
import { Quaternion, Utils, Vector3 } from "@galacean/engine";
import type { PhysXPhysics } from "./PhysXPhysics";
import type { PhysXPhysicsScene } from "./PhysXPhysicsScene";
import { PhysXShape } from "./shape/PhysXShape";

/**
 * PhysX rigid actor with a set of attached shapes.
 */
export class PhysXActor implements IPhysicsActor {
  /** @internal */
  _scene: PhysXPhysicsScene | null;
  /** @internal */
  readonly _pxActor: any;
  /** @internal */
  _shapeIds = new Array<number>();

  private _pxPtr: number;
  private readonly _setWorldPose: (
    actorPtr: number,
    x: number,
    y: number,
    z: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number
  ) => void;

  constructor(
    physics: PhysXPhysics,
    position: Vector3,
    rotation: Quaternion,
    create: "createRigidStatic" | "createRigidDynamic"
  ) {
    const { x, y, z } = position;
    this._pxActor = physics._pxPhysics[create](x, y, z, rotation.x, rotation.y, rotation.z, rotation.w);
    this._pxPtr = this._pxActor.getPointer();
    this._setWorldPose = physics._physX._pxSetWorldPose;
  }

  addShape(shape: PhysXShape): void {
    this._pxActor.attachShape(shape._pxShape);
    this._shapeIds.push(shape._id);
  }

  removeShape(shape: PhysXShape): void {
    this._pxActor.detachShape(shape._pxShape, true);
    Utils.removeFromArray(this._shapeIds, shape._id);
    this._scene?._removeShape(shape._id);
  }

  replaceShape(previousShape: PhysXShape, newShape: PhysXShape): void {
    this._pxActor.attachShape(newShape._pxShape);
    this._pxActor.detachShape(previousShape._pxShape, true);
    // Keep trigger overlaps tied to this collider ID across shape replacement.
    this._scene?._replaceShape(newShape._id);
  }

  setWorldTransform(position: Vector3, rotation: Quaternion): void {
    this._setWorldPose(this._pxPtr, position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w);
  }

  destroy(): void {
    this._pxPtr = 0;
    this._pxActor.release();
  }
}
