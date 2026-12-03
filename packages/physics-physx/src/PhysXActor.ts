import { IPhysicsActor } from "@galacean/engine-design";
import { Quaternion, Utils, Vector3 } from "@galacean/engine";
import type { PhysXPhysics } from "./PhysXPhysics";
import { PhysXShape } from "./shape/PhysXShape";
import { PhysXPhysicsScene } from "./PhysXPhysicsScene";

/**
 * PhysX rigid actor with a set of attached shapes.
 */
export class PhysXActor implements IPhysicsActor {
  /** @internal */
  _scene: PhysXPhysicsScene | null = null;
  /** @internal */
  readonly _pxActor: any;
  /** @internal */
  _shapeIds = new Array<number>();

  constructor(
    physics: PhysXPhysics,
    position: Vector3,
    rotation: Quaternion,
    create: "createRigidStatic" | "createRigidDynamic"
  ) {
    this._pxActor = physics._pxPhysics[create](
      position.x,
      position.y,
      position.z,
      rotation.x,
      rotation.y,
      rotation.z,
      rotation.w
    );
  }

  /**
   * {@inheritDoc IPhysicsActor.addShape }
   */
  addShape(shape: PhysXShape): void {
    this._pxActor.attachShape(shape._pxShape);
    this._shapeIds.push(shape._id);
    this._scene?._addShape(shape._id);
  }

  /**
   * {@inheritDoc IPhysicsActor.removeShape }
   */
  removeShape(shape: PhysXShape): void {
    this._pxActor.detachShape(shape._pxShape, true);
    Utils.removeFromArray(this._shapeIds, shape._id);
    this._scene?._removeShape(shape._id);
  }

  /**
   * {@inheritDoc IPhysicsActor.replaceShape }
   */
  replaceShape(previousShape: PhysXShape, newShape: PhysXShape): void {
    this._pxActor.attachShape(newShape._pxShape);
    this._pxActor.detachShape(previousShape._pxShape, true);
    // Keep trigger overlaps tied to this collider ID across shape replacement.
    this._scene?._replaceShape(newShape._id);
  }

  /**
   * {@inheritDoc IPhysicsActor.setWorldTransform }
   */
  setWorldTransform(position: Vector3, rotation: Quaternion): void {
    this._pxActor.setWorldPose(position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w);
  }

  /**
   * {@inheritDoc IPhysicsActor.getWorldTransform }
   */
  getWorldTransform(outPosition: Vector3, outRotation: Quaternion): void {
    const { translation, rotation } = this._pxActor.getGlobalPose();
    outPosition.copyFrom(translation);
    outRotation.copyFrom(rotation);
  }

  /**
   * {@inheritDoc IPhysicsActor.destroy }
   */
  destroy(): void {
    this._pxActor.release();
  }
}
