import { DataObject } from "../../base/DataObject";
import { IDynamicActor, IJoint, IPhysicsScene } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Entity } from "../../Entity";
import { EntityInternalModifyFlags } from "../../enums/EntityModifyFlags";
import { TransformModifyFlags } from "../../Transform";
import { ignoreClone } from "../../clone/CloneDecorators";
import type { ICloneHook } from "../../clone/ICloneHook";
import type { PhysicsScene } from "../PhysicsScene";
import { PhysicsUtils } from "../PhysicsUtils";
import { RigidBody } from "../RigidBody";
import { JointDirtyFlags } from "./JointDirtyFlags";

/**
 * A constraint between the Entity's RigidBody and another body or the world.
 * @remarks A broken joint is destroyed. Add a new joint to reconnect the bodies.
 * @decorator `@dependentComponents(RigidBody, DependentMode.AutoAdd)`
 */
@dependentComponents(RigidBody, DependentMode.AutoAdd)
export abstract class Joint extends Component implements ICloneHook<Joint> {
  private static _tempVector3 = new Vector3();
  private static _tempConnectedAnchor = new Vector3();
  private static _tempQuat = new Quaternion();
  private static _tempConnectedRotation = new Quaternion();

  /** @internal */
  @ignoreClone
  _dirtyIndex = -1;

  @ignoreClone
  protected _nativeJoint: IJoint | null;

  @ignoreClone
  private _dirtyFlags = 0;
  // The entity can leave its scene before the native joint is removed from that scene's queue.
  @ignoreClone
  private _physicsScene: PhysicsScene | null;

  private _bodyInfo = new JointBodyInfo();
  private _connectedBodyInfo = new JointBodyInfo();
  @ignoreClone
  private _connectedBody: RigidBody | null = null;
  // The reference frame belongs to the connection and survives native joint recreation.
  @ignoreClone
  private _referenceRotation: Quaternion | null = null;
  @ignoreClone
  private _anchorAtDisable: Vector3 | null = null;
  private _breakForce = Infinity;
  private _breakTorque = Infinity;
  @ignoreClone
  private _automaticConnectedAnchor = true;

  /**
   * The connected RigidBody, or null to constrain against the world.
   * @remarks With a connected body, the constraint is active only while both bodies are registered in the same scene.
   * Temporarily disabling either body or the joint preserves the anchors and reference rotation.
   * A world joint establishes a new reference rotation and automatic anchor after leaving and re-entering a scene.
   * Changing the connected body establishes a new reference rotation. Destroying it is equivalent to assigning null.
   * @throws When assigned a destroyed body, this joint's own body, or a body from another engine.
   */
  get connectedBody(): RigidBody | null {
    return this._connectedBody;
  }

  set connectedBody(value: RigidBody | null) {
    if (value) {
      if (value.destroyed) throw new Error("Joint: connectedBody has been destroyed.");
      else if (value.engine !== this.engine) throw new Error("Joint: connectedBody belongs to another engine.");
      else if (value.entity === this.entity) throw new Error("Joint: cannot connect a RigidBody to itself.");
    }
    if (value !== this._connectedBody) {
      this._referenceRotation = null;
      this._trackConnectedBody(value);
      this._rebuildNativeJoint();
    }
  }

  /**
   * The anchor in this Entity's local space.
   * @remarks The Entity's world scale applies to the anchor. The scaled offset must also fit in a finite Float32.
   * Components must fit in a finite Float32. Invalid edits log an error and leave the simulated value unchanged.
   */
  get anchor(): Vector3 {
    return this._bodyInfo.anchor;
  }

  set anchor(value: Vector3) {
    const anchor = this._bodyInfo.anchor;
    value !== anchor && anchor.copyFrom(value);
  }

  /**
   * The anchor in the connected body's local space, or in world space when {@link connectedBody} is null.
   * @remarks A valid edit disables {@link automaticConnectedAnchor}. If a connected body exists, its world scale is applied to the native offset.
   * An invalid scaled offset in manual mode keeps the previous native value. Automatic capture uses `(0, 0, 0)` when its result is invalid.
   * Components must fit in a finite Float32. Invalid edits log an error and leave the simulated value unchanged.
   */
  get connectedAnchor(): Vector3 {
    return this._connectedBodyInfo.anchor;
  }

  set connectedAnchor(value: Vector3) {
    const anchor = this._connectedBodyInfo.anchor;
    value !== anchor && anchor.copyFrom(value);
  }

  /**
   * Whether the connected anchor automatically matches the world position of {@link anchor} while the joint is active.
   * @remarks Assigning `true` recalculates the anchor immediately or when the joint next becomes active.
   * Assigning `false` preserves the current anchor.
   * If the connected body's scale has a zero component or the local offset is invalid, capture uses its local origin.
   */
  get automaticConnectedAnchor(): boolean {
    return this._automaticConnectedAnchor;
  }

  set automaticConnectedAnchor(value: boolean) {
    this._automaticConnectedAnchor = value;
    if (!value) return;
    const nativeJoint = this._nativeJoint;
    if (!nativeJoint) {
      this._anchorAtDisable = null;
      return;
    }
    this._captureConnectedFrame();
    if (this._syncAnchor(nativeJoint, this._connectedBodyInfo)) this._wakeBodies();
  }

  /**
   * The scale to apply to the mass and inertia of the connected body for resolving this constraint.
   * @remarks `Infinity` treats the connected body as having infinite mass and inertia during constraint solving.
   * A value above 1 makes it heavier. Use `1 / unityValue` when migrating Unity's inverse mass scale.
   * PhysX supports this setting. Backends without it retain the value without applying it.
   * Values must be positive with a finite Float32 inverse. Invalid edits log an error and are ignored.
   */
  get connectedMassScale(): number {
    return this._connectedBodyInfo.massScale;
  }

  set connectedMassScale(value: number) {
    this._setMassScale(this._connectedBodyInfo, value);
  }

  /**
   * The scale to apply to the mass and inertia of this body for resolving this constraint.
   * @remarks `Infinity` treats this body as having infinite mass and inertia during constraint solving.
   * A value above 1 makes it heavier. Use `1 / unityValue` when migrating Unity's inverse mass scale.
   * PhysX supports this setting. Backends without it retain the value without applying it.
   * Values must be positive with a finite Float32 inverse. Invalid edits log an error and are ignored.
   */
  get massScale(): number {
    return this._bodyInfo.massScale;
  }

  set massScale(value: number) {
    this._setMassScale(this._bodyInfo, value);
  }

  /**
   * The maximum force the joint can apply before breaking. Defaults to Infinity.
   */
  get breakForce(): number {
    return this._breakForce;
  }

  set breakForce(value: number) {
    if (!PhysicsUtils.validateLimit(value, "Joint breakForce")) return;
    if (value !== this._breakForce) {
      this._breakForce = value;
      this._markDirty(JointDirtyFlags.BreakThresholds);
    }
  }

  /**
   * The maximum torque the joint can apply before breaking. Defaults to Infinity.
   */
  get breakTorque(): number {
    return this._breakTorque;
  }

  set breakTorque(value: number) {
    if (!PhysicsUtils.validateLimit(value, "Joint breakTorque")) return;
    if (value !== this._breakTorque) {
      this._breakTorque = value;
      this._markDirty(JointDirtyFlags.BreakThresholds);
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._bodyInfo.anchor._onValueChanged = this._onAnchorChanged.bind(this);
    this._connectedBodyInfo.anchor._onValueChanged = this._onConnectedAnchorChanged.bind(this);
    this._onEntityModified = this._onEntityModified.bind(this);
    entity._registerModifyListener(this._onEntityModified);

    this._onSelfTransformChanged = this._onSelfTransformChanged.bind(this);
    this._onConnectedTransformChanged = this._onConnectedTransformChanged.bind(this);
    entity._updateFlagManager.addListener(this._onSelfTransformChanged);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this.entity.getComponent(RigidBody)!._attachJoint(this);
    this._rebuildNativeJoint();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this.entity.getComponent(RigidBody)!._detachJoint(this);
    this._destroyNativeJoint();
  }

  /**
   * @internal
   */
  _onClone(target: Joint, cloneMap: ReadonlyMap<object, object>): void {
    target._bodyInfo.anchor.copyFrom(this._bodyInfo.anchor);
    target._connectedBodyInfo.anchor.copyFrom(this._connectedBodyInfo.anchor);
    target._automaticConnectedAnchor = this._automaticConnectedAnchor;

    const body = this._connectedBody;
    target.connectedBody = body && (<RigidBody | undefined>cloneMap.get(body) ?? body);
  }

  /**
   * @internal
   */
  _onBodyDestroyed(): void {
    this.connectedBody = null;
  }

  /**
   * @internal
   */
  _onBreak(): void {
    this.destroy();
    // Releasing the constraint wakes the bodies. Do it before scripts can put them back to sleep.
    if (this.pendingDestroy) this._destroyNativeJoint();
  }

  /**
   * @internal
   */
  _rebuildNativeJoint(): void {
    if (!this._phasedActiveInScene) return;
    const scene = this.scene!;
    const body = this.entity.getComponent(RigidBody)!;
    const actor = body._getRegisteredActor(scene);
    const connectedBody = this._connectedBody;
    const connectedActor = connectedBody?._getRegisteredActor(scene) ?? null;
    if (this.pendingDestroy || !actor || (connectedBody && !connectedActor)) return this._destroyNativeJoint();

    const replacing = !!this._nativeJoint;
    if (replacing) this._destroyNativeJoint();
    const nativeJoint = this._createJoint(scene.physics._nativePhysicsScene, actor, connectedActor);
    this._nativeJoint = nativeJoint;
    this._physicsScene = scene.physics;

    const newConnection = !this._referenceRotation;
    this._bodyInfo.nativeAnchor.set(0, 0, 0);
    if (newConnection) this._connectedBodyInfo.nativeAnchor.set(0, 0, 0);
    this._syncAnchor(nativeJoint, this._bodyInfo);

    if (newConnection || this._needsAnchorCapture()) {
      this._captureConnectedFrame();
    } else {
      // Capturing the frame syncs both poses. Restoring it must also update the hinge angle immediately.
      body._syncPendingPose();
      connectedBody?._syncPendingPose();
    }
    this._syncAnchor(nativeJoint, this._connectedBodyInfo, this._referenceRotation!);
    this._syncNative();
    // Destroying the previous joint already woke the bodies.
    if (!replacing) this._wakeBodies();
  }

  /**
   * @internal
   */
  _syncDirtyParameters(): void {
    const flags = this._dirtyFlags;
    this._dirtyFlags = 0;
    this._applyParameters(flags);
  }

  protected override _onDestroy(): void {
    this._bodyInfo.anchor._onValueChanged = null;
    this._connectedBodyInfo.anchor._onValueChanged = null;
    this.entity._unRegisterModifyListener(this._onEntityModified);
    super._onDestroy();
    this.entity._updateFlagManager.removeListener(this._onSelfTransformChanged);
    this._trackConnectedBody(null);
  }

  protected abstract _createJoint(
    physicsScene: IPhysicsScene,
    actor: IDynamicActor,
    connectedActor: IDynamicActor | null
  ): IJoint;

  protected _destroyNativeJoint(): void {
    const nativeJoint = this._nativeJoint;
    if (!nativeJoint) return;

    if (this._referenceRotation && this._automaticConnectedAnchor && !this.destroyed && !this.pendingDestroy) {
      (this._anchorAtDisable ??= new Vector3()).copyFrom(this.anchor);
    }
    const physicsScene = this._physicsScene!;
    physicsScene._removeDirtyJoint(this);
    physicsScene._breakableJoints.delete(this.instanceId);
    this._dirtyFlags = 0;
    this._physicsScene = null;
    nativeJoint.destroy();
    this._nativeJoint = null;
    this._wakeBodies();
  }

  /** Initialize a newly created or rebuilt native joint without queuing a simulation update. */
  protected _syncNative(flags = 0): void {
    if (this._bodyInfo.massScale !== 1) flags |= JointDirtyFlags.MassScale;
    if (this._connectedBodyInfo.massScale !== 1) flags |= JointDirtyFlags.ConnectedMassScale;
    if (this._isBreakable()) flags |= JointDirtyFlags.BreakThresholds;
    if (flags) this._applyParameters(flags);
  }

  protected _markDirty(flags: number): void {
    if (!flags || !this._physicsScene) return;
    this._dirtyFlags |= flags;
    this._physicsScene._markJointDirty(this);
    // Wake now so a subsequent explicit sleep() takes precedence over the deferred write.
    this._wakeBodies();
  }

  protected _applyParameters(flags: number): void {
    const nativeJoint = this._nativeJoint!;
    if (flags & JointDirtyFlags.MassScale) nativeJoint.setMassScale?.(this._bodyInfo.massScale);
    if (flags & JointDirtyFlags.ConnectedMassScale) {
      nativeJoint.setConnectedMassScale?.(this._connectedBodyInfo.massScale);
    }
    if (flags & JointDirtyFlags.BreakThresholds) {
      const joints = this._physicsScene!._breakableJoints;
      if (this._isBreakable()) joints.set(this.instanceId, this);
      else joints.delete(this.instanceId);
      nativeJoint.setBreakForce(this._breakForce, this._breakTorque, this.instanceId);
    }
  }

  protected _wakeBodies(onlyIfSleeping = false): void {
    const selfBody = this.entity.getComponent(RigidBody)!;
    if (!onlyIfSleeping || selfBody.isSleeping()) {
      selfBody.wakeUp();
    }
    const connectedBody = this._connectedBody;
    if (connectedBody && connectedBody.scene === this.scene && (!onlyIfSleeping || connectedBody.isSleeping())) {
      connectedBody.wakeUp();
    }
  }

  private _isBreakable(): boolean {
    return this._breakForce !== Infinity || this._breakTorque !== Infinity;
  }

  private _setMassScale(info: JointBodyInfo, value: number): void {
    const self = info === this._bodyInfo;
    if (!(value > 0 && Number.isFinite(Math.fround(1 / value)))) {
      console.error(
        `Joint ${self ? "massScale" : "connectedMassScale"} must be positive with a finite Float32 inverse.`
      );
      return;
    }
    if (info.massScale !== value) {
      info.massScale = value;
      const native = this._nativeJoint;
      if (self ? native?.setMassScale : native?.setConnectedMassScale) {
        this._markDirty(self ? JointDirtyFlags.MassScale : JointDirtyFlags.ConnectedMassScale);
      }
    }
  }

  private _trackConnectedBody(body: RigidBody | null): void {
    const previous = this._connectedBody;
    previous?.entity._updateFlagManager.removeListener(this._onConnectedTransformChanged);
    previous?._detachJoint(this);
    body?.entity._updateFlagManager.addListener(this._onConnectedTransformChanged);
    body?._attachJoint(this);
    if (this._nativeJoint) previous?.wakeUp();
    this._connectedBody = body;
  }

  private _onEntityModified(flag: number): void {
    if (flag === EntityInternalModifyFlags.SceneExit && !this._connectedBody) this._referenceRotation = null;
  }

  private _needsAnchorCapture(): boolean {
    if (!this._automaticConnectedAnchor) return false;
    if (!this._anchorAtDisable) return true;
    // Compare both offsets at the current scale and at the same precision as an active joint.
    const previous = this._getScaledAnchor(this._bodyInfo, this._anchorAtDisable);
    return !previous || PhysicsUtils.differsF32(previous, this._bodyInfo.nativeAnchor);
  }

  private _captureConnectedFrame(): void {
    const position = Joint._tempVector3;
    const rotation = Joint._tempQuat;
    this.entity.getComponent(RigidBody)!._getWorldPose(position, rotation);

    const anchor = this._automaticConnectedAnchor ? Joint._tempConnectedAnchor : null;
    if (anchor) {
      Vector3.transformByQuat(this._bodyInfo.nativeAnchor, rotation, anchor);
      anchor.add(position);
    }

    const connectedBody = this._connectedBody;
    const inverseRotation = Joint._tempConnectedRotation;
    if (connectedBody) {
      connectedBody._getWorldPose(position, inverseRotation);
      inverseRotation.invert();
      if (anchor) {
        anchor.subtract(position);
        if (PhysicsUtils.hasNonZeroComponents(anchor)) {
          anchor.transformByQuat(inverseRotation).divide(connectedBody.entity.transform.lossyWorldScale);
        }
      }
    }

    if (anchor) {
      if (!PhysicsUtils.isFiniteVectorF32(anchor)) anchor.set(0, 0, 0);
      PhysicsUtils.copySilent(this._connectedBodyInfo.anchor, anchor);
    }
    if (!this._referenceRotation) {
      if (connectedBody) Quaternion.multiply(inverseRotation, rotation, rotation);
      this._referenceRotation = rotation.clone();
    }
  }

  private _onAnchorChanged(): void {
    if (!PhysicsUtils.validateFiniteVectorF32(this._bodyInfo.anchor, "Joint anchor")) return;
    const nativeJoint = this._nativeJoint;
    if (!nativeJoint || !this._syncAnchor(nativeJoint, this._bodyInfo)) return;
    if (this._automaticConnectedAnchor) {
      this._captureConnectedFrame();
      this._syncAnchor(nativeJoint, this._connectedBodyInfo);
    }
    this._wakeBodies();
  }

  private _onConnectedAnchorChanged(): void {
    if (!PhysicsUtils.validateFiniteVectorF32(this._connectedBodyInfo.anchor, "Joint connectedAnchor")) return;
    this._automaticConnectedAnchor = false;
    const nativeJoint = this._nativeJoint;
    if (nativeJoint && this._syncAnchor(nativeJoint, this._connectedBodyInfo)) this._wakeBodies();
  }

  private _onSelfTransformChanged(type: TransformModifyFlags): void {
    type & TransformModifyFlags.WorldScale && this._resyncAnchorOnScale(this._bodyInfo);
  }

  private _onConnectedTransformChanged(type: TransformModifyFlags): void {
    type & TransformModifyFlags.WorldScale && this._resyncAnchorOnScale(this._connectedBodyInfo);
  }

  private _resyncAnchorOnScale(info: JointBodyInfo): void {
    const nativeJoint = this._nativeJoint;
    if (!nativeJoint || !PhysicsUtils.hasNonZeroComponents(info.anchor)) return;
    if (this._syncAnchor(nativeJoint, info)) this._wakeBodies(true);
  }

  private _getScaledAnchor(info: JointBodyInfo, anchor: Vector3): Vector3 | null {
    if (!PhysicsUtils.isFiniteVectorF32(anchor)) return null;
    if (!PhysicsUtils.hasNonZeroComponents(anchor)) return anchor;
    const entity = info === this._bodyInfo ? this.entity : this._connectedBody?.entity;
    if (!entity) return anchor;
    const out = Joint._tempVector3;
    Vector3.multiply(anchor, entity.transform.lossyWorldScale, out);
    return PhysicsUtils.isFiniteVectorF32(out) ? out : null;
  }

  private _syncAnchor(nativeJoint: IJoint, info: JointBodyInfo, rotation?: Quaternion): boolean {
    const scaled = this._getScaledAnchor(info, info.anchor);
    const self = info === this._bodyInfo;
    const actual = info.nativeAnchor;
    if (!rotation && (!scaled || !PhysicsUtils.differsF32(scaled, actual))) return false;
    if (scaled) actual.copyFrom(scaled);
    if (self) nativeJoint.setAnchor(actual);
    else nativeJoint.setConnectedAnchor(actual, rotation);
    return true;
  }
}

class JointBodyInfo extends DataObject {
  @ignoreClone
  anchor = new Vector3();
  @ignoreClone
  nativeAnchor = new Vector3();
  massScale: number = 1;
}
