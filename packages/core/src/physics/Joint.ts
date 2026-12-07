import { DataObject } from "../base/DataObject";
import { IDynamicActor, IJoint, IPhysicsScene } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { Component } from "../Component";
import { DependentMode, dependentComponents } from "../ComponentsDependencies";
import { Entity } from "../Entity";
import type { Scene } from "../Scene";
import { TransformModifyFlags } from "../Transform";
import { ignoreClone } from "../clone/CloneDecorators";
import type { ICloneHook } from "../clone/ICloneHook";
import { PhysicsUtils } from "./PhysicsUtils";
import { Rigidbody } from "./Rigidbody";

/**
 * A constraint between the Entity's Rigidbody and another body or the world.
 * @decorator `@dependentComponents(Rigidbody, DependentMode.AutoAdd)`
 */
@dependentComponents(Rigidbody, DependentMode.AutoAdd)
export abstract class Joint extends Component implements ICloneHook<Joint> {
  private static _tempVector3 = new Vector3();
  private static _tempConnectedAnchor = new Vector3();
  private static _tempQuat = new Quaternion();
  private static _tempConnectedRotation = new Quaternion();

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
  private _registeredScene: Scene | null;

  /**
   * The connected Rigidbody, or null to constrain against the world.
   * @remarks With a connected body, the constraint is active only while both bodies are registered in the same scene.
   * Destroying the connected body has the same effect as assigning null.
   * @throws When assigned a destroyed body, this joint's own body, or a body from another engine.
   */
  get connectedBody(): Rigidbody | null {
    return this._connectedBody;
  }

  set connectedBody(value: Rigidbody | null) {
    if (value) {
      if (value.destroyed) throw new Error("Joint: connectedBody has been destroyed.");
      else if (value.engine !== this.engine) throw new Error("Joint: connectedBody belongs to another engine.");
      else if (value.entity === this.entity) throw new Error("Joint: cannot connect a Rigidbody to itself.");
    }
    if (value !== this._connectedBody) {
      this._trackConnectedBody(value);
      this._syncActiveJoint();
    }
  }

  /**
   * The anchor in this Entity's local space.
   * @remarks Native offsets scale by Entity scale; non-finite scaled offsets skip native updates.
   * @throws When any component is not a finite Float32.
   */
  get anchor(): Vector3 {
    return this._bodyInfo.anchor;
  }

  set anchor(value: Vector3) {
    PhysicsUtils.validateFiniteVectorF32(value, "Joint anchor");
    const anchor = this._bodyInfo.anchor;
    value !== anchor && anchor.copyFrom(value);
  }

  /**
   * The anchor in the connected body's local space, or in world space when {@link connectedBody} is null.
   * @remarks Writing disables {@link automaticConnectedAnchor}. Native offsets scale by connected body scale;
   * non-finite scaled or automatic results fall back to `(0, 0, 0)`.
   * @throws When any component is not a finite Float32.
   */
  get connectedAnchor(): Vector3 {
    return this._connectedBodyInfo.anchor;
  }

  set connectedAnchor(value: Vector3) {
    PhysicsUtils.validateFiniteVectorF32(value, "Joint connectedAnchor");
    const anchor = this._connectedBodyInfo.anchor;
    value !== anchor && anchor.copyFrom(value);
  }

  /**
   * Whether the connected anchor automatically matches the world position of {@link anchor} while the joint is active.
   * @remarks Each assignment of `true` recalculates the anchor while the joint is active. Assigning `false` preserves it.
   * If the connected body's scale has a zero component or the local offset is invalid, capture uses its local origin.
   */
  get automaticConnectedAnchor(): boolean {
    return this._automaticConnectedAnchor;
  }

  set automaticConnectedAnchor(value: boolean) {
    if (value || this._automaticConnectedAnchor) this._applyAnchorMode(value);
  }

  /**
   * The scale to apply to the mass and inertia of the connected body for resolving this constraint.
   * @remarks `Infinity` treats the connected body as having infinite mass and inertia during constraint solving.
   * A value above 1 makes it heavier. Use `1 / unityValue` when migrating Unity's inverse mass scale.
   * @throws When the value is not positive or its Float32 inverse is not finite.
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
   * @throws When the value is not positive or its Float32 inverse is not finite.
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
    return this._force;
  }

  set breakForce(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "Joint breakForce", true);
    if (value !== this._force) {
      this._force = value;
      this._syncBreakForce();
    }
  }

  /**
   * The maximum torque the joint can apply before breaking. Defaults to Infinity.
   */
  get breakTorque(): number {
    return this._torque;
  }

  set breakTorque(value: number) {
    PhysicsUtils.validateNonNegativeFloat32(value, "Joint breakTorque", true);
    if (value !== this._torque) {
      this._torque = value;
      this._syncBreakForce();
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._bodyInfo.anchor._onValueChanged = this._onAnchorChanged.bind(this);
    this._applyAnchorMode = this._applyAnchorMode.bind(this);
    this._connectedBodyInfo.anchor._onValueChanged = this._applyAnchorMode;

    this._onSelfTransformChanged = this._onSelfTransformChanged.bind(this);
    this._onConnectedTransformChanged = this._onConnectedTransformChanged.bind(this);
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
    this.entity.getComponent(Rigidbody)!._detachJoint(this);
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
   * @internal
   */
  _onBodyDestroyed(): void {
    this.connectedBody = null;
  }

  /**
   * @internal
   */
  _syncActiveJoint(): void {
    const scene = this._registeredScene;
    if (!scene) return;
    const actor = this.entity.getComponent(Rigidbody)!._getRegisteredActor(scene);
    const connectedBody = this._connectedBody;
    const connectedActor = connectedBody?._getRegisteredActor(scene) ?? null;
    if (!actor || (connectedBody && !connectedActor)) return this._destroyNativeJoint();

    const replacing = !!this._nativeJoint;
    if (replacing) this._destroyNativeJoint();
    const nativeJoint = (this._nativeJoint = this._createJoint(
      scene.physics._nativePhysicsScene,
      actor,
      connectedActor
    ));
    this._bodyInfo.nativeAnchor.set(0, 0, 0);
    this._connectedBodyInfo.nativeAnchor.set(0, 0, 0);
    this._syncAnchor(nativeJoint, this._bodyInfo);
    const rotation = this._solveConnectedFrame();
    this._syncAnchor(nativeJoint, this._connectedBodyInfo, rotation);
    this._syncNative();
    if (!replacing) this._wakeBodies();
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
      this._wakeBodies();
    }
  }

  protected _syncNative(): void {
    const nativeJoint = this._nativeJoint!;
    const body = this._bodyInfo;
    const connected = this._connectedBodyInfo;
    if (connected.massScale !== 1) nativeJoint.setConnectedMassScale(connected.massScale);
    if (body.massScale !== 1) nativeJoint.setMassScale(body.massScale);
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
    const selfBody = this.entity.getComponent(Rigidbody)!;
    (!onlyIfSleeping || selfBody.isSleeping()) && selfBody.wakeUp();
    const body = this._connectedBody;
    body && body.scene === this.scene && (!onlyIfSleeping || body.isSleeping()) && body.wakeUp();
  }

  private _setMassScale(info: JointBodyInfo, value: number): void {
    const self = info === this._bodyInfo;
    if (!(value > 0 && Number.isFinite(Math.fround(1 / value)))) {
      throw new Error(
        `Joint ${self ? "massScale" : "connectedMassScale"} must be positive with a finite Float32 inverse.`
      );
    }
    if (info.massScale !== value) {
      info.massScale = value;
      const native = this._nativeJoint;
      this._setNativeParameter(self ? native?.setMassScale : native?.setConnectedMassScale, value);
    }
  }

  private _syncBreakForce(): void {
    const joint = this._nativeJoint;
    if (joint) {
      joint.setBreakForce(this._force, this._torque);
      this._wakeBodies();
    }
  }

  private _trackConnectedBody(body: Rigidbody | null): void {
    const previous = this._connectedBody;
    previous?.entity._updateFlagManager.removeListener(this._onConnectedTransformChanged);
    previous?._detachJoint(this);
    body?.entity._updateFlagManager.addListener(this._onConnectedTransformChanged);
    body?._attachJoint(this);
    if (this._nativeJoint) previous?.wakeUp();
    this._connectedBody = body;
  }

  private _solveConnectedFrame(updateRotation = true): Quaternion {
    const body = this._connectedBody;
    const automatic = this._automaticConnectedAnchor;
    const position = Joint._tempVector3;
    const rotation = Joint._tempQuat;
    this.entity.getComponent(Rigidbody)!._getWorldPose(position, rotation);
    const point = Joint._tempConnectedAnchor;
    if (automatic) {
      Vector3.transformByQuat(this._bodyInfo.nativeAnchor, rotation, point);
      point.add(position);
    }
    if (body) {
      const inverse = Joint._tempConnectedRotation;
      body._getWorldPose(position, inverse);
      Quaternion.invert(inverse, inverse);
      if (automatic) {
        point.subtract(position);
        if (PhysicsUtils.hasNonZeroComponents(point)) {
          point.transformByQuat(inverse).divide(body.entity.transform.lossyWorldScale);
        }
      }
      if (updateRotation) Quaternion.multiply(inverse, rotation, rotation);
    }
    if (automatic) {
      if (!PhysicsUtils.isFiniteVectorF32(point)) point.set(0, 0, 0);
      PhysicsUtils.copySilent(this._connectedBodyInfo.anchor, point);
    }
    return rotation;
  }

  private _onAnchorChanged(): void {
    PhysicsUtils.validateFiniteVectorF32(this._bodyInfo.anchor, "Joint anchor");
    const nativeJoint = this._nativeJoint;
    if (nativeJoint && this._syncAnchor(nativeJoint, this._bodyInfo)) {
      if (this._automaticConnectedAnchor) {
        this._solveConnectedFrame(false);
        this._syncAnchor(nativeJoint, this._connectedBodyInfo);
      }
      this._wakeBodies();
    }
  }

  /** Writing the connected anchor selects manual mode. */
  private _applyAnchorMode(automatic = false): void {
    if (!automatic) PhysicsUtils.validateFiniteVectorF32(this._connectedBodyInfo.anchor, "Joint connectedAnchor");
    this._automaticConnectedAnchor = automatic;
    const nativeJoint = this._nativeJoint;
    if (nativeJoint) {
      if (automatic) this._solveConnectedFrame(false);
      if (this._syncAnchor(nativeJoint, this._connectedBodyInfo)) this._wakeBodies();
    }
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

  private _syncAnchor(nativeJoint: IJoint, info: JointBodyInfo, rotation?: Quaternion): boolean {
    const self = info === this._bodyInfo;
    const entity = self ? this.entity : this._connectedBody?.entity;
    const scaled = Joint._tempVector3;
    const anchor = info.anchor;
    if (entity && PhysicsUtils.hasNonZeroComponents(anchor)) {
      Vector3.multiply(anchor, entity.transform.lossyWorldScale, scaled);
    } else {
      scaled.copyFrom(anchor);
    }
    const actual = info.nativeAnchor;
    if (!PhysicsUtils.isFiniteVectorF32(scaled)) {
      if (!rotation) return false;
    } else {
      if (!rotation && !PhysicsUtils.differsF32(scaled, actual)) return false;
      actual.copyFrom(scaled);
    }
    if (self) nativeJoint.setAnchor(actual);
    else nativeJoint.setConnectedAnchor(actual, rotation);
    return true;
  }
}

/**
 * Locks the relative position and rotation of the connected bodies.
 */
export class FixedJoint extends Joint {
  protected override _createJoint(
    physicsScene: IPhysicsScene,
    actor: IDynamicActor,
    connectedActor: IDynamicActor | null
  ): IJoint {
    return physicsScene.createFixedJoint(actor, connectedActor);
  }
}

class JointBodyInfo extends DataObject {
  @ignoreClone
  anchor = new Vector3();
  @ignoreClone
  nativeAnchor = new Vector3();
  massScale: number = 1;
}
