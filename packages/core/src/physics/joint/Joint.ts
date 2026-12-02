import { DataObject } from "../../base/DataObject";
import { IJoint } from "@galacean/engine-design";
import { Quaternion, Vector3 } from "@galacean/engine-math";
import { Component } from "../../Component";
import { DependentMode, dependentComponents } from "../../ComponentsDependencies";
import { Entity } from "../../Entity";
import { TransformModifyFlags } from "../../Transform";
import { ignoreClone } from "../../clone/CloneDecorators";
import { Collider } from "../Collider";
import { DynamicCollider } from "../DynamicCollider";
import { PhysicsUtils } from "../PhysicsUtils";

/**
 * Base class for physics joints that constrain this entity's {@link DynamicCollider} to another collider or world space.
 * @decorator `@dependentComponents(DynamicCollider, DependentMode.AutoAdd)`
 */
@dependentComponents(DynamicCollider, DependentMode.AutoAdd)
export abstract class Joint extends Component {
  private static readonly _singularTransformError =
    "Joint: a nonzero automatic connected anchor requires an invertible connected Transform. Set automaticConnectedAnchor to false and specify connectedAnchor.";

  private static _tempVector3 = new Vector3();
  private static _tempQuat = new Quaternion();

  private static _requireAnchorCapture(captured: boolean): void {
    if (!captured) throw new Error(Joint._singularTransformError);
  }

  protected _colliderInfo = new JointColliderInfo();
  protected _connectedColliderInfo = new JointColliderInfo();
  @ignoreClone
  protected _nativeJoint: IJoint | null;
  private _force = Infinity;
  private _torque = Infinity;
  private _automaticConnectedAnchor = true;

  /**
   * The collider connected to this joint, or `null` to connect to world space.
   * @throws When automatic capture of a nonzero offset requires an inverse of a singular connected transform.
   * @defaultValue `null`
   */
  get connectedCollider(): Collider | null {
    return this._connectedColliderInfo.collider;
  }

  set connectedCollider(value: Collider) {
    const preCollider = this._connectedColliderInfo.collider;
    if (preCollider !== value) {
      if (this._automaticConnectedAnchor)
        Joint._requireAnchorCapture(this._tryCaptureConnectedAnchor(value, this.anchor));
      preCollider?.entity._updateFlagManager.removeListener(this._onConnectedTransformChanged);
      value?.entity._updateFlagManager.addListener(this._onConnectedTransformChanged);
      this._connectedColliderInfo.collider = value;
      this._bindConnectedCollider();
    }
  }

  /**
   * The anchor position in the local space of this joint's entity.
   * @defaultValue `new Vector3(0, 0, 0)`
   */
  get anchor(): Vector3 {
    return this._colliderInfo.anchor;
  }

  set anchor(value: Vector3) {
    const anchor = this._colliderInfo.anchor;
    if (value !== anchor) {
      if (this._automaticConnectedAnchor)
        Joint._requireAnchorCapture(this._tryCaptureConnectedAnchor(this.connectedCollider, value));
      anchor.copyFrom(value);
      if (this._automaticConnectedAnchor) this._applyCapturedAnchor();
    }
  }

  /**
   * The connected anchor position in the local space of {@link connectedCollider}, or in world space when {@link connectedCollider} is `null`.
   * @remarks Automatically updated while {@link automaticConnectedAnchor} is `true`; set {@link automaticConnectedAnchor} to `false` before editing manually.
   */
  get connectedAnchor(): Vector3 {
    return this._connectedColliderInfo.anchor;
  }

  set connectedAnchor(value: Vector3) {
    const connectedAnchor = this._connectedColliderInfo.anchor;
    if (value !== connectedAnchor) {
      connectedAnchor.copyFrom(value);
    }
  }

  /**
   * Whether to automatically compute {@link connectedAnchor} to match the world position of {@link anchor}.
   * @remarks A failed automatic capture during activation reports an error and leaves this joint inactive.
   * @throws When a nonzero automatic offset requires an inverse of a singular connected transform.
   * @defaultValue `true`
   */
  get automaticConnectedAnchor(): boolean {
    return this._automaticConnectedAnchor;
  }

  set automaticConnectedAnchor(value: boolean) {
    if (value) Joint._requireAnchorCapture(this._tryCaptureConnectedAnchor(this.connectedCollider, this.anchor));
    this._automaticConnectedAnchor = value;
    this._applyCapturedAnchor();
  }

  /**
   * The mass scale applied to {@link connectedCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get connectedMassScale(): number {
    return this._connectedColliderInfo.massScale;
  }

  set connectedMassScale(value: number) {
    if (value !== this._connectedColliderInfo.massScale) {
      this._connectedColliderInfo.massScale = value;
      this._nativeJoint?.setConnectedMassScale(value);
    }
  }

  /**
   * The mass scale applied to this joint's {@link DynamicCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get massScale(): number {
    return this._colliderInfo.massScale;
  }

  set massScale(value: number) {
    if (value !== this._colliderInfo.massScale) {
      this._colliderInfo.massScale = value;
      this._nativeJoint?.setMassScale(value);
    }
  }

  /**
   * The inertia scale applied to {@link connectedCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get connectedInertiaScale(): number {
    return this._connectedColliderInfo.inertiaScale;
  }

  set connectedInertiaScale(value: number) {
    if (value !== this._connectedColliderInfo.inertiaScale) {
      this._connectedColliderInfo.inertiaScale = value;
      this._nativeJoint?.setConnectedInertiaScale(value);
    }
  }

  /**
   * The inertia scale applied to this joint's {@link DynamicCollider} when resolving this constraint.
   * @defaultValue `1`
   */
  get inertiaScale(): number {
    return this._colliderInfo.inertiaScale;
  }

  set inertiaScale(value: number) {
    if (value !== this._colliderInfo.inertiaScale) {
      this._colliderInfo.inertiaScale = value;
      this._nativeJoint?.setInertiaScale(value);
    }
  }

  /**
   * The maximum force the joint can apply before breaking.
   * @defaultValue `Infinity`
   */
  get breakForce(): number {
    return this._force;
  }

  set breakForce(value: number) {
    if (value !== this._force) {
      this._force = value;
      this._nativeJoint?.setBreakForce(value);
    }
  }

  /**
   * The maximum torque the joint can apply before breaking.
   * @defaultValue `Infinity`
   */
  get breakTorque(): number {
    return this._torque;
  }

  set breakTorque(value: number) {
    if (value !== this._torque) {
      this._torque = value;
      this._nativeJoint?.setBreakTorque(value);
    }
  }

  constructor(entity: Entity) {
    super(entity);
    this._colliderInfo.anchor._onValueChanged = this._updateSelfAnchor.bind(this);
    this._handleConnectedAnchorChanged = this._handleConnectedAnchorChanged.bind(this);
    this._connectedColliderInfo.anchor._onValueChanged = this._handleConnectedAnchorChanged;

    this._onSelfTransformChanged = this._onSelfTransformChanged.bind(this);
    this._onConnectedTransformChanged = this._onConnectedTransformChanged.bind(this);
    entity._updateFlagManager.addListener(this._onSelfTransformChanged);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    // Resolve the dependent DynamicCollider explicitly; base Collider lookup may hit StaticCollider or CharacterController
    const dynamicCollider = this.entity.getComponent(DynamicCollider)!;
    this._colliderInfo.collider = dynamicCollider;
    if (this._automaticConnectedAnchor && !this._tryCaptureConnectedAnchor(this.connectedCollider, this.anchor)) {
      console.error(`${Joint._singularTransformError} Skipping joint on "${this.entity.name}".`);
      return;
    }
    this._bindConnectedCollider();
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._nativeJoint?.destroy();
    this._nativeJoint = null;
  }

  protected abstract _createJoint(collider: DynamicCollider): void;

  protected _syncNative(): void {
    if (this._nativeJoint) {
      this._nativeJoint.setConnectedCollider(this._connectedColliderInfo.collider?._nativeCollider || null);
      this._updateSelfAnchor();
      this._updateConnectedAnchor();
      this._nativeJoint.setConnectedMassScale(this._connectedColliderInfo.massScale);
      this._nativeJoint.setConnectedInertiaScale(this._connectedColliderInfo.inertiaScale);
      this._nativeJoint.setMassScale(this._colliderInfo.massScale);
      this._nativeJoint.setInertiaScale(this._colliderInfo.inertiaScale);
      this._nativeJoint.setBreakForce(this._force);
      this._nativeJoint.setBreakTorque(this._torque);
    }
  }

  private _bindConnectedCollider(): void {
    if (!this._nativeJoint && this._phasedActiveInScene) {
      this._createJoint(<DynamicCollider>this._colliderInfo.collider);
      this._syncNative();
    } else {
      this._nativeJoint?.setConnectedCollider(this.connectedCollider?._nativeCollider);
      this._updateConnectedAnchor();
    }
    this._updateRotation();
  }

  private _applyCapturedAnchor(): void {
    if (!this._nativeJoint && this._phasedActiveInScene) this._bindConnectedCollider();
    else if (this._automaticConnectedAnchor) this._updateConnectedAnchor();
  }

  private _tryCaptureConnectedAnchor(collider: Collider | null, selfAnchor: Vector3): boolean {
    const point = Joint._tempVector3;
    Vector3.transformCoordinate(selfAnchor, this.entity.transform.worldMatrix, point);
    if (collider) {
      point.subtract(collider.entity.transform.worldPosition);
      if (!PhysicsUtils.tryWorldOffsetToLocal(collider.entity, point)) return false;
    }
    const anchor = this._connectedColliderInfo.anchor;
    anchor._onValueChanged = null;
    anchor.copyFrom(point);
    anchor._onValueChanged = this._handleConnectedAnchorChanged;
    return true;
  }

  @ignoreClone
  private _handleConnectedAnchorChanged(): void {
    if (this._automaticConnectedAnchor) {
      console.warn("Cannot set connectedAnchor when automaticConnectedAnchor is true.");
    } else {
      this._updateConnectedAnchor();
    }
  }

  @ignoreClone
  private _onSelfTransformChanged(type: TransformModifyFlags): void {
    if (type & TransformModifyFlags.WorldScale) {
      this._updateSelfAnchor();
    }
  }

  @ignoreClone
  private _onConnectedTransformChanged(type: TransformModifyFlags): void {
    if (type & TransformModifyFlags.WorldScale) {
      this._updateConnectedAnchor();
    }
  }

  private _updateRotation(): void {
    const quat = Joint._tempQuat;
    const connectedColliderInfo = this._connectedColliderInfo;
    const connectedCollider = connectedColliderInfo.collider;
    if (connectedCollider) {
      Quaternion.invert(connectedCollider.entity.transform.worldRotationQuaternion, quat);
    }
    Quaternion.multiply(quat, this.entity.transform.worldRotationQuaternion, quat);
    this._nativeJoint?.setRotation(quat);
  }

  private _updateSelfAnchor(): void {
    const self = this._colliderInfo;
    Vector3.multiply(self.anchor, this.entity.transform.lossyWorldScale, self.actualAnchor);
    this._nativeJoint?.setAnchor(self.actualAnchor);
  }

  private _updateConnectedAnchor(): void {
    const connected = this._connectedColliderInfo;
    if (connected.collider) {
      Vector3.multiply(connected.anchor, connected.collider.entity.transform.lossyWorldScale, connected.actualAnchor);
    } else {
      connected.actualAnchor.copyFrom(connected.anchor);
    }
    this._nativeJoint?.setConnectedAnchor(connected.actualAnchor);
  }
}

/**
 * @internal
 */
class JointColliderInfo extends DataObject {
  collider: Collider | null = null;
  anchor = new Vector3();
  actualAnchor = new Vector3();
  massScale: number = 1;
  inertiaScale: number = 1;
}
