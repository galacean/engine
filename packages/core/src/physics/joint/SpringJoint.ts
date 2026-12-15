import { IDynamicActor, IPhysicsScene, ISpringJoint } from "@galacean/engine-design";
import { Joint } from "./Joint";
import { PhysicsUtils } from "../PhysicsUtils";

/**
 * A joint that maintains an upper or lower bound (or both) on the distance between two points on different objects.
 */
export class SpringJoint extends Joint {
  protected declare _nativeJoint: ISpringJoint | null;

  private _minDistance: number = 0;
  private _maxDistance: number = 0;
  private _tolerance: number = 0.25;
  private _stiffness: number = 10;
  private _damping: number = 0.2;

  /**
   * The minimum distance.
   */
  get minDistance(): number {
    return this._minDistance;
  }

  set minDistance(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint minDistance");
    if (this._minDistance !== value) {
      this._minDistance = value;
      this._setNativeParameter(this._nativeJoint?.setMinDistance, value);
    }
  }

  /**
   * The maximum distance.
   */
  get maxDistance(): number {
    return this._maxDistance;
  }

  set maxDistance(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint maxDistance", true);
    if (this._maxDistance !== value) {
      this._maxDistance = value;
      this._setNativeParameter(this._nativeJoint?.setMaxDistance, value);
    }
  }

  /**
   * The distance beyond the allowed range at which the joint becomes active.
   * @remarks Backends without a tolerance parameter may approximate it by expanding the distance limits.
   */
  get tolerance(): number {
    return this._tolerance;
  }

  set tolerance(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint tolerance");
    if (this._tolerance !== value) {
      this._tolerance = value;
      this._setNativeParameter(this._nativeJoint?.setTolerance, value);
    }
  }

  /**
   * The spring strength of the joint.
   * @defaultValue 10
   */
  get stiffness(): number {
    return this._stiffness;
  }

  set stiffness(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint stiffness");
    if (this._stiffness !== value) {
      this._stiffness = value;
      this._setNativeParameter(this._nativeJoint?.setStiffness, value);
    }
  }

  /**
   * The damping applied by the spring.
   * @defaultValue 0.2
   */
  get damping(): number {
    return this._damping;
  }

  set damping(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint damping");
    if (this._damping !== value) {
      this._damping = value;
      this._setNativeParameter(this._nativeJoint?.setDamping, value);
    }
  }

  protected override _createJoint(
    physicsScene: IPhysicsScene,
    actor: IDynamicActor,
    connectedActor: IDynamicActor | null
  ): ISpringJoint {
    return physicsScene.createSpringJoint(actor, connectedActor);
  }

  protected override _syncNative(): void {
    super._syncNative();
    const nativeJoint = this._nativeJoint!;
    nativeJoint.setMinDistance(this._minDistance);
    nativeJoint.setMaxDistance(this._maxDistance);
    nativeJoint.setTolerance(this._tolerance);
    nativeJoint.setStiffness(this._stiffness);
    nativeJoint.setDamping(this._damping);
  }
}
