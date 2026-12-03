import { DataObject } from "../../base/DataObject";
import { IDynamicActor, IJoint, IPhysicsScene } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Entity } from "../../Entity";
import type { Scene } from "../../Scene";
import { TransformModifyFlags } from "../../Transform";
import { ignoreClone } from "../../clone/CloneDecorators";
import type { ICloneHook } from "../../clone/ICloneHook";
import { PhysicsUtils } from "../PhysicsUtils";
import { Rigidbody } from "../Rigidbody";

/**
 * A constraint between the Entity's Rigidbody and another body or the world.
 * @decorator `@dependentComponents(Rigidbody, DependentMode.AutoAdd)`
 */
@dependentComponents(Rigidbody, DependentMode.AutoAdd)
export abstract class Joint extends Component implements ICloneHook<Joint> {
  private static readonly _singularTransformError =
    "Joint: a nonzero automatic connected anchor requires an invertible connected Transform at Float32 precision. Set automaticConnectedAnchor to false and specify connectedAnchor.";

  private static _tempVector3 = new Vector3();
  private static _tempSelfAnchor = new Vector3();
  private static _tempConnectedAnchor = new Vector3();
  private static _tempQuat = new Quaternion();
  private static _tempConnectedRotation = new Quaternion();

  private static _throwIfAnchorUnsolvable(solved: boolean): void {
    if (!solved) throw new Error(Joint._singularTransformError);
  }

  private static _scaleAnchor(entity: Entity | undefined, anchor: Vector3, out: Vector3): void {
    if (entity && (anchor.x !== 0 || anchor.y !== 0 || anchor.z !== 0)) {
      PhysicsUtils.scaleToActorFrame(entity, anchor, out);
    } else {
      out.copyFrom(anchor);
    }
  }

  private static _validateMassScale(value: number, name: string): void {
    if (!(value > 0 && Number.isFinite(Math.fround(1 / value)))) {
      throw new Error(`Joint ${name} must be positive with a finite Float32 inverse.`);
    }
  }

  @ignoreClone
  protected _nativeJoint: IJoint | null;

  private _bodyInfo = new JointBodyInfo();
  private _connectedBodyInfo = new JointBodyInfo();
  @ignoreClone
  private _connectedBody: Rigidbody | null = null;
  private _force = Infinity;
  private _torque = Infinity;
  @ignoreClone
  private _automaticConnectedAnchor = true;
  @ignoreClone
  private _registeredScene: Scene | null = null;
  @ignoreClone
  private _pendingAnchorSides = 0;

  /**
   * The connected Rigidbody, or null to constrain against the world.
   * @remarks With a connected body, the constraint is active only while both bodies are registered in the same scene.
   * Destroying the connected body clears the connection.
   * @throws When assigned a destroyed body, this joint's own body, or a body from another engine.
   * @throws When capturing a nonzero automatic anchor and the connected transform is singular at Float32 precision.
   */
  get connectedBody(): Rigidbody | null {
    return this._connectedBody;
  }

  set connectedBody(value: Rigidbody | null) {
    if (value) {
      if (value.destroyed) {
        throw new Error("Joint: connectedBody has been destroyed.");
      } else if (value.engine !== this.engine) {
        throw new Error("Joint: connectedBody belongs to another engine.");
      } else if (value.entity === this.entity) {
        throw new Error("Joint: cannot connect a Rigidbody to itself.");
      }
    }
    if (value !== this._connectedBody) Joint._throwIfAnchorUnsolvable(this._tryBind(value));
  }

  /**
   * The anchor in this Entity's local space.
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
   * @remarks Writing disables {@link automaticConnectedAnchor}.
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
   * @remarks Each assignment of `true` recalculates the anchor while the joint is active. Assigning `false` preserves it.
   * A failed automatic capture during activation reports an error and leaves this joint inactive.
   * @throws When capturing a nonzero automatic anchor and the connected transform is singular at Float32 precision.
   */
  get automaticConnectedAnchor(): boolean {
    return this._automaticConnectedAnchor;
  }

  set automaticConnectedAnchor(value: boolean) {
    if (value || this._automaticConnectedAnchor) this._applyAnchorMode(value);
  }

  /**
   * The scale to apply to the mass of the connected body for resolving this constraint.
   * @remarks `Infinity` treats the connected body as having infinite mass during constraint solving.
   * @throws When the value is not positive or its Float32 inverse is not finite.
   */
  get connectedMassScale(): number {
    return this._connectedBodyInfo.massScale;
  }

  set connectedMassScale(value: number) {
    Joint._validateMassScale(value, "connectedMassScale");
    if (value !== this._connectedBodyInfo.massScale) {
      this._connectedBodyInfo.massScale = value;
      this._setNativeParameter(this._nativeJoint?.setConnectedMassScale, value);
    }
  }

  /**
   * The scale to apply to the mass of this body for resolving this constraint.
   * @remarks `Infinity` treats this body as having infinite mass during constraint solving.
   * @throws When the value is not positive or its Float32 inverse is not finite.
   */
  get massScale(): number {
    return this._bodyInfo.massScale;
  }

  set massScale(value: number) {
    Joint._validateMassScale(value, "massScale");
    if (value !== this._bodyInfo.massScale) {
      this._bodyInfo.massScale = value;
      this._setNativeParameter(this._nativeJoint?.setMassScale, value);
    }
  }

  /**
   * The scale to apply to the inverse inertia of the connected body for resolving this constraint.
   */
  get connectedInertiaScale(): number {
    return this._connectedBodyInfo.inertiaScale;
  }

  set connectedInertiaScale(value: number) {
    if (value !== this._connectedBodyInfo.inertiaScale) {
      this._connectedBodyInfo.inertiaScale = value;
      this._setNativeParameter(this._nativeJoint?.setConnectedInertiaScale, value);
    }
  }

  /**
   * The scale to apply to the inverse inertia of this body for resolving this constraint.
   */
  get inertiaScale(): number {
    return this._bodyInfo.inertiaScale;
  }

  set inertiaScale(value: number) {
    if (value !== this._bodyInfo.inertiaScale) {
      this._bodyInfo.inertiaScale = value;
      this._setNativeParameter(this._nativeJoint?.setInertiaScale, value);
    }
  }

  /**
   * The maximum force the joint can apply before breaking.
   */
  get breakForce(): number {
    return this._force;
  }

  set breakForce(value: number) {
    if (value !== this._force) {
      this._force = value;
      this._syncBreakForce();
    }
  }

  /**
   * The maximum torque the joint can apply before breaking.
   */
  get breakTorque(): number {
    return this._torque;
  }

  set breakTorque(value: number) {
    if (value !== this._torque) {
      this._torque = value;
      this._syncBreakForce();
    }
  }

  /** @internal */
  constructor(entity: Entity) {
    super(entity);
    this._bodyInfo.anchor._onValueChanged = this._onAnchorChanged.bind(this);
    this._applyAnchorMode = this._applyAnchorMode.bind(this);
    this._connectedBodyInfo.anchor._onValueChanged = this._applyAnchorMode;

    this._onSelfTransformChanged = this._onSelfTransformChanged.bind(this);
    this._onConnectedTransformChanged = this._onConnectedTransformChanged.bind(this);
    this._flushPendingAnchors = this._flushPendingAnchors.bind(this);
    entity._updateFlagManager.addListener(this._onSelfTransformChanged);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    if (this.destroyed) return;
    this._registeredScene = this.scene!;
    this.entity.getComponent(Rigidbody)!._attachJoint(this);
    this._syncActiveJoint();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    if (!this._registeredScene) return;
    this._registeredScene = null;
    this.entity.getComponent(Rigidbody)?._detachJoint(this);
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
    target.connectedBody = body && (<Rigidbody | undefined>cloneMap.get(body) ?? body);
  }

  /**
   * Clears an authored connection when its target is destroyed.
   * @internal
   */
  _onBodyDestroyed(body: Rigidbody, registeredActor: IDynamicActor | null): void {
    if (this._connectedBody === body) {
      if (!this._automaticConnectedAnchor) {
        const transform = body.entity.transform;
        const position = registeredActor ? Joint._tempVector3 : transform.worldPosition;
        const rotation = registeredActor ? Joint._tempQuat : transform.worldRotationQuaternion;
        registeredActor?.getWorldTransform(position, rotation);
        const anchor = this._connectedBodyInfo.anchor;
        anchor._onValueChanged = null;
        PhysicsUtils.scaleToActorFrame(body.entity, anchor, anchor);
        Vector3.transformByQuat(anchor, rotation, anchor);
        anchor.add(position);
        anchor._onValueChanged = this._applyAnchorMode;
      }
      this.connectedBody = null;
    }
  }

  /**
   * Reconciles the constraint with both bodies' native scene registrations.
   * @internal
   */
  _syncActiveJoint(): void {
    if (this._registeredScene && !this._tryBind(this._connectedBody)) {
      console.error(`${Joint._singularTransformError} Skipping joint on "${this.entity.name}".`);
    }
  }

  protected override _onDestroy(): void {
    this._bodyInfo.anchor._onValueChanged = null;
    this._connectedBodyInfo.anchor._onValueChanged = null;
    super._onDestroy();
    this._onDisableInScene();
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
    if (nativeJoint) {
      nativeJoint.destroy();
      this._nativeJoint = null;
      this._pendingAnchorSides = 0;
      this._wakeBodies();
    }
  }

  protected _syncNative(): void {
    const nativeJoint = this._nativeJoint!;
    const body = this._bodyInfo;
    const connected = this._connectedBodyInfo;
    if (connected.massScale !== 1) nativeJoint.setConnectedMassScale(connected.massScale);
    if (connected.inertiaScale !== 1) nativeJoint.setConnectedInertiaScale(connected.inertiaScale);
    if (body.massScale !== 1) nativeJoint.setMassScale(body.massScale);
    if (body.inertiaScale !== 1) nativeJoint.setInertiaScale(body.inertiaScale);
    if (this._force !== Infinity || this._torque !== Infinity) nativeJoint.setBreakForce(this._force, this._torque);
  }

  /** Apply an authored parameter to a live constraint, then wake its bodies. */
  protected _setNativeParameter<T>(setter: ((value: T) => void) | undefined, value: T): void {
    if (setter) {
      setter.call(this._nativeJoint, value);
      this._wakeBodies();
    }
  }

  protected _wakeBodies(onlyIfSleeping = false): void {
    const selfBody = this.entity.getComponent(Rigidbody);
    selfBody && (!onlyIfSleeping || selfBody.isSleeping()) && selfBody._wakeNative();
    const body = this._connectedBody;
    body && body.scene === this.scene && (!onlyIfSleeping || body.isSleeping()) && body._wakeNative();
  }

  private _syncBreakForce(): void {
    const joint = this._nativeJoint;
    if (joint) {
      joint.setBreakForce(this._force, this._torque);
      this._wakeBodies();
    }
  }

  /** Returns false if automatic capture fails, before replacing the authored or native connection. */
  private _tryBind(connectedBody: Rigidbody | null, automatic = this._automaticConnectedAnchor): boolean {
    const scene = this._registeredScene;
    const bodyActor = scene && this.entity.getComponent(Rigidbody)?._getRegisteredActor(scene);
    const connectedActor = (scene && connectedBody?._getRegisteredActor(scene)) ?? null;
    if (!bodyActor || (connectedBody && !connectedActor)) {
      this._trackConnectedBody(connectedBody);
      this._destroyNativeJoint();
      return true;
    }

    let nativeJoint = this._nativeJoint;
    const creating = !nativeJoint;
    const self = this._bodyInfo;
    const scaled = Joint._tempSelfAnchor;
    if (creating) self.nativeAnchor.set(0, 0, 0);
    Joint._scaleAnchor(this.entity, self.anchor, scaled);
    const selfChanged = PhysicsUtils.differsF32(scaled, self.nativeAnchor);
    const rotation = this._solveConnectedFrame(connectedBody, selfChanged ? scaled : self.nativeAnchor, automatic);
    if (!rotation) return false;

    this._trackConnectedBody(connectedBody);
    if (nativeJoint) {
      nativeJoint.setActors(bodyActor, connectedActor);
    } else {
      nativeJoint = this._nativeJoint = this._createJoint(
        scene!.physics._nativePhysicsScene,
        bodyActor,
        connectedActor
      );
    }
    if (selfChanged) nativeJoint.setAnchor(self.nativeAnchor.copyFrom(scaled));
    this._syncAnchor(nativeJoint, this._connectedBodyInfo, rotation);
    if (creating) this._syncNative();
    this._wakeBodies();
    return true;
  }

  private _trackConnectedBody(body: Rigidbody | null): void {
    const previous = this._connectedBody;
    if (body === previous) return;
    this._pendingAnchorSides &= ~AnchorSide.Connected;
    previous?.entity._updateFlagManager.removeListener(this._onConnectedTransformChanged);
    previous?._detachJoint(this);
    body?.entity._updateFlagManager.addListener(this._onConnectedTransformChanged);
    body?._attachJoint(this);
    if (this._nativeJoint) previous?._wakeNative();
    this._connectedBody = body;
  }

  private _solveConnectedFrame(
    body: Rigidbody | null,
    selfAnchor: Vector3,
    automatic: boolean,
    updateRotation = true
  ): Quaternion | null {
    const position = Joint._tempVector3;
    const rotation = Joint._tempQuat;
    this.entity.getComponent(Rigidbody)!._getActorWithCurrentPose()!.getWorldTransform(position, rotation);
    const point = Joint._tempConnectedAnchor;
    if (automatic) {
      Vector3.transformByQuat(selfAnchor, rotation, point);
      point.add(position);
    }
    if (body) {
      const inverse = Joint._tempConnectedRotation;
      body._getActorWithCurrentPose()!.getWorldTransform(position, inverse);
      Quaternion.invert(inverse, inverse);
      if (automatic) {
        point.subtract(position);
        if (!PhysicsUtils.tryWorldOffsetToLocal(body.entity, point, inverse)) return null;
      }
      if (updateRotation) Quaternion.multiply(inverse, rotation, rotation);
    }
    if (automatic) {
      const anchor = this._connectedBodyInfo.anchor;
      anchor._onValueChanged = null;
      anchor.copyFrom(point);
      anchor._onValueChanged = this._applyAnchorMode;
    }
    return rotation;
  }

  private _onAnchorChanged(): void {
    const nativeJoint = this._nativeJoint;
    if (nativeJoint) this._syncEditedAnchors(nativeJoint, this._automaticConnectedAnchor, true);
    else if (this._registeredScene) Joint._throwIfAnchorUnsolvable(this._tryBind(this._connectedBody));
  }

  /** Writing the connected anchor selects manual mode. */
  private _applyAnchorMode(automatic = false): void {
    const nativeJoint = this._nativeJoint;
    if (nativeJoint) this._syncEditedAnchors(nativeJoint, automatic);
    else if (this._registeredScene) Joint._throwIfAnchorUnsolvable(this._tryBind(this._connectedBody, automatic));
    this._automaticConnectedAnchor = automatic;
  }

  private _syncEditedAnchors(nativeJoint: IJoint, automatic: boolean, selfEdit = false): void {
    const self = this._bodyInfo;
    const scaled = Joint._tempSelfAnchor;
    Joint._scaleAnchor(this.entity, self.anchor, scaled);
    const changed = PhysicsUtils.differsF32(scaled, self.nativeAnchor);
    if (selfEdit && !changed) return;
    if (automatic) {
      Joint._throwIfAnchorUnsolvable(
        this._solveConnectedFrame(this._connectedBody, changed ? scaled : self.nativeAnchor, true, false) !== null
      );
    }
    if (changed) nativeJoint.setAnchor(self.nativeAnchor.copyFrom(scaled));
    const connectedChanged = (automatic || !selfEdit) && this._syncAnchor(nativeJoint, this._connectedBodyInfo);
    if (changed || connectedChanged) this._wakeBodies();
  }

  private _onSelfTransformChanged(type: TransformModifyFlags): void {
    type & TransformModifyFlags.WorldScale && this._resyncAnchorOnScale(this._bodyInfo);
  }

  private _onConnectedTransformChanged(type: TransformModifyFlags): void {
    type & TransformModifyFlags.WorldScale && this._resyncAnchorOnScale(this._connectedBodyInfo);
  }

  private _resyncAnchorOnScale(info: JointBodyInfo): void {
    const nativeJoint = this._nativeJoint;
    if (!nativeJoint) return;
    const anchor = info.anchor;
    if (anchor.x === 0 && anchor.y === 0 && anchor.z === 0) return;
    const physics = this._registeredScene!.physics;
    if (physics._writingBackBody) {
      // A rotating ancestor can change the scale temporarily until this endpoint publishes its own pose.
      if (!this._pendingAnchorSides) physics._deferPostWriteBack(this._flushPendingAnchors);
      this._pendingAnchorSides |= info === this._bodyInfo ? AnchorSide.Self : AnchorSide.Connected;
    } else if (this._syncAnchor(nativeJoint, info)) this._wakeBodies(true);
  }

  private _flushPendingAnchors(): void {
    const sides = this._pendingAnchorSides;
    this._pendingAnchorSides = 0;
    if (sides & AnchorSide.Self) this._resyncAnchorOnScale(this._bodyInfo);
    if (sides & AnchorSide.Connected) this._resyncAnchorOnScale(this._connectedBodyInfo);
  }

  private _syncAnchor(nativeJoint: IJoint, info: JointBodyInfo, rotation?: Quaternion): boolean {
    const self = info === this._bodyInfo;
    const entity = self ? this.entity : this._connectedBody?.entity;
    const scaled = Joint._tempVector3;
    Joint._scaleAnchor(entity, info.anchor, scaled);
    const actual = info.nativeAnchor;
    if (!rotation && !PhysicsUtils.differsF32(scaled, actual)) return false;
    actual.copyFrom(scaled);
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
  inertiaScale: number = 1;
}

const enum AnchorSide {
  Self = 1,
  Connected = 2
}
