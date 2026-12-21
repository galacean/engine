import { ControllerCollisionFlag, ControllerNonWalkableMode, ICharacterController } from "@galacean/engine-design";
import { MathUtil, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../clone/CloneDecorators";
import { Entity } from "../Entity";
import { Collider } from "./collider/Collider";
import { ColliderDirtyFlags } from "./enums/ColliderDirtyFlags";
import { PhysicsUtils } from "./PhysicsUtils";
import type { Rigidbody } from "./Rigidbody";

/**
 * A capsule that moves and slides along obstacles through {@link move}.
 * @remarks The Entity's world scale sizes the shape, {@link center} transforms with the Entity's world rotation and
 * scale, and {@link upDirection} orients the capsule itself. The controller moves independently of Rigidbody
 * ownership and Entity rotation. Setting {@link isTrigger} to true throws.
 */
export class CharacterController extends Collider {
  private static readonly _tempWorldPosition = new Vector3();
  private static readonly _tempVector = new Vector3();

  /** Compare the world position at the native controller's Float64 precision. */
  private static _positionDiffers(a: Vector3, b: Vector3): boolean {
    return a.x !== b.x || a.y !== b.y || a.z !== b.z;
  }

  private _radius = 0.5;
  private _height = 2;
  private _stepOffset = 0.5;
  private _nonWalkableMode: ControllerNonWalkableMode = ControllerNonWalkableMode.PreventClimbing;
  private readonly _upDirection = new Vector3(0, 1, 0);
  private _slopeLimit = 45;

  @ignoreClone
  private _controller: ICharacterController | null;
  @ignoreClone
  private readonly _syncedCenterOffset = new Vector3();
  @ignoreClone
  private readonly _syncedWorldPosition = new Vector3();
  @ignoreClone
  private _nativeRadius = 0;
  @ignoreClone
  private _nativeHalfHeight = 0;
  @ignoreClone
  private _nativeStepOffset = 0;
  @ignoreClone
  private readonly _nativeUpDirection = new Vector3(0, 1, 0);

  protected override get _transformPoseFlag(): ColliderDirtyFlags {
    return ColliderDirtyFlags.ShapePose;
  }

  /** Always null because character controllers move independently of rigidbodies. */
  override get attachedRigidbody(): Rigidbody | null {
    return null;
  }

  /**
   * The capsule radius in the Entity's local space. Finite negative values are clamped to 0.
   * @defaultValue 0.5
   * @throws When the value is not finite.
   */
  get radius(): number {
    return this._radius;
  }

  set radius(value: number) {
    value = PhysicsUtils.clampNonNegative(value, "CharacterController radius");
    if (this._radius !== value) {
      this._radius = value;
      this._markDirty(ColliderDirtyFlags.Geometry);
    }
  }

  /**
   * The total capsule height in local units, including both caps. Finite negative values are clamped to 0.
   * @defaultValue 2
   * @remarks The absolute world Y scale scales the total height, and the larger X/Z scale scales the radius. If the
   * scaled total height is at or below twice the scaled radius, the controller degenerates to a sphere of the scaled radius.
   * @throws When the value is not finite.
   */
  get height(): number {
    return this._height;
  }

  set height(value: number) {
    value = PhysicsUtils.clampNonNegative(value, "CharacterController height");
    if (this._height !== value) {
      this._height = value;
      this._markDirty(ColliderDirtyFlags.Geometry);
    }
  }

  /**
   * The step height used when climbing obstacles, in world units. Finite negative values are clamped to 0.
   * @defaultValue 0.5
   * @remarks At synchronization time, the effective step height is clamped to the scaled capsule's total height while
   * preserving the assigned value.
   * @throws When the value is not finite.
   */
  get stepOffset(): number {
    return this._stepOffset;
  }

  set stepOffset(value: number) {
    value = PhysicsUtils.clampNonNegative(value, "CharacterController stepOffset");
    if (this._stepOffset !== value) {
      this._stepOffset = value;
      this._markDirty(ColliderDirtyFlags.Geometry);
    }
  }

  /**
   * How the controller behaves on slopes steeper than {@link slopeLimit}.
   */
  get nonWalkableMode(): ControllerNonWalkableMode {
    return this._nonWalkableMode;
  }

  set nonWalkableMode(value: ControllerNonWalkableMode) {
    if (this._nonWalkableMode !== value) {
      this._nonWalkableMode = value;
      this._controller?.setNonWalkableMode(value);
    }
  }

  /**
   * The editable up direction in world space.
   * @defaultValue `(0, 1, 0)`
   * @remarks Retains the assigned components. Physics excludes the controller when the vector length is
   * non-finite or at most `MathUtil.zeroTolerance`.
   */
  get upDirection(): Vector3 {
    return this._upDirection;
  }

  set upDirection(value: Vector3) {
    if (value !== this._upDirection) this._upDirection.copyFrom(value);
  }

  /**
   * The slope limit in degrees, clamped to the range 0 to 90.
   * @defaultValue 45
   * @throws When the value is non-finite.
   */
  get slopeLimit(): number {
    return this._slopeLimit;
  }

  set slopeLimit(value: number) {
    if (!Number.isFinite(value)) throw new Error("CharacterController slopeLimit must be finite.");
    value = MathUtil.clamp(value, 0, 90);
    if (this._slopeLimit !== value) {
      this._slopeLimit = value;
      this._controller?.setSlopeLimit(value);
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._upDirection._onValueChanged = this._onShapePoseChanged;
  }

  /**
   * Moves the controller and immediately updates the Entity's world position and scene query pose.
   * @remarks Trigger callbacks are still dispatched by physics simulation steps.
   * @param disp - Requested displacement in world space.
   * @param minDist - Stop sweeping when the remaining displacement reaches this distance or less, in world units.
   * @param elapsedTime - Time since the previous move, in seconds.
   * @returns A bit mask of {@link ControllerCollisionFlag} values, or {@link ControllerCollisionFlag.None} if inactive or no collision is reported.
   */
  move(disp: Vector3, minDist: number, elapsedTime: number): ControllerCollisionFlag {
    if (this._phasedActiveInScene) this.scene!.physics._syncBodiesAndColliders();
    const controller = this._controller;
    if (!controller) return ControllerCollisionFlag.None;
    const position = CharacterController._tempWorldPosition;
    const flags = controller.move(disp, minDist, elapsedTime, position);
    position.subtract(this._syncedCenterOffset);
    const transform = this.entity.transform;
    const worldPosition = transform.worldPosition;
    if (CharacterController._positionDiffers(position, worldPosition)) {
      transform.worldPosition = position;
      // Cache the published position so the next sync does not teleport over a rounding difference.
      this._syncedWorldPosition.copyFrom(transform.worldPosition);
    }
    return flags;
  }

  /**
   * Not supported by character controllers.
   * @returns -1
   */
  override getClosestPoint(point: Vector3, outClosestPoint: Vector3): number {
    console.error("CharacterController does not support getClosestPoint.");
    return -1;
  }

  /**
   * @internal
   */
  override _sync(): void {
    const flags = this._controller ? this._dirtyFlags : ColliderDirtyFlags.Geometry | ColliderDirtyFlags.ShapePose;
    if (flags & ColliderDirtyFlags.Geometry && !this._syncCapsuleGeometry()) return this._destroyController();
    if (flags & ColliderDirtyFlags.ShapePose && !this._syncControllerPose()) return this._destroyController();

    if (!this._controller) {
      this._createController();
      if (!this._controller) return;
    }
    this._dirtyFlags = ColliderDirtyFlags.None;
  }

  private _syncCapsuleGeometry(): boolean {
    const controller = this._controller;
    const absScale = Collider._getAbsoluteScale(this.entity.transform.lossyWorldScale);
    const radius = this._radius * Math.max(absScale.x, absScale.z);
    const scaledHeight = this._height * absScale.y;
    if (!PhysicsUtils.isValidPositiveFloat32(radius) || !Number.isFinite(Math.fround(scaledHeight))) {
      return false;
    }
    const halfHeight = Math.max(0, scaledHeight * 0.5 - radius);
    const stepOffset = Math.min(this._stepOffset, Math.max(scaledHeight, 2 * radius));
    if (
      !controller ||
      this._nativeRadius !== radius ||
      this._nativeHalfHeight !== halfHeight ||
      this._nativeStepOffset !== stepOffset
    ) {
      this._nativeRadius = radius;
      this._nativeHalfHeight = halfHeight;
      this._nativeStepOffset = stepOffset;
      controller?.setCapsule(radius, halfHeight, stepOffset);
    }
    return true;
  }

  private _syncControllerPose(): boolean {
    const transform = this.entity.transform;
    // Reading the world matrix re-arms transform change notifications that are only sent from a clean state.
    const worldMatrix = transform.worldMatrix;
    const worldPosition = transform.worldPosition;
    const controller = this._controller;
    const capsulePosition = CharacterController._tempWorldPosition;
    let centerOffset = this.center;
    if (PhysicsUtils.hasNonZeroComponents(centerOffset)) {
      Vector3.transformNormal(centerOffset, worldMatrix, CharacterController._tempVector);
      centerOffset = CharacterController._tempVector;
    }
    // Position and center edits can cancel out but move() still needs the new offset.
    const needsPositionSync =
      !controller ||
      CharacterController._positionDiffers(centerOffset, this._syncedCenterOffset) ||
      CharacterController._positionDiffers(worldPosition, this._syncedWorldPosition);
    if (needsPositionSync) {
      Vector3.add(worldPosition, centerOffset, capsulePosition);
      if (!PhysicsUtils.isFiniteVectorF32(capsulePosition)) return false;
      this._syncedCenterOffset.copyFrom(centerOffset);
      this._syncedWorldPosition.copyFrom(worldPosition);
    }

    const upDirection = CharacterController._tempVector;
    if (!Vector3.normalize(this._upDirection, upDirection)) return false;
    if (!controller) {
      this._nativeUpDirection.copyFrom(upDirection);
    } else {
      if (PhysicsUtils.differsF32(this._nativeUpDirection, upDirection)) {
        controller.setUpDirection(this._nativeUpDirection.copyFrom(upDirection));
      }
      if (needsPositionSync) controller.setPosition(capsulePosition);
    }
    return true;
  }

  private _createController(): void {
    this._controller = this.scene!.physics._nativePhysicsScene.createCharacterController({
      uniqueID: this._id,
      material: this._getNativeMaterial(),
      radius: this._nativeRadius,
      halfHeight: this._nativeHalfHeight,
      stepOffset: this._nativeStepOffset,
      contactOffset: this.contactOffset,
      collisionLayer: this._collisionLayerIndex,
      nonWalkableMode: this._nonWalkableMode,
      upDirection: this._nativeUpDirection,
      slopeLimit: this._slopeLimit,
      position: CharacterController._tempWorldPosition
    });
  }

  /** @internal */
  override _updateAttachedRigidbody(): void {
    // The native controller manages its own capsule independently of the hierarchy.
  }

  /** @internal */
  override _removeShape(): void {
    this._destroyController();
  }

  private _destroyController(): void {
    const controller = this._controller;
    this._controller = null;
    controller?.destroy();
  }

  protected override _onDestroy(): void {
    this._upDirection._onValueChanged = null;
    super._onDestroy();
  }

  protected override _setIsTrigger(value: boolean): void {
    if (value) throw new Error("CharacterController cannot be a trigger.");
  }

  protected override _getNative(): ICharacterController | null {
    return this._controller;
  }
}
