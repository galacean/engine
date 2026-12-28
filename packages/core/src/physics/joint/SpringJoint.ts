import { IDynamicActor, IPhysicsScene, ISpringJoint } from "@galacean/engine-design";
import { Joint } from "./Joint";
import { JointDirtyFlags } from "./JointDirtyFlags";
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
   * The minimum distance. Must be a nonnegative, finite Float32.
   */
  get minDistance(): number {
    return this._minDistance;
  }

  set minDistance(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint minDistance")) return;
    if (this._minDistance !== value) {
      this._minDistance = value;
      this._markDirty(JointDirtyFlags.Distance);
    }
  }

  /**
   * The maximum distance. Set to Infinity to remove the upper limit.
   * @remarks If this value is below minDistance, the solver uses minDistance for both limits without changing either property.
   */
  get maxDistance(): number {
    return this._maxDistance;
  }

  set maxDistance(value: number) {
    if (!PhysicsUtils.validateLimit(value, "SpringJoint maxDistance")) return;
    if (this._maxDistance !== value) {
      this._maxDistance = value;
      this._markDirty(JointDirtyFlags.Distance);
    }
  }

  /**
   * The distance beyond the allowed range at which the joint becomes active. Must be a nonnegative, finite Float32.
   * @remarks Backends without a tolerance parameter may approximate it by expanding the distance limits.
   */
  get tolerance(): number {
    return this._tolerance;
  }

  set tolerance(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint tolerance")) return;
    if (this._tolerance !== value) {
      this._tolerance = value;
      this._markDirty(JointDirtyFlags.Tolerance);
    }
  }

  /**
   * The spring strength of the joint. Must be a nonnegative, finite Float32.
   * @defaultValue 10
   */
  get stiffness(): number {
    return this._stiffness;
  }

  set stiffness(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint stiffness")) return;
    if (this._stiffness !== value) {
      this._stiffness = value;
      this._markDirty(JointDirtyFlags.Stiffness);
    }
  }

  /**
   * The damping applied by the spring. Must be a nonnegative, finite Float32.
   * @defaultValue 0.2
   */
  get damping(): number {
    return this._damping;
  }

  set damping(value: number) {
    if (!PhysicsUtils.validateNonNegativeFloat32(value, "SpringJoint damping")) return;
    if (this._damping !== value) {
      this._damping = value;
      this._markDirty(JointDirtyFlags.Damping);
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
    super._syncNative(JointDirtyFlags.Spring);
  }

  protected override _applyParameters(flags: number): void {
    super._applyParameters(flags);
    const nativeJoint = this._nativeJoint!;
    if (flags & JointDirtyFlags.Distance) {
      const min = this._minDistance;
      nativeJoint.setMinDistance(min);
      nativeJoint.setMaxDistance(Math.max(min, this._maxDistance));
    }
    if (flags & JointDirtyFlags.Tolerance) nativeJoint.setTolerance(this._tolerance);
    if (flags & JointDirtyFlags.Stiffness) nativeJoint.setStiffness(this._stiffness);
    if (flags & JointDirtyFlags.Damping) nativeJoint.setDamping(this._damping);
  }
}
