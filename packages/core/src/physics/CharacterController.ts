import { ControllerCollisionFlag, ControllerNonWalkableMode, ICharacterController } from "@galacean/engine-design";
import { MathUtil, Vector3 } from "@galacean/engine-math";
import { ignoreClone } from "../clone/CloneDecorators";
import { Entity } from "../Entity";
import { Collider } from "./Collider";
import { PhysicsUtils } from "./PhysicsUtils";
import { Rigidbody } from "./Rigidbody";

/**
 * A capsule that moves and slides along obstacles through {@link move}.
 * @remarks The Entity's world scale sizes the shape, {@link center} transforms with the Entity's world rotation and
 * scale, and {@link upDirection} orients the capsule itself. The controller moves independently of Rigidbody
 * ownership and Entity rotation. Setting {@link isTrigger} to true throws.
 */
export class CharacterController extends Collider {
  private static readonly _tempWorldPosition = new Vector3();
  private static readonly _tempUpDirection = new Vector3();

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
  private _controller: ICharacterController | null = null;
  @ignoreClone
  private _syncedCenter = new Vector3();
  @ignoreClone
  private readonly _syncedWorldPosition = new Vector3();
  @ignoreClone
  private readonly _nativeUpDirection = new Vector3(0, 1, 0);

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
      this._setGeometryDirty();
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
      this._setGeometryDirty();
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
      this._setGeometryDirty();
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
   * @remarks Retains the assigned components. Physics uses the unit direction, or world +Y when the length
   * is non-finite or at most `MathUtil.zeroTolerance`.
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
    if (!Number.isFinite(value)) {
      throw new Error("CharacterController slopeLimit must be finite.");
    }
    value = MathUtil.clamp(value, 0, 90);
    if (this._slopeLimit !== value) {
      this._slopeLimit = value;
      this._controller?.setSlopeLimit(value);
    }
  }

  /** @internal */
  constructor(entity: Entity) {
    super(entity);
    this._upDirection._onValueChanged = this._markDirty;
  }

  /**
   * Moves the controller and immediately updates the Entity's world position and scene query pose.
   * @remarks When auto-sync is disabled, this operation synchronizes the controller's own pending state.
   * Trigger callbacks are dispatched by simulation steps.
   * @param disp - Requested displacement in world space.
   * @param minDist - Stop sweeping when the remaining displacement reaches this distance or less, in world units.
   * @param elapsedTime - Time since the previous move, in seconds.
   * @returns A bit mask of {@link ControllerCollisionFlag} values, or {@link ControllerCollisionFlag.None} if inactive or no collision is reported.
   */
  move(disp: Vector3, minDist: number, elapsedTime: number): ControllerCollisionFlag {
    const physics = this._registeredScene?.physics;
    if (physics?.autoSyncTransforms) physics._syncColliders();
    else physics?._syncCollider(this);
    const controller = this._controller;
    if (!controller) return ControllerCollisionFlag.None;
    const position = CharacterController._tempWorldPosition;
    const flags = controller.move(disp, minDist, elapsedTime, position);
    position.subtract(this._syncedCenter);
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
    const transform = this.entity.transform;
    // Reading the world matrix re-arms transform change notifications that are only sent from a clean state.
    const worldMatrix = transform.worldMatrix;
    const lossyScale = transform.lossyWorldScale;
    const position = transform.worldPosition;
    const controller = this._controller;
    const capsulePosition = CharacterController._tempWorldPosition;
    let center = this.center;
    if (center.x !== 0 || center.y !== 0 || center.z !== 0) {
      Vector3.transformNormal(center, worldMatrix, capsulePosition);
      center = capsulePosition;
    }
    const poseChanged =
      !controller ||
      CharacterController._positionDiffers(center, this._syncedCenter) ||
      CharacterController._positionDiffers(position, this._syncedWorldPosition);
    const { x: centerX, y: centerY, z: centerZ } = center;
    const capsuleX = position.x + centerX;
    const capsuleY = position.y + centerY;
    const capsuleZ = position.z + centerZ;
    if (poseChanged) {
      if (!PhysicsUtils.isFiniteVectorF32(capsulePosition.set(capsuleX, capsuleY, capsuleZ))) {
        this._detach();
        return;
      }
      this._syncedCenter.set(centerX, centerY, centerZ);
      this._syncedWorldPosition.copyFrom(position);
    }

    const upDirection = CharacterController._tempUpDirection;
    if (!Vector3.normalize(this._upDirection, upDirection)) upDirection.set(0, 1, 0);
    const absScale = Collider._getAbsoluteScale(lossyScale);
    if (!controller || this._geometryDirty || this._scaleChanged(absScale)) {
      const radius = this._radius * Math.max(absScale.x, absScale.z);
      const scaledHeight = this._height * absScale.y;
      if (!PhysicsUtils.isValidPositiveFloat32(radius) || !Number.isFinite(Math.fround(scaledHeight))) {
        this._detach();
        return;
      }
      this._geometryDirty = false;
      this._nativeScale.copyFrom(absScale);
      const halfHeight = Math.max(0, scaledHeight * 0.5 - radius);
      const stepOffset = Math.min(this._stepOffset, Math.max(scaledHeight, 2 * radius));
      if (!controller) {
        this._controller = this._registeredScene!.physics._nativePhysicsScene.createCharacterController({
          uniqueID: this._id,
          material: this._getNativeMaterial(),
          radius,
          halfHeight,
          stepOffset,
          contactOffset: this.contactOffset,
          collisionLayer: this._collisionLayerIndex,
          nonWalkableMode: this._nonWalkableMode,
          upDirection: this._nativeUpDirection.copyFrom(upDirection),
          slopeLimit: this._slopeLimit,
          position: capsulePosition.set(capsuleX, capsuleY, capsuleZ)
        });
        return;
      }
      controller.setCapsule(radius, halfHeight, stepOffset);
    }
    if (PhysicsUtils.differsF32(this._nativeUpDirection, upDirection)) {
      controller.setUpDirection(this._nativeUpDirection.copyFrom(upDirection));
    }
    if (poseChanged) controller.setPosition(capsulePosition.set(capsuleX, capsuleY, capsuleZ));
  }

  /**
   * @internal
   */
  override _detach(): void {
    const controller = this._controller;
    this._controller = null;
    controller?.destroy();
  }

  /** @internal */
  override _findRigidbody(): Rigidbody | null {
    return null;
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
