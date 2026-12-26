import type { PhysXApi, PxControllerHandle, PxSceneHandle } from "./PhysXApi";
import {
  ControllerCollisionFlag,
  ControllerNonWalkableMode,
  ICharacterController,
  CharacterControllerOptions
} from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine";
import { PhysXPhysicsMaterial } from "./PhysXPhysicsMaterial";
import type { PhysXPhysicsScene } from "./PhysXPhysicsScene";

/**
 * PhysX capsule controller attached to a scene.
 */
export class PhysXCharacterController implements ICharacterController {
  /**
   * @internal
   */
  static _create(
    scene: PhysXPhysicsScene,
    physX: PhysXApi,
    handle: PxSceneHandle,
    options: CharacterControllerOptions
  ): PhysXCharacterController | null {
    const radius = Math.fround(options.radius);
    const height = PhysXCharacterController._getNativeHeight(radius, options.halfHeight);
    const stepOffset = PhysXCharacterController._getNativeStepOffset(radius, height, options.stepOffset);
    const {
      position: p,
      upDirection: up,
      colliderId,
      material,
      contactOffset,
      slopeLimit,
      nonWalkableMode,
      collisionLayer
    } = options;
    const pxController = physX._pxCreateController(
      handle,
      colliderId,
      (material as PhysXPhysicsMaterial)._pxMaterial,
      radius,
      height,
      p.x,
      p.y,
      p.z,
      up.x,
      up.y,
      up.z,
      contactOffset,
      stepOffset,
      Math.cos((slopeLimit * Math.PI) / 180),
      nonWalkableMode,
      collisionLayer
    );
    if (!pxController) {
      console.error("CharacterController: failed to create the controller, check its geometry and stepOffset.");
      return null;
    }
    return new PhysXCharacterController(scene, physX, pxController, colliderId);
  }

  private static _getNativeHeight(radius: number, halfHeight: number): number {
    // PhysX needs a positive cylinder height, including after the proxy scales it.
    return Math.max(Math.fround(halfHeight * 2), radius * 1e-4);
  }

  private static _getNativeStepOffset(radius: number, height: number, stepOffset: number): number {
    const totalHeight = Math.fround(height + Math.fround(radius * 2));
    return Math.min(Math.fround(stepOffset), totalHeight);
  }

  private constructor(
    private readonly _scene: PhysXPhysicsScene,
    private readonly _physX: PhysXApi,
    private readonly _pxController: PxControllerHandle,
    private readonly _id: number
  ) {}

  setCapsule(radius: number, halfHeight: number, stepOffset: number): void {
    radius = Math.fround(radius);
    const height = PhysXCharacterController._getNativeHeight(radius, halfHeight);
    stepOffset = PhysXCharacterController._getNativeStepOffset(radius, height, stepOffset);
    this._physX._pxControllerSetCapsule(this._pxController, radius, height, stepOffset);
  }

  setContactOffset(offset: number): void {
    this._physX._pxControllerSetContactOffset(this._pxController, offset);
  }

  setMaterial(material: PhysXPhysicsMaterial): void {
    this._physX._pxControllerSetMaterial(this._pxController, material._pxMaterial);
  }

  setCollisionLayer(layer: number): void {
    this._physX._pxControllerSetLayer(this._pxController, layer);
  }

  move(displacement: Vector3, minDistance: number, elapsedTime: number, outPosition: Vector3): ControllerCollisionFlag {
    const offset =
      this._physX._pxControllerMove(
        this._pxController,
        displacement.x,
        displacement.y,
        displacement.z,
        minDistance,
        elapsedTime
      ) >>> 3;
    const heap: Float64Array = this._physX.HEAPF64;
    const flags = heap[offset];
    outPosition.copyFromArray(heap, offset + 1);
    return flags;
  }

  setPosition(position: Vector3): void {
    this._physX._pxControllerSetPosition(this._pxController, position.x, position.y, position.z);
  }

  setNonWalkableMode(flag: ControllerNonWalkableMode): void {
    this._physX._pxControllerSetNonWalkableMode(this._pxController, flag);
  }

  setUpDirection(up: Vector3): void {
    this._physX._pxControllerSetUpDirection(this._pxController, up.x, up.y, up.z);
  }

  setSlopeLimit(slopeLimit: number): void {
    this._physX._pxControllerSetSlopeLimit(this._pxController, Math.cos((slopeLimit * Math.PI) / 180));
  }

  destroy(): void {
    this._scene._clearShapeTriggers(this._id);
    this._physX._pxControllerRelease(this._pxController);
  }
}
